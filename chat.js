// Sichere Brücke zu Gemini: der API-Schlüssel bleibt hier auf dem Server und gelangt nie in den Browser.
import { LANGS, model, apiBase, HttpError, bad, send, sendError, clientIp, rateLimit, checkAccess, checkOrigin, sanitizeContents, sanitizeTools, systemPrompt } from './_lib.js';

export const config = { maxDuration: 60 };

const kindFor = s => s === 401 || s === 403 ? 'config' : s === 429 ? 'quota' : s >= 500 ? 'upstream' : 'bad_request';
const msgFor = (s, raw) => s === 401 || s === 403 ? 'Der KI-Schlüssel auf dem Server wurde abgelehnt. Bitte GEMINI_API_KEY prüfen.'
  : s === 429 ? 'Das KI-Kontingent ist gerade aufgebraucht. Bitte gleich nochmal versuchen.'
  : s === 404 ? `Das KI-Modell „${model()}“ wurde nicht gefunden. Bitte GEMINI_MODEL prüfen.`
  : s >= 500 ? 'Der KI-Dienst ist gerade überlastet. Bitte nochmal versuchen.' : `Der KI-Dienst hat die Anfrage abgelehnt (${raw || s}).`;

const TR_SCHEMA = { type: 'OBJECT', properties: { found: { type: 'BOOLEAN' }, source_language: { type: 'STRING' }, same_language: { type: 'BOOLEAN' }, kind: { type: 'STRING' }, original: { type: 'STRING' }, translation: { type: 'STRING' } }, required: ['found'] };

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'method', 'Nur POST erlaubt.');
    checkOrigin(req);
    if (!checkAccess(req)) throw new HttpError(401, 'auth', 'Zugangscode fehlt oder ist falsch.');
    rateLimit(clientIp(req));
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new HttpError(500, 'config', 'Auf dem Server fehlt GEMINI_API_KEY. Bitte in den Umgebungsvariablen eintragen (siehe README).');

    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { throw bad('Ungültiges JSON'); } }
    if (!b || typeof b !== 'object') throw bad('Anfrage leer');
    const mode = b.mode === 'translate' ? 'translate' : 'chat', stream = mode === 'chat' && b.stream !== false;
    const reply = LANGS[b.reply] || LANGS.de, target = LANGS[b.target] || LANGS.de;
    const payload = {
      systemInstruction: { parts: [{ text: systemPrompt(mode, reply, target) }] },
      contents: sanitizeContents(b.contents),
      generationConfig: mode === 'translate'
        ? { responseMimeType: 'application/json', responseSchema: TR_SCHEMA, maxOutputTokens: 2000 }
        : { maxOutputTokens: 900 }
    };
    if (mode === 'chat') { const t = sanitizeTools(b.tools); if (t) payload.tools = t; }
    if (process.env.GEMINI_THINKING_LEVEL) payload.generationConfig.thinkingConfig = { thinkingLevel: process.env.GEMINI_THINKING_LEVEL };

    const url = `${apiBase()}/v1beta/models/${encodeURIComponent(model())}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const ctl = new AbortController(); res.on('close', () => { if (!res.writableFinished) ctl.abort(); });
    const timer = setTimeout(() => ctl.abort(), 55000);
    let up;
    try {
      up = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(payload), signal: ctl.signal });
    } catch (e) { clearTimeout(timer); throw new HttpError(502, 'upstream', 'Der KI-Dienst ist nicht erreichbar.'); }

    if (!up.ok) {
      clearTimeout(timer); let raw = ''; try { raw = (JSON.parse(await up.text()).error || {}).status || ''; } catch (_) {}
      console.error('Gemini-Fehler', up.status, raw);
      throw new HttpError(up.status === 429 ? 429 : up.status >= 500 ? 502 : up.status === 404 ? 502 : up.status === 400 ? 400 : 502, kindFor(up.status), msgFor(up.status, raw));
    }
    if (!stream) { const j = await up.json(); clearTimeout(timer); return send(res, 200, j); }

    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream; charset=utf-8'); res.setHeader('cache-control', 'no-store, no-transform'); res.setHeader('x-accel-buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();
    try { for await (const chunk of up.body) res.write(chunk); } catch (_) { /* Client oder Upstream hat abgebrochen */ }
    clearTimeout(timer); res.end();
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.end();
    sendError(res, e instanceof HttpError ? e : new HttpError(500, 'server', 'Interner Serverfehler.'));
  }
}
