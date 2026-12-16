// Tests ohne Netz und ohne API-Schlüssel: Streaming-Parser, HÖRE-Zeile, Werkzeugschleife, Werkzeug-Validierung.
import test from 'node:test'; import assert from 'node:assert/strict';
import { Assistant, chatStream } from '../public/js/ai.js';
import { createTools } from '../public/js/tools.js';
import { db } from '../public/js/db.js';
const setNav = v => Object.defineProperty(globalThis, 'navigator', { value: v, configurable: true, writable: true });

const sse = objs => objs.map(o => 'data: ' + JSON.stringify(o) + '\r\n\r\n').join('');
const cand = parts => ({ candidates: [{ content: { role: 'model', parts } }] });
function mockFetch(responses, seen = []) {
  setNav({ onLine: true }); globalThis.fetch = async (url, opt) => {
    seen.push({ url, body: JSON.parse(opt.body) }); const text = responses.shift();
    const bytes = new TextEncoder().encode(text), mid = Math.floor(bytes.length / 2); // absichtlich mitten im Ereignis teilen
    let i = 0; const chunks = [bytes.slice(0, mid), bytes.slice(mid)];
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => i < chunks.length ? { done: false, value: chunks[i++] } : { done: true } }) } };
  }; return seen;
}

test('Streaming-Parser setzt zerteilte Ereignisse zusammen', async () => {
  mockFetch([sse([cand([{ text: 'Hallo ' }]), cand([{ text: 'Welt.' }])])]);
  let got = ''; const r = await chatStream({ mode: 'chat', contents: [] }, { onText: d => got += d });
  assert.equal(got, 'Hallo Welt.'); assert.equal(r.text, 'Hallo Welt.'); assert.equal(r.calls.length, 0);
});

test('Sprachrunde: HÖRE-Zeile wird abgetrennt, Verlauf bleibt Text', async () => {
  const seen = mockFetch([sse([cand([{ text: 'HÖ' }]), cand([{ text: 'RE: Was steht da?\nDas ist ' }]), cand([{ text: 'ein Stoppschild.' }])])]);
  const a = new Assistant({ tools: { declarations: [], run: async () => ({}) }, settings: () => ({ reply: 'de', target: 'de' }) });
  const heard = [], deltas = []; a.on('heard', h => heard.push(h)); a.on('delta', d => deltas.push(d));
  await a.turn({ audio: { mime: 'audio/wav', b64: 'AAAA' }, frame: { b64: 'BBBB' } });
  assert.deepEqual(heard, ['Was steht da?']); assert.equal(deltas.join(''), 'Das ist ein Stoppschild.');
  assert.equal(a.hist[0].parts[0].text, 'Was steht da?');
  const parts = seen[0].body.contents.at(-1).parts; assert.ok(parts.some(p => p.inlineData && p.inlineData.mimeType === 'image/jpeg') && parts.some(p => p.inlineData && p.inlineData.mimeType === 'audio/wav'));
});

test('Werkzeugschleife: Aufruf → echtes Ergebnis → Folgeantwort; Signatur bleibt erhalten', async () => {
  const seen = mockFetch([
    sse([cand([{ functionCall: { name: 'create_note', args: { text: 'Hauptstr. 5', category: 'Adresse' } }, thoughtSignature: 'SIG123' }])]),
    sse([cand([{ text: 'Gespeichert.' }])])]);
  const ran = []; const a = new Assistant({ tools: { declarations: [], run: async (n, args) => { ran.push([n, args]); return { saved: true }; } }, settings: () => ({ reply: 'de', target: 'de' }) });
  const out = []; a.on('delta', d => out.push(d)); await a.turn({ text: 'Merk dir die Adresse', frame: null });
  assert.deepEqual(ran, [['create_note', { text: 'Hauptstr. 5', category: 'Adresse' }]]); assert.equal(out.join(''), 'Gespeichert.');
  const second = seen[1].body.contents; assert.equal(second.at(-2).parts[0].thoughtSignature, 'SIG123'); assert.deepEqual(second.at(-1).parts[0].functionResponse.response, { saved: true });
});

test('Abbruch (Unterbrechung) löst keinen Fehler aus', async () => {
  setNav({ onLine: true }); globalThis.fetch = async (u, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(Object.assign(new Error('x'), { name: 'AbortError' }))));
  const a = new Assistant({ tools: { declarations: [], run: async () => ({}) }, settings: () => ({ reply: 'de', target: 'de' }) });
  let aborted = false; a.on('aborted', () => aborted = true); const p = a.turn({ text: 'hi' }); setTimeout(() => a.cancel(), 10); await p; assert.ok(aborted);
});

test('Werkzeuge: Notiz/To-do wirklich gespeichert, unbekanntes Werkzeug und falsche Eingaben abgelehnt', async () => {
  await db.clearAll(); let changed = 0;
  const t = createTools({ nav: { active: false, stop() {} }, ui: { memoryChanged: () => changed++, setTranslation() {}, targetLang: () => ({ name: 'Deutsch' }) } });
  const n = await t.run('create_note', { text: ' Bahnhofstr. 1 ', category: 'Adresse' }); assert.equal(n.saved, true);
  assert.equal((await t.run('create_todo', { text: 'Milch kaufen' })).saved, true);
  const f = await t.run('search_memory', { query: 'bahnhofstr' }); assert.equal(f.count, 1); assert.equal(f.results[0].kategorie, 'Adresse');
  assert.equal((await t.run('list_todos', {})).count, 1); assert.equal((await t.run('complete_todo', { text: 'milch' })).completed, 'Milch kaufen');
  assert.ok((await t.run('create_note', { text: '' })).error); assert.ok((await t.run('rm_rf', {})).error); assert.equal(changed, 3);
});
