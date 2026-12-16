// Kleine Helfer ohne Abhängigkeiten (Safari 14+)
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9äöüß\s]/g, ' ').replace(/\s+/g, ' ').trim();
export const clock = () => new Date().toTimeString().slice(0, 5);
export const fmtDist = m => m < 950 ? `${Math.max(5, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;
export const fmtDur = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} Min.` : `${Math.floor(m / 60)} Std. ${m % 60} Min.`; };
export const withTimeout = (p, ms, msg = 'timeout') => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);

export const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (_) {} }
};

// Mini-Eventbus
export class Emitter {
  constructor() { this.h = {}; }
  on(e, f) { (this.h[e] = this.h[e] || []).push(f); return () => this.off(e, f); }
  off(e, f) { this.h[e] = (this.h[e] || []).filter(x => x !== f); }
  emit(e, ...a) { (this.h[e] || []).slice().forEach(f => { try { f(...a); } catch (err) { console.error(err); } }); }
}

export const LANGS = [
  { code: 'de', name: 'Deutsch', tts: 'de-DE' }, { code: 'en', name: 'Englisch', tts: 'en-GB' },
  { code: 'es', name: 'Spanisch', tts: 'es-ES' }, { code: 'fr', name: 'Französisch', tts: 'fr-FR' },
  { code: 'it', name: 'Italienisch', tts: 'it-IT' }, { code: 'pt', name: 'Portugiesisch', tts: 'pt-PT' },
  { code: 'nl', name: 'Niederländisch', tts: 'nl-NL' }, { code: 'pl', name: 'Polnisch', tts: 'pl-PL' },
  { code: 'tr', name: 'Türkisch', tts: 'tr-TR' }, { code: 'ru', name: 'Russisch', tts: 'ru-RU' },
  { code: 'ar', name: 'Arabisch', tts: 'ar-SA' }, { code: 'ja', name: 'Japanisch', tts: 'ja-JP' },
  { code: 'zh', name: 'Chinesisch', tts: 'zh-CN' }, { code: 'ko', name: 'Koreanisch', tts: 'ko-KR' }
];
export const langByName = s => { const n = norm(s); return LANGS.find(l => norm(l.name) === n || l.code === n || norm(l.name).startsWith(n)) || null; };
