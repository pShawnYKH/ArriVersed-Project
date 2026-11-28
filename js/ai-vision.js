export class AIVisionCounter {
  constructor({ videoEl, canvasEl, onStatus, onStableCount }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onStatus = onStatus;
    this.onStableCount = onStableCount;

    this.model = null;
    this.stream = null;
    this.running = false;
    this.rafId = null;

    // 2-second debounce tracking
    this.candidateCount = null;
    this.candidateSince = 0;
    this.lastCommittedCount = null;
    this.debounceMs = 2000;
  }

  async start() {
    if (this.running) return;
    if (!window.cocoSsd) {
      throw new Error("COCO-SSD library failed to load from CDN.");
    }

    this.onStatus("Loading COCO-SSD AI model...");
    if (!this.model) {
      this.model = await window.cocoSsd.load();
    }

    this.onStatus("Requesting webcam access...");
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: 640, height: 480 },
      audio: false
    });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    this.canvasEl.width = this.videoEl.videoWidth || 640;
    this.canvasEl.height = this.videoEl.videoHeight || 480;

    this.running = true;
    this.candidateCount = null;
    this.lastCommittedCount = null;
    this.onStatus("AI Camera Running");
    this.detectLoop();
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.videoEl.srcObject = null;
    this.ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.onStatus("AI Camera Stopped");
  }

  async detectLoop() {
    if (!this.running) return;

    try {
      const predictions = await this.model.detect(this.videoEl);
      const people = predictions.filter(
        (p) => p.class === "person" && p.score >= 0.45
      );

      this.drawBoxes(people);
      this.handleDebounce(people.length);
    } catch (err) {
      this.onStatus(`Detection error: ${err.message}`);
    }

    if (this.running) {
      this.rafId = requestAnimationFrame(() => this.detectLoop());
    }
  }

  drawBoxes(people) {
    this.ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.ctx.lineWidth = 2;
    this.ctx.font = "14px Segoe UI, sans-serif";

    for (const p of people) {
      const [x, y, w, h] = p.bbox;
      this.ctx.strokeStyle = "#22c55e";
      this.ctx.strokeRect(x, y, w, h);

      const label = `Person ${Math.round(p.score * 100)}%`;
      const textWidth = this.ctx.measureText(label).width;
      this.ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      this.ctx.fillRect(x, Math.max(0, y - 22), textWidth + 10, 20);
      this.ctx.fillStyle = "#4ade80";
      this.ctx.fillText(label, x + 5, Math.max(14, y - 7));
    }
  }

  handleDebounce(rawCount) {
    const now = Date.now();
    if (rawCount !== this.candidateCount) {
      this.candidateCount = rawCount;
      this.candidateSince = now;
      this.onStatus(`Detecting: ${rawCount} person(s) - stabilizing...`);
      return;
    }

    const elapsed = now - this.candidateSince;
    if (elapsed >= this.debounceMs) {
      this.onStatus(`Stable Count: ${rawCount} person(s)`);
      if (rawCount !== this.lastCommittedCount) {
        this.lastCommittedCount = rawCount;
        this.onStableCount(rawCount);
      }
    } else {
      const remain = ((this.debounceMs - elapsed) / 1000).toFixed(1);
      this.onStatus(`Detecting: ${rawCount} person(s) - locking in ${remain}s`);
    }
  }
}