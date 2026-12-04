/* AI webcam counter: people only, with temporal tracking so counts stay steady while people move.
   Pipeline per frame: COCO-SSD detect -> keep "person" only -> size/shape filter -> de-duplicate
   -> match to existing tracks (with motion prediction) -> smooth boxes -> confirm/expire tracks.
   Two modes, both driven by CONFIRMED tracks so flicker and jitter are ignored:
     "count" = number of people in view, locked in after a 2-second debounce (seat count)
     "line"  = ENTRY / EXIT by direction of travel (no line to place). Every tracked person is
               followed; once they have moved far enough in the IN direction they count +1,
               far enough the other way they count -1. Each person counts once per direction
               change, so walking all the way across the picture is still one person. */

const CFG = {
  model: "lite_mobilenet_v2", // fast model. Use "mobilenet_v2" only on a strong PC if you need more accuracy
  inputWidth: 480,           // default frame width used for detection (Detection Quality menu changes it)
  minScoreKeep: 0.35,        // low bar: lets an already-tracked person survive a weak frame
  minScoreStart: 0.5,        // higher bar: needed to start tracking a NEW person
  minBoxW: 0.03,             // box must be at least 3% of frame width...
  minBoxH: 0.06,             // ...and 6% of frame height (ignores tiny false positives)
  minAspect: 0.4,            // height / width limits (allow head-and-shoulders and seated people)
  maxAspect: 6,
  dedupeIou: 0.55,           // drop overlapping duplicate boxes of the same person
  confirmHits: 2,            // frames needed before a person is counted
  keepAliveMs: 1500,         // a confirmed person can vanish this long (blocked, blur) and still be tracked
  relinkMs: 2500,            // a person lost for less than this and reappearing nearby is the SAME person
  tentativeMs: 600,          // unconfirmed blips are dropped quickly
  matchDist: 0.22,           // max movement between frames, as fraction of frame size
  smooth: 0.7,               // 0..1, higher = follows the person faster, lower = steadier boxes
  trailLen: 30,              // points of each person's path drawn on the video
  frameMs: 0                 // 0 = detect as fast as the device allows
};

export class AIVisionCounter {
  constructor({ videoEl, canvasEl, onStatus, onStableCount, onCount, onCross, onTally, onStopped }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onStatus = onStatus;
    this.onStableCount = onStableCount || (() => {}); // "count" mode: debounced number of people
    this.onCount = onCount || (() => {});     // live count of confirmed people (null when camera stops)
    this.onCross = onCross || (() => {});     // "in" | "out" for every line crossing
    this.onTally = onTally || (() => {});     // (ins, outs)
    this.onStopped = onStopped || (() => {}); // camera lost unexpectedly

    this.model = null;
    this.stream = null;
    this.running = false;
    this.timerId = null;

    // "count" mode: 2-second debounce on the stable count
    this.mode = "count";        // "count" | "line"
    this.candidateCount = null;
    this.candidateSince = 0;
    this.lastCommittedCount = null;
    this.debounceMs = 2000;

    // "line" mode: entry / exit by direction of travel
    this.inDirection = "down";  // down | up | right | left | closer | away  (which way is IN)
    this.travel = 0.25;         // how far a person must move to be counted, as a fraction of the picture
    this.inputWidth = CFG.inputWidth;
    this.tracks = [];
    this.lost = [];             // recently lost people, used to re-link a person who reappears
    this.nextTrackId = 1;
    this.ins = 0;
    this.outs = 0;
    this.errorStreak = 0;
    this.fps = 0;
    this.work = document.createElement("canvas");   // small copy of each frame, much faster to analyse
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

  /* Detection Quality: width (px) the frame is shrunk to before detection. Bigger = finds more people, slower. */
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
      try { await window.tf.setBackend("webgl"); } catch (e) { /* falls back to the default backend */ }
      await window.tf.ready();
    }
    if (!this.model) this.model = await window.cocoSsd.load({ base: CFG.model });

    this.onStatus("Requesting webcam access...");
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      audio: false
    });
    // If the camera is unplugged or taken by another app, stop cleanly instead of freezing.
    this.stream.getVideoTracks().forEach((t) => { t.onended = () => this.cameraLost(); });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    this.canvasEl.width = this.videoEl.videoWidth || 640;
    this.canvasEl.height = this.videoEl.videoHeight || 480;

    this.applyScale();
    this.onStatus("Warming up AI...");
    this.workCtx.drawImage(this.videoEl, 0, 0, this.work.width, this.work.height);
    await this.model.detect(this.work, 1);          // first run is slow, do it before counting starts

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

  /* Runs at a steady pace with setTimeout (not requestAnimationFrame) so counting keeps
     working even if the operator switches to another browser tab. */
  async detectLoop() {
    if (!this.running) return;
    const t0 = performance.now();
    try {
      if (this.videoEl.readyState >= 2) {
        const scale = this.scale;                  // quality can change while a frame is being analysed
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

  /* 1) people only  2) sensible size/shape  3) remove duplicate boxes */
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

  /* Position of a person along the IN direction, as a fraction (0..1) of the picture.
     It grows when the person moves the IN way, so IN = increase and OUT = decrease.
       down/up      = vertical position   right/left = horizontal position
       closer/away  = how tall the person's box is (people look bigger when closer) */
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

  /* Nearest-neighbour matching using each person's predicted position, so someone walking
     fast is still matched to the same track. Unmatched people coast for a short while. */
  matchTracks(dets, now) {
    const W = this.canvasEl.width, H = this.canvasEl.height;
    const maxDist = Math.max(W, H) * CFG.matchDist;
    const center = (b) => ({ x: b[0] + b[2] / 2, y: b[1] + b[3] / 2 });

    const pairs = [];
    this.tracks.forEach((t, ti) => {
      const dt = Math.min(now - t.seen, 500);
      let sx = t.vx * dt, sy = t.vy * dt;
      const sl = Math.hypot(sx, sy), cap = maxDist * 0.5;   // never guess further than half the match radius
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
      const dt = Math.max(now - t.seen, 40);   // a tiny time gap would give a wild speed estimate

      // smooth the box so it does not jitter, and learn the person's velocity
      t.box = t.box.map((v, i) => v + (d.bbox[i] - v) * a);
      const nx = t.box[0] + t.box[2] / 2, ny = t.box[1] + t.box[3] / 2;
      t.vx += ((nx - t.cx) / dt - t.vx) * 0.4;
      t.vy += ((ny - t.cy) / dt - t.vy) * 0.4;
      t.cx = nx; t.cy = ny;
      t.seen = now;
      t.hits++;
      t.score = d.score;
      if (!t.confirmed && t.hits >= CFG.confirmHits) t.confirmed = true;

      // remember the person's path and the furthest points reached along the IN direction
      const sPos = this.signed(t.cx, t.cy, t.box[3]);
      if (sPos < t.lo) t.lo = sPos;
      if (sPos > t.hi) t.hi = sPos;
      t.trail.push({ x: nx, y: ny });
      if (t.trail.length > CFG.trailLen) t.trail.shift();
    }

    // a NEW person must be seen with high confidence to start a track
    const maxRelink = maxDist * 1.5;
    dets.forEach((d, di) => {
      if (usedD.has(di) || d.score < CFG.minScoreStart) return;
      const c = center(d.bbox), sPos = this.signed(c.x, c.y, d.bbox[3]);
      const t = {
        id: this.nextTrackId++, box: [...d.bbox], cx: c.x, cy: c.y, vx: 0, vy: 0,
        seen: now, hits: 1, confirmed: false, score: d.score,
        lo: sPos, hi: sPos, dir: null, trail: [{ x: c.x, y: c.y }], flash: null
      };
      // same person who dropped out for a moment? keep their id and history so they are not counted twice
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

    // expire tracks that have not been seen for a while (remember confirmed ones for re-linking)
    this.tracks = this.tracks.filter((t) => {
      const alive = now - t.seen < (t.confirmed ? CFG.keepAliveMs : CFG.tentativeMs);
      if (!alive && t.confirmed) this.lost.push({ id: t.id, cx: t.cx, cy: t.cy, lo: t.lo, hi: t.hi, dir: t.dir, trail: t.trail, at: now });
      return alive;
    });
    this.lost = this.lost.filter((l) => now - l.at < CFG.relinkMs);
  }

  /* Direction-of-travel counting. For every person we keep the lowest and highest position reached
     along the IN direction. When they are CFG-travel above their lowest point they have walked IN;
     when they are that far below their highest point they have walked OUT. After a count the
     reference points reset, so the same person is counted once, and only counted again if they
     really turn around and walk back. Only real detections are used (not guessed positions). */
  checkMovement(live, now) {
    const T = this.travel;
    for (const t of live) {
      if (t.seen !== now) continue;                 // coasting this frame: do not trust its position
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
      const coasting = now - t.seen > CFG.frameMs * 3; // briefly not detected, still tracked
      const flashing = lineMode && t.flash && now < t.flash.until;
      ctx.globalAlpha = coasting ? 0.45 : 1;

      if (lineMode && t.trail.length > 1) {          // the path this person has walked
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

      if (flashing) {                                 // big "IN +1" / "OUT -1" on the person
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

  /* Reminder on the video of which way counts as IN. */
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

  /* "count" mode: the number must stay the same for 2 seconds before it is sent to the bay. */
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
