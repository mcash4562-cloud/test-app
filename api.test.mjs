// Integrationstest der Serverfunktionen gegen einen lokalen Gemini-Mock (kein Netz, kein echter Schlüssel nötig).
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';

let lastUp = null, upMode = 'ok';
const mock = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c; lastUp = { url: req.url, headers: req.headers, body: JSON.parse(b || '{}') };
  if (upMode === '403') { res.statusCode = 403; return res.end(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } })); }
  if (req.url.includes('streamGenerateContent')) {
    res.setHeader('content-type', 'text/event-stream');
    res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hallo ' }] } }] }) + '\r\n\r\n');
    setTimeout(() => { res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'IRIS.' }] }, finishReason: 'STOP' }] }) + '\r\n\r\n'); res.end(); }, 20);
  } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"found":true,"translation":"Ausgang"}' }] } }] })); }
});
await new Promise(r => mock.listen(0, r));
process.env.GEMINI_API_BASE = 'http://127.0.0.1:' + mock.address().port; process.env.GEMINI_API_KEY = 'TEST-KEY-123'; process.env.RATE_LIMIT_PER_MIN = '1000';
const { default: chat } = await import('../api/chat.js'); const { default: health } = await import('../api/health.js');

function call(handler, { method = 'POST', body, headers = {} } = {}) {
  return new Promise(resolve => {
    const req = { method, headers: { host: 'app.test', ...headers }, body, socket: { remoteAddress: '1.2.3.4' } }, chunks = [];
    const res = { statusCode: 200, headersSent: false, writableFinished: false, h: {}, setHeader(k, v) { this.h[k.toLowerCase()] = v; }, flushHeaders() { this.headersSent = true; }, write(c) { this.headersSent = true; chunks.push(Buffer.from(c)); }, on() {}, end(c) { if (c) chunks.push(Buffer.from(c)); this.writableFinished = true; const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch (_) {} resolve({ status: this.statusCode, h: this.h, text, json }); } };
    handler(req, res);
  });
}
const msg = (parts = [{ text: 'Hallo' }]) => ({ role: 'user', parts });
const tools = [{ function_declarations: [{ name: 'create_note', description: 'x', parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: [] } }] }];

test('Streaming: Antwort kommt durch, Schlüssel nur im Header zu Gemini, Prompt kommt vom Server', async () => {
  const r = await call(chat, { body: { mode: 'chat', reply: 'de', target: 'ja', contents: [msg()], tools } });
  assert.equal(r.status, 200); assert.match(r.h['content-type'], /event-stream/); assert.ok(r.text.includes('Hallo ') && r.text.includes('IRIS.'));
  assert.equal(lastUp.headers['x-goog-api-key'], 'TEST-KEY-123'); assert.ok(lastUp.url.includes('streamGenerateContent?alt=sse'));
  assert.ok(!JSON.stringify(lastUp.body).includes('TEST-KEY')); assert.match(lastUp.body.systemInstruction.parts[0].text, /Japanisch/);
  assert.equal(lastUp.body.tools[0].functionDeclarations[0].parameters.required, undefined, 'leeres required wird entfernt');
  assert.ok(!r.text.includes('TEST-KEY-123'));
});
test('Übersetzung: nicht gestreamt, JSON-Schema wird erzwungen', async () => {
  const r = await call(chat, { body: { mode: 'translate', target: 'de', contents: [msg([{ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }, { text: 'x' }])] } });
  assert.equal(r.status, 200); assert.equal(r.json.candidates[0].content.parts[0].text.includes('Ausgang'), true);
  assert.ok(lastUp.url.includes(':generateContent') && !lastUp.url.includes('stream')); assert.equal(lastUp.body.generationConfig.responseMimeType, 'application/json');
});
test('Validierung weist ungültige Eingaben ab', async () => {
  const bads = [
    { contents: [] }, { contents: [{ role: 'system', parts: [{ text: 'x' }] }] },
    { contents: [msg([{ inlineData: { mimeType: 'text/html', data: 'AAAA' } }])] }, { contents: [msg([{ inlineData: { mimeType: 'image/jpeg', data: '<script>' } }])] },
    { contents: [msg([{ text: 'x'.repeat(9000) }])] }, { contents: [msg([{ functionCall: { name: 'rm -rf', args: {} } }])] },
    { contents: [msg()], tools: [{ function_declarations: [{ name: 'Bad Name' }] }] }, { contents: [msg([{ inlineData: { mimeType: 'image/jpeg', data: 'A'.repeat(1_600_000) } }])] }
  ];
  for (const b of bads) { const r = await call(chat, { body: { mode: 'chat', ...b } }); assert.equal(r.status, 400, JSON.stringify(b).slice(0, 80)); assert.equal(r.json.error.kind, 'bad_request'); }
});
test('Methode, Herkunft und Zugangscode', async () => {
  assert.equal((await call(chat, { method: 'GET' })).status, 405);
  assert.equal((await call(chat, { body: { contents: [msg()] }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(chat, { body: { contents: [msg()] }, headers: { origin: 'https://app.test' } })).status, 200);
  process.env.ACCESS_CODE = 'geheim';
  assert.equal((await call(chat, { body: { contents: [msg()] } })).json.error.kind, 'auth');
  assert.equal((await call(chat, { body: { contents: [msg()] }, headers: { 'x-access-code': 'falsch' } })).status, 401);
  assert.equal((await call(chat, { body: { contents: [msg()] }, headers: { 'x-access-code': 'geheim' } })).status, 200);
  const h = await call(health, { method: 'GET', headers: { 'x-access-code': 'geheim' } }); assert.deepEqual([h.json.configured, h.json.needsCode, h.json.authorized], [true, true, true]); assert.ok(!h.text.includes('TEST-KEY'));
  delete process.env.ACCESS_CODE;
});
test('Fehler von Gemini werden verständlich übersetzt; fehlender Schlüssel wird klar gemeldet', async () => {
  upMode = '403'; const r = await call(chat, { body: { contents: [msg()] } }); assert.equal(r.json.error.kind, 'config'); assert.match(r.json.error.message, /GEMINI_API_KEY/); upMode = 'ok';
  const key = process.env.GEMINI_API_KEY; delete process.env.GEMINI_API_KEY;
  const n = await call(chat, { body: { contents: [msg()] } }); assert.equal(n.status, 500); assert.match(n.json.error.message, /GEMINI_API_KEY/);
  assert.equal((await call(health, { method: 'GET' })).json.configured, false); process.env.GEMINI_API_KEY = key;
});
test('Rate-Limit greift', async () => {
  process.env.RATE_LIMIT_PER_MIN = '5'; let last; for (let i = 0; i < 8; i++) last = await call(chat, { body: { contents: [msg()] }, headers: {} , });
  assert.equal(last.status, 429); assert.equal(last.json.error.kind, 'rate');
});
test.after(() => mock.close());
