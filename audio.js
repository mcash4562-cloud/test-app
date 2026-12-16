// Mikrofon (PCM-Capture + Sprach-Erkennung per Lautstärke) und Sprachausgabe (TTS)
import { clamp, Emitter } from './util.js';

export class Mic extends Emitter {
  constructor() { super(); this.ctx = null; this.stream = null; this.node = null; this.sr = 48000; this.level = 0; this.noise = 0.01; this.paused = false; this.caps = new Set(); this.mode = '–'; }
  // MUSS synchron im Tippen-Handler aufgerufen werden (iOS: AudioContext nur nach Geste)
  prime() { try { const AC = window.AudioContext || window.webkitAudioContext; if (!this.ctx) this.ctx = new AC(); if (this.ctx.state === 'suspended') this.ctx.resume(); this.sr = this.ctx.sampleRate; } catch (_) {} }
  get active() { return !!(this.stream && this.stream.active); }
  async open() {
    if (this.active) return; this.prime(); if (!this.ctx) throw { name: 'NoAudio' };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw { name: 'NoAPI' };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    this.stream.getAudioTracks()[0].onended = () => { this.stream = null; this.emit('ended'); };
    const src = this.ctx.createMediaStreamSource(this.stream), mute = this.ctx.createGain(); mute.gain.value = 0;
    if (this.ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        if (!this._w) { await this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url).href); this._w = true; }
        this.node = new AudioWorkletNode(this.ctx, 'pcm-capture'); this.node.port.onmessage = e => this._chunk(e.data); this.mode = 'AudioWorklet';
      } catch (_) { this.node = null; }
    }
    if (!this.node) { const sp = this.ctx.createScriptProcessor(4096, 1, 1); sp.onaudioprocess = e => this._chunk(new Float32Array(e.inputBuffer.getChannelData(0))); this.node = sp; this.mode = 'ScriptProcessor'; }
    src.connect(this.node); this.node.connect(mute); mute.connect(this.ctx.destination); this._src = src; this._mute = mute;
  }
  close() { try { this._src && this._src.disconnect(); this.node && this.node.disconnect(); } catch (_) {} if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.node = null; }
  _chunk(f) {
    if (this.paused) return; let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; const rms = Math.sqrt(s / f.length), ms = f.length / this.sr * 1000;
    this.level += (clamp(rms * 7, 0, 1) - this.level) * .35;
    const thr = Math.max(.016, this.noise * 3);
    if (rms < thr) this.noise = clamp(this.noise * .97 + rms * .03, .003, .05);
    this.emit('level', this.level); this.caps.forEach(c => c(f, rms, ms, thr));
  }
  // Nimmt eine Äußerung auf. recordAll=true: ab sofort mitschneiden (Tippen-und-sprechen). Sonst erst ab erkannter Stimme (Dauergespräch).
  capture({ silenceMs = 1200, maxMs = 25000, noSpeechMs = 0, preMs = 450, minSpeechMs = 300, recordAll = false, onSpeech } = {}) {
    let resolve; const promise = new Promise(r => resolve = r);
    const chunks = []; let pre = [], preDur = 0, started = recordAll, voiced = 0, speechMs = 0, lastVoice = performance.now(), done = false; const t0 = performance.now();
    const finish = had => {
      if (done) return; done = true; this.caps.delete(h);
      const n = chunks.reduce((a, c) => a + c.length, 0), pcm = new Float32Array(n); let o = 0; for (const c of chunks) { pcm.set(c, o); o += c.length; }
      resolve({ pcm, sr: this.sr, hadSpeech: !!had && speechMs >= minSpeechMs, ms: performance.now() - t0 });
    };
    const h = (f, rms, ms, thr) => {
      const now = performance.now(), v = rms > thr;
      if (!started) {
        pre.push(f); preDur += ms; while (preDur > preMs && pre.length > 1) { preDur -= pre[0].length / this.sr * 1000; pre.shift(); }
        if (v) { voiced += ms; if (voiced >= 100) { started = true; chunks.push(...pre); pre = []; lastVoice = now; speechMs += voiced; onSpeech && onSpeech(); } } else voiced = 0;
        if (noSpeechMs && now - t0 > noSpeechMs) finish(false);
      } else {
        chunks.push(f); if (v) { lastVoice = now; speechMs += ms; if (recordAll && speechMs - ms < 1) onSpeech && onSpeech(); }
        if (speechMs > 0 && now - lastVoice > silenceMs) finish(true);
        else if (recordAll && speechMs === 0 && noSpeechMs && now - t0 > noSpeechMs) finish(false);
      }
      if (now - t0 > maxMs) finish(started && speechMs > 0);
    };
    this.caps.add(h); return { promise, stop: () => finish(speechMs > 0 || recordAll), cancel: () => { finish(false); } };
  }
}

// PCM → 16-kHz-Mono-WAV (Base64). Läuft auf iPhone, ohne dass Safari Audio-Codecs dekodieren muss.
export function pcmToWavB64(pcm, sr) {
  const ratio = sr / 16000, n = Math.floor(pcm.length / ratio), out = new Int16Array(n); let pk = 0; const tmp = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = Math.floor(i * ratio), b = Math.min(pcm.length, Math.max(a + 1, Math.floor((i + 1) * ratio))); let s = 0; for (let j = a; j < b; j++) s += pcm[j]; s /= (b - a); tmp[i] = s; if (Math.abs(s) > pk) pk = Math.abs(s); }
  const g = pk > .01 && pk < .5 ? Math.min(8, .8 / pk) : 1; for (let i = 0; i < n; i++) out[i] = clamp(tmp[i] * g, -1, 1) * 32767;
  const buf = new ArrayBuffer(44 + n * 2), d = new DataView(buf), w = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, 16000, true); d.setUint32(28, 32000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
  new Int16Array(buf, 44, n).set(out);
  const u8 = new Uint8Array(buf); let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return { mime: 'audio/wav', b64: btoa(bin), seconds: n / 16000 };
}

// Sprachausgabe: satzweise, damit IRIS schon spricht, während der Text noch ankommt
export class Speaker extends Emitter {
  constructor() { super(); this.enabled = true; this.lang = 'de-DE'; this.q = []; this.buf = ''; this.busy = false; this.voiceName = ''; this.gen = 0; }
  get supported() { return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window; }
  unlock() { if (!this.supported) return; try { speechSynthesis.getVoices(); const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (_) {} }
  voices() { try { return speechSynthesis.getVoices(); } catch (_) { return []; } }
  pick(lang) {
    const vs = this.voices(), pre = lang.slice(0, 2).toLowerCase(); const m = vs.filter(v => v.lang.toLowerCase().startsWith(pre));
    if (this.voiceName && lang.startsWith('de')) { const x = m.find(v => v.name === this.voiceName); if (x) return x; }
    const rank = v => (/premium|enhanced|erweitert/i.test(v.name + v.voiceURI) ? 3 : 0) + (v.lang.toLowerCase() === lang.toLowerCase() ? 2 : 0) + (v.localService ? 1 : 0);
    return m.sort((a, b) => rank(b) - rank(a))[0] || null;
  }
  // Text-Stream in Sätze zerlegen (Abkürzungen wie „z. B.“ werden nicht getrennt)
  feed(delta, lang) {
    if (!this.enabled || !this.supported) return; this.buf += delta;
    const re = /[.!?…]+["“”)]*\s/g; let m, last = 0;
    while ((m = re.exec(this.buf))) { const end = m.index + m[0].length, piece = this.buf.slice(last, end); if (/(?:^|\s)(?:z|b|d|h|ca|bzw|usw|nr|dr|st|str|evtl|ggf|u|a)\.\s$/i.test(piece)) continue; this._enq(piece, lang); last = end; }
    this.buf = this.buf.slice(last);
    if (this.buf.length > 220) { const i = this.buf.lastIndexOf(', ', 200); if (i > 40) { this._enq(this.buf.slice(0, i + 1), lang); this.buf = this.buf.slice(i + 2); } }
  }
  flush(lang) { if (this.buf.trim()) this._enq(this.buf, lang); this.buf = ''; }
  say(text, lang) { this.stop(); this.feed(text + ' ', lang); this.flush(lang); }
  _enq(t, lang) { t = t.replace(/[*_#`]/g, '').trim(); if (!t || !/[\p{L}\p{N}]/u.test(t)) return; this.q.push({ t, lang: lang || this.lang }); this._next(); }
  _next() {
    if (this.busy || !this.q.length) { if (!this.busy && !this.q.length && !this.buf) this.emit('idle'); return; }
    const { t, lang } = this.q.shift(), u = new SpeechSynthesisUtterance(t), v = this.pick(lang), g = this.gen; u.lang = lang; if (v) u.voice = v; u.rate = 1.03; u.pitch = 1;
    this.busy = true; this.emit('start');
    let ended = false; const end = () => { if (ended || g !== this.gen) return; ended = true; clearTimeout(wd); this.busy = false; if (this.q.length) this._next(); else this.emit('idle'); };
    u.onend = end; u.onerror = end; const wd = setTimeout(end, Math.max(4000, t.length * 120)); // Sicherheitsnetz (Safari verschluckt manchmal onend)
    try { speechSynthesis.speak(u); } catch (_) { end(); }
  }
  get speaking() { return this.busy || this.q.length > 0; }
  stop() { this.gen++; this.q = []; this.buf = ''; this.busy = false; try { speechSynthesis.cancel(); } catch (_) {} }
  idle() { return new Promise(res => { if (!this.speaking && !this.buf) return res(); const f = () => { this.off('idle', f); res(); }; this.on('idle', f); }); }
}
