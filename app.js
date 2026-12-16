// IRIS Lens: Oberfläche und Steuerung. Verbindet Kamera, Mikrofon, KI, Navigation, Gedächtnis und Übersetzung.
import { $, $$, esc, clock, fmtDist, fmtDur, store, LANGS, sleep, norm, Emitter } from './util.js';
import { Camera } from './camera.js';
import { Mic, Speaker, pcmToWavB64 } from './audio.js';
import { db, dbInfo } from './db.js';
import { Geo, Navigator, CATS, geocode, nearby } from './nav.js';
import { createTools } from './tools.js';
import { Backend, Assistant, translateFrame, AIError } from './ai.js';

// ---------- Zustand und Einstellungen ----------
const DEF = { reply: 'de', target: 'de', voice: true, continuous: false, trSpeak: false, trEvery: 2500 };
const S = { ...DEF, ...store.get('iris.settings', {}) };
const saveS = () => store.set('iris.settings', S);
const langOf = c => LANGS.find(l => l.code === c) || LANGS[0];

const mic = new Mic(), speaker = new Speaker(), nav = new Navigator();
let cap = null, listening = false, turnBusy = false, loopOn = false, camWanted = false, lastSent = 0, lastLatency = 0;
let trOn = false, trBusy = false, trSig = null, trLastAt = 0, trShownAt = 0, trLastText = '', trCtl = null, trData = null;
let micTimer = null, wake = null, started = false;

speaker.enabled = S.voice; speaker.lang = langOf(S.reply).tts;
Camera.attach($('#cam'));

// ---------- Kleine UI-Helfer ----------
const toastEl = $('#toast'); let toastT;
function toast(msg, ms = 4500, info = false) { toastEl.textContent = msg; toastEl.classList.toggle('info', info); toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms); }
const LABEL = { idle: 'Bereit', listening: 'Ich höre zu', thinking: 'Denke nach …', speaking: 'Spreche', off: 'Offline' };
function refresh() {
  let s = 'idle';
  if (Backend.online === false) s = 'off';
  if (cap) s = 'listening';
  if (turnBusy) s = speaker.speaking ? 'speaking' : 'thinking'; else if (speaker.speaking) s = 'speaking';
  document.body.dataset.state = s; $('#status').textContent = LABEL[s];
  document.body.dataset.listen = listening ? '1' : '0';
}
const stopSpeech = () => { speaker.stop(); mic.paused = false; refresh(); };

function openSheet(id) { $$('.sheet').forEach(s => s.classList.toggle('open', s.id === id)); document.body.classList.add('sheet-open'); }
function closeSheets() { $$('.sheet').forEach(s => s.classList.remove('open')); document.body.classList.remove('sheet-open'); if (document.activeElement) document.activeElement.blur(); }
$('#backdrop').onclick = closeSheets; $$('[data-close]').forEach(b => b.onclick = closeSheets);

function errText(e) {
  if (!e) return 'Unbekannter Fehler.';
  if (e instanceof AIError) return e.message;
  if (e.kind) return e.message;          // NavError
  return e.message || String(e);
}
function fail(e) {
  if (e && e.name === 'AbortError') return;
  console.error(e);
  if (e instanceof AIError && e.kind === 'auth') { toast('Bitte den Zugangscode in den Einstellungen eingeben.', 6000); openSheet('sh-set'); fillSettings(); return; }
  toast(errText(e), 7000);
}

// ---------- Kamera ----------
function camErr(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Kamerazugriff verweigert. In Safari: „aA“ → Website-Einstellungen → Kamera → Erlauben.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Keine passende Kamera gefunden.';
  if (n === 'NotReadableError') return 'Die Kamera wird gerade von einer anderen App benutzt.';
  if (n === 'NoAPI') return 'Kamerazugriff braucht eine HTTPS-Verbindung.';
  return 'Die Kamera konnte nicht gestartet werden.';
}
async function startCamera() {
  camWanted = true; const ok = await Camera.start();
  if (!ok) { camWanted = false; toast(camErr(Camera.error), 8000); }
  syncCam(); return ok;
}
function syncCam() {
  document.body.dataset.cam = Camera.on ? '1' : '0';
  $('#b-cam use').setAttribute('href', Camera.on ? '#i-cam' : '#i-camoff'); $('#b-cam').classList.toggle('on', Camera.on);
  updateLive();
}
// Achtung: Camera hat ein Feld „on“ (Boolean), das die Emitter-Methode on() überdeckt. Deshalb Abonnement über den Prototyp.
const camSub = (ev, f) => Emitter.prototype.on.call(Camera, ev, f);
camSub('change', syncCam);
camSub('ended', () => { syncCam(); if (!document.hidden) toast('Die Kamera wurde unterbrochen.'); });
$('#b-cam').onclick = () => { if (Camera.on) { camWanted = false; Camera.stop(); setTr(false); } else startCamera(); };
$('#camon').onclick = () => startCamera();
$('#b-flip').onclick = async () => { if (!Camera.on) return; const ok = await Camera.flip(); if (!ok) toast(camErr(Camera.error)); };

// Ehrliche LIVE-Anzeige: „LIVE“ nur, wenn gerade wirklich Bilder an die KI gehen
function updateLive() {
  const el = $('#live'), t = $('#live-t'), sending = Camera.on && (trOn || Date.now() - lastSent < 15000);
  el.className = 'pill' + (sending ? ' live' : Camera.on ? ' cam' : '');
  t.textContent = !Camera.on ? 'KAMERA AUS' : sending ? 'LIVE · KI SIEHT' : 'KAMERA AN';
}
setInterval(() => { $('#clock').textContent = clock(); updateLive(); }, 1000); $('#clock').textContent = clock();

// ---------- Mikrofon / Sprache ----------
function micErr(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Mikrofonzugriff verweigert. In Safari: „aA“ → Website-Einstellungen → Mikrofon → Erlauben. Du kannst auch tippen.';
  if (n === 'NoAPI') return 'Das Mikrofon braucht eine HTTPS-Verbindung.';
  if (n === 'NotFoundError') return 'Kein Mikrofon gefunden.';
  return 'Das Mikrofon konnte nicht gestartet werden. Du kannst auch tippen.';
}
async function ensureMic() { mic.prime(); if (mic.active) return true; try { await mic.open(); return true; } catch (e) { toast(micErr(e), 8000); return false; } }
function micIdleClose() { clearTimeout(micTimer); if (listening) return; micTimer = setTimeout(() => { if (!cap && !turnBusy && !listening) mic.close(); }, 25000); }
mic.on('ended', () => { if (!document.hidden) toast('Das Mikrofon wurde getrennt.'); });
let lvl = 0, lvlRaf = 0; mic.on('level', l => { lvl = l; if (!lvlRaf) lvlRaf = requestAnimationFrame(() => { lvlRaf = 0; $('#orb').style.setProperty('--lvl', cap ? lvl.toFixed(2) : '0'); }); });

speaker.on('start', () => { mic.paused = true; if (cap && !cap.ptt) cap.cancel(); refresh(); });
speaker.on('idle', () => { setTimeout(() => { if (!speaker.speaking) mic.paused = false; }, 350); refresh(); });

async function pushToTalk() {
  if (!(await ensureMic())) return;
  clearTimeout(micTimer);
  const c = mic.capture({ recordAll: true, silenceMs: 1400, maxMs: 25000, noSpeechMs: 7000 }); c.ptt = true; cap = c; refresh();
  const r = await c.promise; cap = null; refresh();
  if (r.hadSpeech) await runTurn({ audio: pcmToWavB64(r.pcm, r.sr) }); else toast('Ich habe nichts gehört.', 2500, true);
  micIdleClose();
}
async function listenLoop() {
  if (loopOn) return; loopOn = true;
  while (listening) {
    if (!(await ensureMic())) { listening = false; break; }
    if (speaker.speaking || turnBusy || document.hidden) { await sleep(200); continue; }
    cap = mic.capture({ silenceMs: 1100, maxMs: 20000 }); refresh();
    const r = await cap.promise; cap = null; refresh();
    if (!listening) break;
    if (r.hadSpeech) { await runTurn({ audio: pcmToWavB64(r.pcm, r.sr) }); await sleep(250); }
  }
  loopOn = false; if (cap) { cap.cancel(); cap = null; } refresh(); micIdleClose();
}
function setListening(on) {
  if (on === listening) return; listening = on; refresh();
  if (on) { mic.prime(); listenLoop(); toast('Dauergespräch an: sprich einfach los.', 2500, true); } else if (cap) cap.cancel();
}
function interrupt() { ai.cancel(); stopSpeech(); if (cap && cap.ptt) cap.cancel(); }

$('#orb').onclick = () => {
  mic.prime(); speaker.unlock();
  if (turnBusy || speaker.speaking) { interrupt(); return; }
  if (S.continuous) { setListening(!listening); return; }
  if (cap) { cap.stop(); return; }
  pushToTalk();
};

// ---------- KI-Runde ----------
const ui = {
  memoryChanged() { if ($('#sh-mem').classList.contains('open')) renderMem(); },
  setTranslation(on, lang) { if (lang) { S.target = lang.code; saveS(); } setTr(on, true); fillSettings(); },
  targetLang() { return langOf(S.target); }
};
const tools = createTools({ nav, ui });
const ai = new Assistant({ tools, settings: () => S });

const bub = $('#bubble'), bMe = $('#b-me'), bAi = $('#b-ai'), bAct = $('#b-act'); let bubT;
function bubReset(me = '') { clearTimeout(bubT); bMe.textContent = me; bAi.textContent = ''; bAct.innerHTML = ''; bub.hidden = false; }
function bubLater(ms = 9000) { clearTimeout(bubT); bubT = setTimeout(() => { if (!turnBusy && !speaker.speaking) bub.hidden = true; else bubLater(3000); }, ms); }
bub.onclick = () => { bub.hidden = true; };
const ACT = {
  create_note: r => r.saved ? 'Notiz gespeichert' : null, create_todo: r => r.saved ? 'To-do hinzugefügt' : null, complete_todo: r => r.completed ? 'To-do erledigt' : null,
  start_navigation: r => r.started ? 'Navigation gestartet' : null, stop_navigation: r => r.stopped ? 'Navigation beendet' : null, set_translation: r => r.enabled != null ? (r.enabled ? 'Übersetzung an' : 'Übersetzung aus') : null,
  search_places: r => r.places ? 'Orte gesucht' : null, get_current_location: r => r.latitude != null ? 'Standort abgefragt' : null, search_memory: r => r.results ? 'Gedächtnis durchsucht' : null, list_todos: r => r.todos ? 'To-dos gelesen' : null
};
ai.on('heard', t => { bMe.textContent = 'Du: ' + t; });
ai.on('delta', d => { bAi.textContent += d; bub.scrollTop = bub.scrollHeight; if (S.voice) speaker.feed(d, langOf(S.reply).tts); });
ai.on('done', () => { if (S.voice) speaker.flush(langOf(S.reply).tts); });
ai.on('latency', ms => { lastLatency = ms; });
ai.on('unclear', () => { bub.hidden = true; toast('Das habe ich nicht verstanden. Versuch es nochmal.', 3000, true); });
ai.on('tool', ({ name, result }) => {
  const s = document.createElement('span');
  if (result && result.error) { s.className = 'err'; s.textContent = result.error; } else { const f = ACT[name]; const t = f && f(result || {}); if (!t) return; s.textContent = '✓ ' + t; }
  bAct.appendChild(s);
});

async function runTurn({ text, audio }) {
  if (turnBusy) return; turnBusy = true; stopSpeech(); refresh();
  bubReset(text ? 'Du: ' + text : 'Du: …');
  try {
    const frame = Camera.on ? Camera.frame(768, 0.72) : null;
    if (frame) { Camera.sent++; lastSent = Date.now(); updateLive(); }
    await ai.turn({ text, audio, frame });
  } catch (e) { bub.hidden = true; fail(e); }
  finally { turnBusy = false; refresh(); await speaker.idle(); refresh(); bubLater(); micIdleClose(); }
}
$$('#chips button').forEach(b => b.onclick = () => { mic.prime(); speaker.unlock(); runTurn({ text: b.dataset.q }); });

// Texteingabe
const typebar = $('#typebar'), typein = $('#typein');
$('#b-type').onclick = () => { typebar.hidden = !typebar.hidden; $('#b-type').classList.toggle('on', !typebar.hidden); if (!typebar.hidden) typein.focus(); };
const sendTyped = () => { const t = typein.value.trim(); if (!t) return; typein.value = ''; typein.blur(); typebar.hidden = true; $('#b-type').classList.remove('on'); mic.prime(); speaker.unlock(); if (turnBusy) interrupt(); runTurn({ text: t }); };
$('#typego').onclick = sendTyped; typein.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); sendTyped(); } };

// ---------- Live-Übersetzung ----------
function setTr(on, quiet) {
  if (on && !Camera.on) { if (!quiet) toast('Schalte zuerst die Kamera ein.'); on = false; }
  if (on && Backend.info && !Backend.info.configured) { toast('Der Server hat keinen KI-Schlüssel (siehe README).', 6000); on = false; }
  if (on !== trOn) { trOn = on; if (!on && trCtl) trCtl.abort(); trSig = null; trLastAt = 0; if (!on) hideTr(); }
  $('#b-tr').classList.toggle('on', trOn); if (!trOn) $('#b-tr').classList.remove('busy'); updateLive();
}
function hideTr() { $('#tr').hidden = true; trData = null; trLastText = ''; }
function showTr(j) {
  trData = j; trShownAt = Date.now();
  const src = j.source_language || 'Unbekannt';
  $('#tr-lang').textContent = j.same_language ? `Text auf ${langOf(S.target).name}` : `${src} → ${langOf(S.target).name}`;
  $('#tr-out').textContent = j.translation || j.original || ''; $('#tr-src').textContent = j.same_language ? '' : (j.original || ''); $('#tr').hidden = false;
}
$('#b-tr').onclick = () => { mic.prime(); speaker.unlock(); setTr(!trOn); if (trOn) toast(`Übersetzung nach ${langOf(S.target).name} aktiv. Richte die Kamera auf Text.`, 3500, true); };
$('#tr-x').onclick = hideTr;
$('#tr-say').onclick = () => { if (trData) { speaker.say(trData.translation || '', langOf(S.target).tts); } };

async function trTick() {
  if (!trOn || trBusy || turnBusy || document.hidden || !Camera.on || Backend.online === false) return;
  const now = Date.now(); if (now - trLastAt < S.trEvery) return;
  const score = Camera.changeScore(trSig), stale = now - trLastAt > 20000;
  if (trLastAt && score < 0.09 && !stale) return;   // Szene unverändert: kein API-Aufruf
  trSig = Camera.signature(); trLastAt = now; trBusy = true; $('#b-tr').classList.add('busy');
  const frame = Camera.frame(1024, 0.7); if (!frame) { trBusy = false; return; }
  Camera.sent++; lastSent = now; trCtl = new AbortController();
  try {
    const j = await translateFrame(frame, S.target, trCtl.signal);
    if (!trOn) return;
    if (j.found && (j.translation || j.original)) {
      const key = norm(j.translation || j.original).slice(0, 400);
      if (key !== trLastText) { trLastText = key; showTr(j); if (S.trSpeak && !turnBusy && !speaker.speaking && !j.same_language) speaker.say(j.translation, langOf(S.target).tts); } else trShownAt = Date.now();
    } else if (trData && Date.now() - trShownAt > 6000) hideTr();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    if (e instanceof AIError && ['auth', 'config', 'quota', 'rate'].includes(e.kind)) { setTr(false, true); fail(e); }
    else { trLastAt = Date.now() + 5000; if (e instanceof AIError && e.kind !== 'net') toast(e.message, 3500); }
  } finally { trBusy = false; $('#b-tr').classList.remove('busy'); }
}
setInterval(trTick, 600);

// ---------- Navigation ----------
nav.on('say', t => { if (!S.voice) return; speaker.feed(t + ' ', 'de-DE'); speaker.flush('de-DE'); });
nav.on('update', st => {
  const h = $('#navhud'); h.hidden = false;
  $('#nv-t').textContent = st.step.text; $('#nv-s').textContent = `${fmtDist(st.toManeuver)} · noch ${fmtDist(st.remaining)} · ${fmtDur(st.eta)} · ${st.dest.name}`;
  $('#nv-w').textContent = st.offRoute ? 'Abseits der Route …' : (!st.hasHeading ? 'Kompass aus: Pfeil zeigt die Abbiegerichtung.' : '');
  $('#nv-arr').style.transform = `rotate(${Math.round(st.arrow != null ? st.arrow : st.icon)}deg)`;
});
nav.on('rerouting', () => { $('#nv-w').textContent = 'Route wird neu berechnet …'; });
nav.on('arrive', d => { $('#navhud').hidden = true; toast(`Ziel erreicht: ${d.name}`, 5000, true); if (S.voice) { speaker.feed('Du hast dein Ziel erreicht. ', 'de-DE'); speaker.flush('de-DE'); } });
nav.on('stop', () => { $('#navhud').hidden = true; });
nav.on('error', e => toast(errText(e), 6000));
$('#nv-stop').onclick = () => { nav.stop(); stopSpeech(); };
Geo.on('error', e => toast(errText(e), 7000));

const navMsg = t => { $('#nav-msg').textContent = t || ''; };
function renderPlaces(list) {
  const box = $('#nav-list'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="empty">Nichts gefunden.</div>'; return; }
  list.forEach((p, i) => { const d = document.createElement('div'); d.className = 'item pick'; d.dataset.i = i; d.innerHTML = `<div class="body"><div class="txt">${esc(p.name)}</div><small>${esc(p.address || p.category || '')}${p.distance != null ? ' · ' + fmtDist(p.distance) : ''}</small></div>`; d.onclick = () => startNavTo(p); box.appendChild(d); });
}
async function startNavTo(p) {
  try { navMsg('Route wird berechnet …'); await nav.start({ name: p.name, lat: p.lat, lon: p.lon, address: p.address }); navMsg(''); closeSheets(); }
  catch (e) { navMsg(errText(e)); }
}
async function navSearch(q) {
  q = q.trim(); if (!q) return; navMsg('Suche …'); $('#nav-list').innerHTML = '';
  let pos = null; try { pos = await Geo.get(); } catch (e) { navMsg(errText(e) + ' Die Suche läuft ohne Standort, die Navigation braucht ihn.'); }
  try { const r = await geocode(q, pos); if (pos) navMsg(''); else if (!r.length) navMsg('Nichts gefunden.'); renderPlaces(r); } catch (e) { navMsg(errText(e)); }
}
async function navCat(cat) {
  navMsg(`Suche ${CATS[cat].label} in deiner Nähe …`); $('#nav-list').innerHTML = '';
  try { const pos = await Geo.get(); const r = await nearby(cat, pos); navMsg(r.length ? '' : 'In der Nähe nichts gefunden.'); renderPlaces(r); } catch (e) { navMsg(errText(e)); }
}
$('#nav-cats').innerHTML = Object.entries(CATS).map(([k, c]) => `<button data-c="${k}">${esc(c.label)}</button>`).join('');
$('#nav-cats').onclick = e => { const b = e.target.closest('button'); if (b) navCat(b.dataset.c); };
$('#nav-go').onclick = () => navSearch($('#nav-q').value); $('#nav-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); navSearch($('#nav-q').value); } };
$('#nav-home').onclick = async () => {
  const home = (await db.list('note')).find(n => norm(n.cat) === 'zuhause');
  if (!home) { navMsg('Keine Heimatadresse gespeichert. Sag zum Beispiel: „Merk dir meine Heimatadresse: Musterstraße 1, Berlin“, oder lege unter Notizen einen Eintrag mit der Kategorie „Zuhause“ an.'); return; }
  navMsg('Heimatadresse wird gesucht …');
  try { const pos = await Geo.get(), r = await geocode(home.text, pos); if (!r[0]) { navMsg('Die gespeicherte Heimatadresse wurde nicht gefunden.'); return; } await startNavTo(r[0]); } catch (e) { navMsg(errText(e)); }
};
$('#b-nav').onclick = () => { navMsg(''); openSheet('sh-nav'); };

// ---------- Gedächtnis ----------
let memTab = 'note', memQ = '', editing = null, armed = null;
const fmtT = ts => new Date(ts).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
async function renderMem() {
  const box = $('#mem-list'); let items;
  if (memQ.trim()) items = await db.search(memQ, { limit: 40 });
  else if (memTab === 'verlauf') items = (await db.history(100)).reverse().map(h => ({ kind: 'verlauf', id: h.id, text: h.text, created: h.ts, cat: h.role === 'user' ? 'Du' : 'IRIS' }));
  else items = (await db.list(memTab)).map(x => ({ ...x, kind: x.type }));
  $('#mem-addrow').hidden = memTab === 'verlauf' || !!memQ.trim();
  if (!items.length) { box.innerHTML = `<div class="empty">${memQ.trim() ? 'Nichts gefunden.' : memTab === 'verlauf' ? 'Noch kein Gesprächsverlauf.' : memTab === 'todo' ? 'Noch keine To-dos. Sag „Füg das zu meiner To-do-Liste hinzu“.' : 'Noch keine Notizen. Sag „Merk dir das“ oder füge unten eine hinzu.'}</div>`; return; }
  box.innerHTML = items.map(x => {
    const ed = editing === x.id, act = x.kind !== 'verlauf';
    const body = ed ? `<textarea data-f="text">${esc(x.text)}</textarea>${x.kind === 'note' ? `<input class="inp" data-f="cat" value="${esc(x.cat || '')}" placeholder="Kategorie" style="margin-top:6px">` : ''}<div class="row" style="margin-top:6px"><button class="btn sm" data-a="save" data-id="${x.id}">Speichern</button><button class="btn sm" data-a="cancel">Abbrechen</button></div>`
      : `<div class="txt">${esc(x.text)}</div><small>${x.cat && x.kind !== 'todo' ? `<span class="tag">${esc(x.cat)}</span>` : ''}${fmtT(x.created)}</small>`;
    return `<div class="item${x.done ? ' done' : ''}">${x.kind === 'todo' && !ed ? `<input type="checkbox" data-a="tick" data-id="${x.id}"${x.done ? ' checked' : ''}>` : ''}<div class="body">${body}</div>${act && !ed ? `<div class="acts"><button data-a="edit" data-id="${x.id}" aria-label="Bearbeiten"><svg class="ic"><use href="#i-edit"/></svg></button><button class="${armed === x.id ? 'sure' : ''}" data-a="del" data-id="${x.id}" aria-label="Löschen">${armed === x.id ? 'Löschen?' : '<svg class="ic"><use href="#i-trash"/></svg>'}</button></div>` : ''}</div>`;
  }).join('');
}
$('#mem-list').onclick = async e => {
  const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, id = b.dataset.id;
  try {
    if (a === 'tick') { await db.update(id, { done: b.checked }); }
    else if (a === 'edit') { editing = id; armed = null; }
    else if (a === 'cancel') editing = null;
    else if (a === 'save') { const it = b.closest('.item'), patch = { text: it.querySelector('[data-f=text]').value.trim() }; const c = it.querySelector('[data-f=cat]'); if (c) patch.cat = c.value.trim() || 'Notiz'; if (!patch.text) { toast('Der Text darf nicht leer sein.'); return; } await db.update(id, patch); editing = null; }
    else if (a === 'del') { if (armed === id) { await db.remove(id); armed = null; } else { armed = id; setTimeout(() => { if (armed === id) { armed = null; renderMem(); } }, 3500); } }
  } catch (err) { toast('Speichern nicht möglich: ' + errText(err)); }
  renderMem();
};
$('#mem-tabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; memTab = b.dataset.t; memQ = ''; $('#mem-q').value = ''; editing = armed = null; $$('#mem-tabs button').forEach(x => x.classList.toggle('on', x === b)); renderMem(); };
$('#mem-q').oninput = e => { memQ = e.target.value; renderMem(); };
async function addMem() { const t = $('#mem-new').value.trim(); if (!t) return; try { await db.add(memTab === 'todo' ? { type: 'todo', text: t.slice(0, 300), done: false, cat: 'To-do' } : { type: 'note', text: t.slice(0, 600), cat: 'Notiz' }); $('#mem-new').value = ''; renderMem(); } catch (e) { toast('Speichern nicht möglich.'); } }
$('#mem-add').onclick = addMem; $('#mem-new').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addMem(); } };
$('#b-mem').onclick = () => { editing = armed = null; openSheet('sh-mem'); renderMem(); };

// ---------- Einstellungen ----------
const opts = sel => LANGS.map(l => `<option value="${l.code}"${l.code === sel ? ' selected' : ''}>${l.name}</option>`).join('');
function diagText() {
  const i = Backend.info;
  return [
    `Server: ${i ? (i.configured ? 'bereit' : 'KEIN API-Schlüssel hinterlegt') : 'nicht erreichbar'}${i && i.needsCode ? (i.authorized ? ' · Zugangscode ok' : ' · Zugangscode nötig') : ''}`,
    `Modell: ${i ? i.model : '–'}`,
    `Kamera: ${Camera.on ? `${Camera.size} · ${Camera.facing === 'user' ? 'vorne' : 'hinten'}` : 'aus'} · an KI gesendete Bilder: ${Camera.sent}`,
    `Mikrofon: ${mic.active ? mic.mode : 'zu'} · ${mic.sr} Hz`,
    `Sprachausgabe: ${speaker.supported ? 'verfügbar' : 'NICHT verfügbar'}`,
    `Speicher: ${dbInfo.persistent ? 'dauerhaft (IndexedDB)' : 'nur Arbeitsspeicher (privater Modus?)'}`,
    `Standort: ${Geo.last ? 'Genauigkeit ' + Math.round(Geo.last.acc) + ' m' : 'noch nicht abgefragt'} · Kompass: ${Geo.compassOn ? 'an' : 'aus'}`,
    `Erste KI-Antwort nach: ${lastLatency ? (lastLatency / 1000).toFixed(1) + ' s' : '–'}`
  ].join('\n');
}
function fillSettings() {
  $('#s-reply').innerHTML = opts(S.reply); $('#s-target').innerHTML = opts(S.target); $('#s-voice').checked = S.voice; $('#s-cont').checked = S.continuous; $('#s-trspeak').checked = S.trSpeak; $('#s-treval').value = String(S.trEvery);
  $('#code-box').hidden = !(Backend.info && Backend.info.needsCode) && !Backend.code; $('#s-code').value = Backend.code || ''; $('#s-compass').hidden = Geo.compassOn; $('#diag').textContent = diagText();
}
$('#b-set').onclick = async () => { fillSettings(); openSheet('sh-set'); await Backend.check(); fillSettings(); };
const on = (id, f) => $(id).addEventListener('change', f);
on('#s-reply', e => { S.reply = e.target.value; speaker.lang = langOf(S.reply).tts; saveS(); ai.clear(); });
on('#s-target', e => { S.target = e.target.value; saveS(); hideTr(); trSig = null; trLastAt = 0; });
on('#s-voice', e => { S.voice = e.target.checked; speaker.enabled = S.voice; if (!S.voice) stopSpeech(); saveS(); });
on('#s-cont', e => { S.continuous = e.target.checked; saveS(); if (!S.continuous) setListening(false); else toast('Tippe auf den Kreis, um das Dauergespräch zu starten.', 3500, true); });
on('#s-trspeak', e => { S.trSpeak = e.target.checked; saveS(); });
on('#s-treval', e => { S.trEvery = +e.target.value; saveS(); });
$('#s-codesave').onclick = async () => { Backend.setCode($('#s-code').value.trim()); await Backend.check(); fillSettings(); toast(Backend.info && Backend.info.authorized ? 'Zugangscode akzeptiert.' : 'Zugangscode ist falsch.', 3000, true); };
$('#s-compass').onclick = async () => { const ok = await Geo.enableCompass(); toast(ok ? 'Kompass aktiv.' : 'Kompass nicht erlaubt. Safari: Einstellungen → Safari → Bewegung & Ausrichtung.', 5000, ok); fillSettings(); };
let armAll = 0;
$('#d-export').onclick = async () => { try { const blob = new Blob([JSON.stringify(await db.exportAll(), null, 2)], { type: 'application/json' }), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'iris-daten.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); } catch (e) { toast('Export nicht möglich.'); } };
$('#d-hist').onclick = async () => { await db.clearHistory(); ai.clear(); toast('Verlauf gelöscht.', 2500, true); if ($('#sh-mem').classList.contains('open')) renderMem(); };
$('#d-all').onclick = async e => { if (Date.now() - armAll > 4000) { armAll = Date.now(); e.target.textContent = 'Wirklich alles löschen?'; setTimeout(() => { e.target.textContent = 'Alles löschen'; }, 4000); return; } armAll = 0; e.target.textContent = 'Alles löschen'; await db.clearAll(); ai.clear(); toast('Alle gespeicherten Daten gelöscht.', 3000, true); };

// ---------- Verbindung, Lebenszyklus ----------
Backend.on('status', i => { document.body.dataset.conn = Backend.online === false ? 'off' : !i ? 'unknown' : !i.configured ? 'nokey' : (i.needsCode && !i.authorized) ? 'auth' : 'ok'; refresh(); });
addEventListener('online', () => Backend.check()); addEventListener('offline', () => { Backend.online = false; Backend.emit('status', Backend.info); });
async function wakeLock() { try { if ('wakeLock' in navigator && !document.hidden && started) { wake = await navigator.wakeLock.request('screen'); } } catch (_) {} }
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { if (cap) cap.cancel(); trCtl && trCtl.abort(); return; }
  if (!started) return;
  wakeLock(); Backend.check(); mic.prime();
  if (camWanted && !(Camera.stream && Camera.stream.active)) { const ok = await startCamera(); if (ok) toast('Kamera wieder aktiv.', 2000, true); }
});

// ---------- Start ----------
async function activate(withCamera) {
  mic.prime(); speaker.unlock(); $('#go').disabled = $('#go-voice').disabled = true;
  await Geo.enableCompass();                       // iOS verlangt dafür eine direkte Berührung
  started = true; $('#start').hidden = true; $('#lens').hidden = false; wakeLock();
  if (withCamera) await startCamera(); else syncCam();
  await ensureMic(); micIdleClose();
  refresh(); if (S.continuous) toast('Dauergespräch ist an: tippe auf den Kreis zum Starten.', 3500, true);
}
$('#go').onclick = () => activate(true); $('#go-voice').onclick = () => activate(false);

(async function init() {
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone) $('#st-ios').hidden = false;
  if (!window.isSecureContext && location.hostname !== 'localhost') { const w = $('#st-warn'); w.hidden = false; w.textContent = 'Diese Seite läuft ohne HTTPS: Kamera, Mikrofon und Standort funktionieren so nicht. Bitte über die https-Adresse öffnen.'; }
  const i = await Backend.check(); const w = $('#st-warn');
  if (!i) { w.hidden = false; w.textContent = 'Der Server ist nicht erreichbar. Kamera, Navigation und Notizen gehen, die KI braucht aber eine Verbindung.'; }
  else if (!i.configured) { w.hidden = false; w.textContent = 'Auf dem Server fehlt GEMINI_API_KEY. Ohne ihn kann die KI nicht antworten (siehe README, Schritt 3).'; }
  else if (i.needsCode && !i.authorized) { w.hidden = false; w.textContent = 'Der Server verlangt einen Zugangscode. Du gibst ihn nach dem Start unter Einstellungen ein.'; }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  refresh();
})();
