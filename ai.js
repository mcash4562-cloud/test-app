// KI-Anbindung: spricht ausschließlich mit dem eigenen Server (/api/chat). Dort liegt der Gemini-Schlüssel.
// Enthält: Backend-Status, Streaming-Parser, Werkzeug-Schleife (Assistant) und Kamera-Übersetzung.
import { Emitter, store } from './util.js';
import { db } from './db.js';

export class AIError extends Error { constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; } }

export const Backend = Object.assign(new Emitter(), {
  info: null, online: null,
  get code() { return store.get('iris.code', ''); },
  setCode(c) { c ? store.set('iris.code', c) : store.del('iris.code'); },
  headers() { const h = { 'content-type': 'application/json' }, c = this.code; if (c) h['x-access-code'] = c; return h; },
  async check() {
    try { const r = await fetch('/api/health', { headers: this.headers(), cache: 'no-store' }); if (!r.ok) throw new Error(); this.info = await r.json(); this.online = true; }
    catch (_) { this.info = null; this.online = navigator.onLine === false ? false : null; if (this.online === null) this.online = false; }
    this.emit('status', this.info); return this.info;
  }
});

async function post(body, signal) {
  let r;
  try { r = await fetch('/api/chat', { method: 'POST', headers: Backend.headers(), body: JSON.stringify(body), signal }); }
  catch (e) { if (e && e.name === 'AbortError') throw e; Backend.online = false; Backend.emit('status', Backend.info); throw new AIError('net', navigator.onLine === false ? 'Kein Netz. Ich versuche es wieder, sobald du online bist.' : 'Der Server ist gerade nicht erreichbar.'); }
  Backend.online = true;
  if (!r.ok) {
    let m = null; try { m = (await r.json()).error; } catch (_) {}
    throw new AIError((m && m.kind) || (r.status === 401 ? 'auth' : r.status === 429 ? 'rate' : 'server'), (m && m.message) || `Serverfehler ${r.status}`, r.status);
  }
  return r;
}
const textOf = parts => parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('');

// Streamt die Antwort. Gibt alle Teile (inkl. Signaturen für Werkzeugaufrufe) zurück, damit sie unverändert zurückgeschickt werden können.
export async function chatStream(body, { signal, onText } = {}) {
  const r = await post({ ...body, stream: true }, signal);
  const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '', finish = null, blocked = null; const parts = [];
  const handle = ev => {
    const data = ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n'); if (!data) return;
    let j; try { j = JSON.parse(data); } catch (_) { return; }
    if (j.error) throw new AIError('upstream', j.error.message || 'KI-Fehler');
    if (j.promptFeedback && j.promptFeedback.blockReason) blocked = j.promptFeedback.blockReason;
    const c = j.candidates && j.candidates[0]; if (!c) return; if (c.finishReason) finish = c.finishReason;
    for (const p of (c.content && c.content.parts) || []) {
      if (p.thought) continue;
      if (p.functionCall) { parts.push(p); continue; }
      if (typeof p.text !== 'string') continue;
      const last = parts[parts.length - 1];
      if (!p.thoughtSignature && last && typeof last.text === 'string' && !last.thoughtSignature) last.text += p.text;
      else parts.push(p.thoughtSignature ? { text: p.text, thoughtSignature: p.thoughtSignature } : { text: p.text });
      if (p.text && onText) onText(p.text);
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n'); let i;   // ganzen Puffer normalisieren: \r und \n können in getrennten Paketen ankommen
      while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); handle(ev); }
    }
    if (buf.trim()) handle(buf);
  } catch (e) { if (e && (e.name === 'AbortError' || e instanceof AIError)) throw e; throw new AIError('net', 'Die Verbindung wurde unterbrochen.'); }
  return { parts, calls: parts.filter(p => p.functionCall).map(p => p.functionCall), text: textOf(parts), finish, blocked };
}

export async function chatOnce(body, { signal } = {}) {
  const r = await post({ ...body, stream: false }, signal), j = await r.json(), c = j.candidates && j.candidates[0];
  return { text: c && c.content ? textOf(c.content.parts || []) : '', finish: c && c.finishReason, blocked: j.promptFeedback && j.promptFeedback.blockReason };
}

// Text im Kamerabild erkennen und übersetzen
export async function translateFrame(frame, target, signal) {
  const r = await chatOnce({ mode: 'translate', target, contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: frame.b64 } }, { text: 'Erkenne den Text im Bild und übersetze ihn.' }] }] }, { signal });
  try { const j = JSON.parse(r.text.replace(/^\s*```(?:json)?|```\s*$/g, '').trim()); return j && typeof j === 'object' ? j : { found: false }; } catch (_) { return { found: false }; }
}

const MARK = 'HÖRE:', DASHES = /^[–—\-\s.]*$/;
export class Assistant extends Emitter {
  constructor({ tools, settings }) { super(); this.tools = tools; this.settings = settings; this.hist = []; this.ctl = null; this.busy = false; }
  cancel() { if (this.ctl) this.ctl.abort(); }
  clear() { this.hist = []; }

  // Eine Gesprächsrunde: aktuelles Kamerabild + Sprache/Text → gestreamte Antwort, inkl. Werkzeugaufrufen.
  async turn({ text, audio, frame }) {
    this.cancel(); const ctl = this.ctl = new AbortController(); this.busy = true;
    const { reply, target } = this.settings(), t0 = performance.now();
    const up = [];
    if (frame) up.push({ text: '[Aktuelles Kamerabild, soeben aufgenommen]' }, { inlineData: { mimeType: 'image/jpeg', data: frame.b64 } });
    else up.push({ text: '[Kein Kamerabild verfügbar: Die Kamera ist aus.]' });
    if (audio) up.push({ text: '[Sprachaufnahme des Nutzers]' }, { inlineData: { mimeType: audio.mime, data: audio.b64 } });
    if (text) up.push({ text });
    const contents = [...this.hist, { role: 'user', parts: up }];

    let heard = audio ? null : (text || ''), resolved = !audio, pre = '', answer = '', latency = false;
    const out = s => { if (!s) return; answer += s; this.emit('delta', s); };
    const step = final => {            // erste Zeile „HÖRE: …“ abtrennen (Transkription), Rest ist die Antwort
      if (resolved) return;
      const nl = pre.indexOf('\n') >= 0, np = pre.trimStart().toUpperCase();
      const maybe = !final && !nl && pre.length < 1200 && (MARK.startsWith(np) || np.startsWith(MARK) || 'HOERE:'.startsWith(np) || np.startsWith('HOERE:'));
      if (maybe) return;
      resolved = true; const m = pre.match(/^\s*H(?:Ö|OE)RE:[ \t]*([^\n]*)(?:\n|$)/i);
      if (m) { heard = m[1].trim(); out(pre.slice(m[0].length)); } else out(pre);
      pre = ''; if (heard && !DASHES.test(heard)) this.emit('heard', heard);
    };
    if (!audio && text) this.emit('heard', text);

    try {
      for (let round = 0; round < 6; round++) {
        const first = round === 0;
        const res = await chatStream({ mode: 'chat', reply, target, contents, tools: this.tools.declarations }, {
          signal: ctl.signal,
          onText: d => { if (!latency) { latency = true; this.emit('latency', performance.now() - t0); } if (!audio || !first || resolved) out(d); else { pre += d; step(false); } }
        });
        if (audio && first) step(true);
        if (!res.calls.length) { if (!answer.trim() && (res.blocked || res.finish === 'SAFETY')) out('Dazu kann ich leider nichts sagen.'); break; }
        contents.push({ role: 'model', parts: res.parts });
        const rp = [];
        for (const c of res.calls) { const result = await this.tools.run(c.name, c.args); this.emit('tool', { name: c.name, result }); rp.push({ functionResponse: { name: c.name, response: result } }); }
        contents.push({ role: 'user', parts: rp });
      }
      const final = answer.trim(), said = heard && !DASHES.test(heard) ? heard : (text || '');
      if (audio && !said && !final) this.emit('unclear');
      if (said || final) {
        this.hist.push({ role: 'user', parts: [{ text: said || '(unverständlich)' }] }, { role: 'model', parts: [{ text: final || '…' }] });
        if (this.hist.length > 20) this.hist = this.hist.slice(-20);
        try { if (said) await db.addHistory('user', said); if (final) await db.addHistory('iris', final); } catch (_) { /* Verlauf ist nachrangig */ }
      }
      this.emit('done', { heard: said, answer: final });
    } catch (e) {
      if (e && e.name === 'AbortError') { this.emit('aborted'); return; }
      throw e;
    } finally { this.busy = false; if (this.ctl === ctl) this.ctl = null; }
  }
}
