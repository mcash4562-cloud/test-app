// Persistenz auf dem Gerät (IndexedDB). Fällt bei gesperrtem Speicher (z. B. privater Modus) auf den Arbeitsspeicher zurück.
import { uid, norm } from './util.js';
let dbp = null; const mem = { items: [], history: [] }; export const dbInfo = { persistent: true };
const R = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function open() {
  if (dbp) return dbp;
  dbp = new Promise((ok, no) => {
    try {
      const r = indexedDB.open('iris-lens', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('items', { keyPath: 'id' }); d.createObjectStore('history', { keyPath: 'id' }); };
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('blocked'));
    } catch (e) { no(e); }
  }).catch(() => { dbInfo.persistent = false; return null; });
  return dbp;
}
async function st(name, mode = 'readonly') { const d = await open(); return d ? d.transaction(name, mode).objectStore(name) : null; }
const score = (it, toks) => { const hay = norm(it.text + ' ' + (it.cat || '')); let s = 0; for (const t of toks) { if (hay.includes(t)) s += 2; else if (t.length > 3 && hay.includes(t.slice(0, -1))) s += 1; } return s; };

export const db = {
  async add(item) { const it = { id: uid(), created: Date.now(), updated: Date.now(), ...item }; const s = await st('items', 'readwrite'); if (s) await R(s.put(it)); else mem.items.push(it); return it; },
  async update(id, patch) {
    const s = await st('items', 'readwrite');
    if (s) { const it = await R(s.get(id)); if (!it) return null; const n = { ...it, ...patch, updated: Date.now() }; await R(s.put(n)); return n; }
    const it = mem.items.find(x => x.id === id); if (!it) return null; Object.assign(it, patch, { updated: Date.now() }); return it;
  },
  async remove(id) { const s = await st('items', 'readwrite'); if (s) await R(s.delete(id)); else mem.items = mem.items.filter(x => x.id !== id); },
  async list(type) { const s = await st('items'); const all = s ? await R(s.getAll()) : mem.items.slice(); return (type ? all.filter(x => x.type === type) : all).sort((a, b) => b.created - a.created); },
  async addHistory(role, text) {
    const h = { id: uid(), ts: Date.now(), role, text: String(text).slice(0, 2000) }; const s = await st('history', 'readwrite');
    if (s) { await R(s.put(h)); const all = await R(s.getAll()); if (all.length > 300) { all.sort((a, b) => a.ts - b.ts).slice(0, all.length - 300).forEach(x => s.delete(x.id)); } } else { mem.history.push(h); mem.history = mem.history.slice(-300); }
    return h;
  },
  async history(n = 40) { const s = await st('history'); const all = s ? await R(s.getAll()) : mem.history.slice(); return all.sort((a, b) => a.ts - b.ts).slice(-n); },
  async search(q, { limit = 8 } = {}) {
    const toks = norm(q).split(' ').filter(t => t.length > 1); const items = await this.list(); const hist = await this.history(300);
    const pool = [...items.map(x => ({ kind: x.type, ...x })), ...hist.map(h => ({ kind: 'verlauf', id: h.id, text: h.text, created: h.ts, cat: h.role }))];
    if (!toks.length) return pool.sort((a, b) => b.created - a.created).slice(0, limit);
    return pool.map(x => ({ x, s: score(x, toks) })).filter(o => o.s > 0).sort((a, b) => b.s - a.s || b.x.created - a.x.created).slice(0, limit).map(o => o.x);
  },
  async clearHistory() { const s = await st('history', 'readwrite'); if (s) await R(s.clear()); else mem.history = []; },
  async clearAll() { for (const n of ['items', 'history']) { const s = await st(n, 'readwrite'); if (s) await R(s.clear()); } mem.items = []; mem.history = []; },
  async exportAll() { return { exported: new Date().toISOString(), items: await this.list(), history: await this.history(300) }; }
};
