// Kamera: echter MediaDevices-Stream, Frame-Erfassung für die KI, Szenenwechsel-Erkennung
import { Emitter, clamp } from './util.js';
export const Camera = Object.assign(new Emitter(), {
  video: null, stream: null, facing: 'environment', devices: [], devId: null, on: false, sent: 0, sig: null, error: null,
  attach(video) { this.video = video; },
  async start(facing = this.facing, deviceId = null) {
    this.error = null; this.stop(true);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw { name: 'NoAPI' };
      const base = { width: { ideal: 1920 }, height: { ideal: 1080 } };
      const tries = deviceId ? [{ deviceId: { exact: deviceId }, ...base }] : [{ facingMode: { ideal: facing }, ...base }, true];
      let s = null, last = null;
      for (const v of tries) { try { s = await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); break; } catch (e) { last = e; if (e.name === 'NotAllowedError') throw e; } }
      if (!s) throw last || { name: 'NotReadableError' };
      this.stream = s; const v = this.video; v.srcObject = s; v.muted = true; v.setAttribute('playsinline', ''); await v.play();
      const tr = s.getVideoTracks()[0]; this.devId = (tr.getSettings && tr.getSettings().deviceId) || null;
      const fm = tr.getSettings && tr.getSettings().facingMode; this.facing = fm || facing; v.classList.toggle('mir', this.facing === 'user');
      try { tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}); } catch (_) {}
      tr.onended = () => { this.on = false; this.emit('ended'); };
      this.on = true; await this.refreshDevices(); this.emit('change'); return true;
    } catch (e) { this.error = e; this.on = false; this.emit('change'); return false; }
  },
  stop(silent) { if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; if (this.video) this.video.srcObject = null; this.on = false; if (!silent) this.emit('change'); },
  async refreshDevices() { try { const d = await navigator.mediaDevices.enumerateDevices(); this.devices = d.filter(x => x.kind === 'videoinput'); } catch (_) { this.devices = []; } },
  async flip() {
    if (this.devices.length > 2) { const i = this.devices.findIndex(d => d.deviceId === this.devId); return this.start(this.facing, this.devices[(i + 1) % this.devices.length].deviceId); }
    return this.start(this.facing === 'environment' ? 'user' : 'environment');
  },
  get size() { const v = this.video; return v && v.videoWidth ? `${v.videoWidth}×${v.videoHeight}` : '–'; },
  // JPEG-Frame für die KI (max. Kantenlänge, Qualität). Zählt als „gesendet“, sobald die UI ihn nutzt.
  frame(max = 768, q = 0.72) {
    const v = this.video; if (!this.on || !v || !v.videoWidth) return null;
    try {
      const k = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
      c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', q); return { url, b64: url.split(',')[1], w: c.width, h: c.height, ts: Date.now() };
    } catch (_) { return null; }
  },
  // 32×24-Helligkeitsabdruck, um zu erkennen, ob sich die Szene verändert hat (spart API-Aufrufe)
  signature() {
    const v = this.video; if (!this.on || !v || !v.videoWidth) return null;
    const c = this._c || (this._c = document.createElement('canvas')); c.width = 32; c.height = 24; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(v, 0, 0, 32, 24); const d = x.getImageData(0, 0, 32, 24).data, out = new Float32Array(768);
    for (let i = 0, j = 0; j < 768; i += 4, j++) out[j] = (d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11) / 255; return out;
  },
  changeScore(prev) { const cur = this.signature(); if (!cur) return 0; if (!prev) return 1; let s = 0; for (let i = 0; i < cur.length; i++) s += Math.abs(cur[i] - prev[i]); return clamp(s / cur.length * 4, 0, 1); }
});
