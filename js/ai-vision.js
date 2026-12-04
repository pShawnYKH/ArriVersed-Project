/* AI webcam counter: people only, with temporal tracking so counts stay steady while people move.
   Two modes, both driven by CONFIRMED tracks:
     "count" = number of people in view, locked in after a 2-second debounce (seat count)
     "line"  = ENTRY / EXIT by direction of travel (+1 in, -1 out) */

const CFG = {
  model: "lite_mobilenet_v2",
  inputWidth: 480,
  minScoreKeep: 0.35,
  minScoreStart: 0.5,
  minBoxW: 0.03,
  minBoxH: 0.06,
  minAspect: 0.4,
  maxAspect: 6,
  dedupeIou: 0.55,
  confirmHits: 2,
  keepAliveMs: 1500,
  relinkMs: 2500,
  tentativeMs: 600,
  matchDist: 0.22,
  smooth: 0.7,
  trailLen: 30,
  frameMs: 0
};

export class AIVisionCounter {
  constructor({ videoEl, canvasEl, onStatus, onStableCount, onCount, onCross, onTally, onStopped }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onStatus = onStatus;
    this.onStableCount = onStableCount || (() => {});
    this.onCount = onCount || (() => {});
    this.onCross = onCross || (() => {});
    this.onTally = onTally || (() => {});
    this.onStopped = onStopped || (() => {});

    this.model = null;
    this.stream = null;
    this.running = false;
    this.timerId = null;

    this.mode = "count";
    this.candidateCount = null;
    this.candidateSince = 0;
    this.lastCommittedCount = null;
    this.debounceMs = 2000;

    this.inDirection = "down";
    this.travel = 0.25;
    this.inputWidth = CFG.inputWidth;
    this.tracks = [];
    this.lost = [];
    this.nextTrackId = 1;
    this.ins = 0;
    this.outs = 0;
    this.errorStreak = 0;
    this.fps = 0;
    this.work = document.createElement("canvas");
    this.workCtx = this.work.getContext("2d", { willReadFrequently: false });
    this.scale = 1;
  }

  setMode(mode) {
    this.mode = mode;
    this.resetTracking();
    this.candidateCount = null;
    this.lastCommittedCount = null;
  }

  resetTracking() {
    this.tracks = [];
    this.lost = [];
  }

  resetTally() {
    this.ins = 0;
    this.outs = 0;
    this.resetTracking();
    this.onTally(0, 0);
  }

  setQuality(width) {
    this.inputWidth = width || CFG.inputWidth;
    if (this.canvasEl.width) this.applyScale();
  }

  applyScale() {
    this.scale = Math.min(1, this.inputWidth / this.canvasEl.width);
    this.work.width = Math.round(this.canvasEl.width * this.scale);
    this.work.height = Math.round(this.canvasEl.height * this.scale);
  }

  async start() {
    if (this.running) return;
    if (!window.cocoSsd) throw new Error("COCO-SSD library failed to load from CDN.");

    this.onStatus("Loading COCO-SSD AI model...");
    if (window.tf) {
      try { await window.tf.setBackend("webgl"); } catch (e) {}
      await window.tf.ready();
    }
    if (!this.model) this.model = await window.cocoSsd.load({ base: CFG.model });

    this.onStatus("Requesting webcam access...");
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      audio: false
    });
    this.stream.getVideoTracks().forEach((t) => { t.onended = () => this.cameraLost(); });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    this.canvasEl.width = this.videoEl.videoWidth || 640;
    this.canvasEl.height = this.videoEl.videoHeight || 480;

    this.applyScale();
    this.onStatus("Warming up AI...");
    this.workCtx.drawImage(this.videoEl, 0, 0, this.work.width, this.work.height);
    await this.model.detect(this.work, 1);

    this.running = true;
    this.errorStreak = 0;
    this.resetTally();
    this.candidateCount = null;
    this.lastCommittedCount = null;
    this.onStatus("AI Camera Running");
    this.detectLoop();
  }

  stop() {
    this.running = false;
    if (this.timerId) clearTimeout(this.timerId);
    this.timerId = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
      this.stream = null;
    }
    this.videoEl.srcObject = null;
    this.resetTracking();
    this.ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    this.onCount(null);
    this.onStatus("AI Camera Stopped");
  }

  cameraLost() {
    if (!this.running) return;
    this.stop();
    this.onStatus("Error: camera disconnected");
    this.onStopped();
  }

  async detectLoop() {
    if (!this.running) return;
    const t0 = performance.now();
    try {
      if (this.videoEl.readyState >= 2) {
        const scale = this.scale;
        this.workCtx.drawImage(this.videoEl, 0, 0, this.work.width, this.work.height);
        const raw = await this.model.detect(this.work, 20);
        if (!this.running) return;
        this.errorStreak = 0;
        const k = 1 / scale;
        const predictions = raw.map((p) => ({ ...p, bbox: p.bbox.map((v) => v * k) }));
        const ms = performance.now() - t0;
        this.fps = this.fps ? this.fps * 0.8 + (1000 / ms) * 0.2 : 1000 / ms;
        this.update(this.cleanDetections(predictions), Date.now());
      }
    } catch (err) {
      this.errorStreak++;
      this.onStatus(`Detection error: ${err.message}`);
      if (this.errorStreak >= 20) { this.cameraLost(); return; }
    }
    if (this.running) {
      const wait = Math.max(0, CFG.frameMs - (performance.now() - t0));
      this.timerId = setTimeout(() => this.detectLoop(), wait);
    }
  }

  cleanDetections(predictions) {
    const W = this.canvasEl.width, H = this.canvasEl.height;
    const people = predictions
      .filter((p) => p.class === "person" && p.score >= CFG.minScoreKeep)
      .filter((p) => {
        const [, , w, h] = p.bbox;
        const aspect = h / Math.max(w, 1);
        return w >= W * CFG.minBoxW && h >= H * CFG.minBoxH && aspect >= CFG.minAspect && aspect <= CFG.maxAspect;
      })
      .sort((a, b) => b.score - a.score);

    const kept = [];
    for (const p of people) {
      if (!kept.some((k) => this.iou(k.bbox, p.bbox) > CFG.dedupeIou)) kept.push(p);
    }
    return kept;
  }

  iou(a, b) {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
    const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const union = a[2] * a[3] + b[2] * b[3] - inter;
    return union > 0 ? inter / union : 0;
  }

  update(dets, now) {
    this.matchTracks(dets, now);
    const live = this.tracks.filter((t) => t.confirmed);

    this.draw(live, now);
    this.onCount(live.length);
    if (this.mode === "line") {
      this.checkMovement(live, now);
      this.onStatus(`Entry/Exit: IN ${this.ins} | OUT ${this.outs} | ${live.length} in view | ${Math.round(this.fps)} fps`);
    } else {
      this.handleDebounce(live.length);
    }
  }

  signed(cx, cy, h) {
    const W = this.canvasEl.width, H = this.canvasEl.height;
    switch (this.inDirection) {
      case "down": return cy / H;
      case "up": return -cy / H;
      case "right": return cx / W;
      case "left": return -cx / W;
      case "closer": return h / H;
      case "away": return -h / H;
      default: return cy / H;
    }
  }

  matchTracks(dets, now) {
    const W = this.canvasEl.width, H = this.canvasEl.height;
    const maxDist = Math.max(W, H) * CFG.matchDist;
    const center = (b) => ({ x: b[0] + b[2] / 2, y: b[1] + b[3] / 2 });

    const pairs = [];
    this.tracks.forEach((t, ti) => {
      const dt = Math.min(now - t.seen, 500);
      let sx = t.vx * dt, sy = t.vy * dt;
      const sl = Math.hypot(sx, sy), cap = maxDist * 0.5;
      if (sl > cap) { sx *= cap / sl; sy *= cap / sl; }
      const px = t.cx + sx, py = t.cy + sy;
      dets.forEach((d, di) => {
        const c = center(d.bbox);
        pairs.push({ ti, di, dist: Math.hypot(px - c.x, py - c.y) });
      });
    });
    pairs.sort((a, b) => a.dist - b.dist);

    const usedT = new Set(), usedD = new Set(), a = CFG.smooth;
    for (const { ti, di, dist } of pairs) {
      if (dist > maxDist || usedT.has(ti) || usedD.has(di)) continue;
      usedT.add(ti); usedD.add(di);
      const t = this.tracks[ti], d = dets[di];
      const dt = Math.max(now - t.seen, 40);

      t.box = t.box.map((v, i) => v + (d.bbox[i] - v) * a);
      const nx = t.box[0] + t.box[2] / 2, ny = t.box[1] + t.box[3] / 2;
      t.vx += ((nx - t.cx) / dt - t.vx) * 0.4;
      t.vy += ((ny - t.cy) / dt - t.vy) * 0.4;
      t.cx = nx; t.cy = ny;
      t.seen = now;
      t.hits++;
      t.score = d.score;
      if (!t.confirmed && t.hits >= CFG.confirmHits) t.confirmed = true;

      const sPos = this.signed(t.cx, t.cy, t.box[3]);
      if (sPos < t.lo) t.lo = sPos;
      if (sPos > t.hi) t.hi = sPos;
      t.trail.push({ x: nx, y: ny });
      if (t.trail.length > CFG.trailLen) t.trail.shift();
    }

    const maxRelink = maxDist * 1.5;
    dets.forEach((d, di) => {
      if (usedD.has(di) || d.score < CFG.minScoreStart) return;
      const c = center(d.bbox), sPos = this.signed(c.x, c.y, d.bbox[3]);
      const t = {
        id: this.nextTrackId++, box: [...d.bbox], cx: c.x, cy: c.y, vx: 0, vy: 0,
        seen: now, hits: 1, confirmed: false, score: d.score,
        lo: sPos, hi: sPos, dir: null, trail: [{ x: c.x, y: c.y }], flash: null
      };
      let best = -1, bestD = maxRelink;
      this.lost.forEach((l, i) => {
        const dd = Math.hypot(l.cx - c.x, l.cy - c.y);
        if (now - l.at < CFG.relinkMs && dd < bestD) { best = i; bestD = dd; }
      });
      if (best >= 0) {
        const l = this.lost.splice(best, 1)[0];
        Object.assign(t, { id: l.id, lo: Math.min(l.lo, sPos), hi: Math.max(l.hi, sPos), dir: l.dir, trail: l.trail, hits: CFG.confirmHits, confirmed: true });
      }
      this.tracks.push(t);
    });

    this.tracks = this.tracks.filter((t) => {
      const alive = now - t.seen < (t.confirmed ? CFG.keepAliveMs : CFG.tentativeMs);
      if (!alive && t.confirmed) this.lost.push({ id: t.id, cx: t.cx, cy: t.cy, lo: t.lo, hi: t.hi, dir: t.dir, trail: t.trail, at: now });
      return alive;
    });
    this.lost = this.lost.filter((l) => now - l.at < CFG.relinkMs);
  }

  checkMovement(live, now) {
    const T = this.travel;
    for (const t of live) {
      if (t.seen !== now) continue;
      const s = this.signed(t.cx, t.cy, t.box[3]);
      if (s < t.lo) t.lo = s;
      if (s > t.hi) t.hi = s;

      if (t.dir !== "in" && s - t.lo >= T) this.record("in", t, s, now);
      else if (t.dir !== "out" && t.hi - s >= T) this.record("out", t, s, now);
    }
  }

  record(dir, t, s, now) {
    t.dir = dir;
    t.lo = t.hi = s;
    t.flash = { text: dir === "in" ? "IN +1" : "OUT -1", color: dir === "in" ? "#35d07f" : "#ff5d4d", until: now + 1400 };
    if (dir === "in") this.ins++; else this.outs++;
    this.onTally(this.ins, this.outs);
    this.onCross(dir);
  }

  draw(live, now) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    ctx.lineWidth = 2;
    ctx.font = "14px Segoe UI, sans-serif";
    const lineMode = this.mode === "line";

    for (const t of live) {
      const [x, y, w, h] = t.box;
      const coasting = now - t.seen > CFG.frameMs * 3;
      const flashing = lineMode && t.flash && now < t.flash.until;
      ctx.globalAlpha = coasting ? 0.45 : 1;

      if (lineMode && t.trail.length > 1) {
        ctx.save();
        ctx.strokeStyle = "#ffb400"; ctx.lineWidth = 3;
        ctx.beginPath();
        t.trail.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
        ctx.restore();
      }

      ctx.strokeStyle = flashing ? t.flash.color : "#22c55e";
      ctx.lineWidth = flashing ? 4 : 2;
      ctx.strokeRect(x, y, w, h);

      const label = `Person #${t.id} ${Math.round(t.score * 100)}%`;
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(x, Math.max(0, y - 22), tw + 10, 20);
      ctx.fillStyle = "#4ade80";
      ctx.fillText(label, x + 5, Math.max(14, y - 7));

      if (flashing) {
        ctx.font = "bold 26px Segoe UI, sans-serif";
        ctx.fillStyle = "rgba(13, 17, 23, 0.8)";
        ctx.fillRect(x, y + h / 2 - 22, ctx.measureText(t.flash.text).width + 16, 34);
        ctx.fillStyle = t.flash.color;
        ctx.fillText(t.flash.text, x + 8, y + h / 2 + 4);
        ctx.font = "14px Segoe UI, sans-serif";
      }
    }
    ctx.globalAlpha = 1;
    if (lineMode) this.drawLegend();
  }

  drawLegend() {
    const names = { down: "moving DOWN", up: "moving UP", right: "moving RIGHT", left: "moving LEFT", closer: "COMING CLOSER", away: "MOVING AWAY" };
    const text = "IN = " + (names[this.inDirection] || "");
    const ctx = this.ctx;
    ctx.save();
    ctx.font = "bold 14px Segoe UI, sans-serif";
    const w = ctx.measureText(text).width + 16, x = this.canvasEl.width - w - 8;
    ctx.fillStyle = "rgba(13, 17, 23, 0.8)";
    ctx.fillRect(x, this.canvasEl.height - 32, w, 24);
    ctx.fillStyle = "#35d07f";
    ctx.fillText(text, x + 8, this.canvasEl.height - 15);
    ctx.restore();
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