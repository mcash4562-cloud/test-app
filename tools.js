// Werkzeuge, die die KI aufrufen darf. Jeder Aufruf wird validiert; es wird nie Code ausgeführt, den die KI schreibt.
import { db } from './db.js';
import { Geo, geocode, reverse, nearby, CATS } from './nav.js';
import { norm, langByName, withTimeout } from './util.js';

const CAT_ENUM = Object.keys(CATS);
const str = (v, max = 400) => { if (typeof v !== 'string') throw new Error('Text erwartet'); const s = v.trim().slice(0, max); if (!s) throw new Error('Text ist leer'); return s; };
const dt = ts => new Date(ts).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const place = p => ({ name: p.name, address: p.address || null, distance_m: p.distance != null ? Math.round(p.distance) : null, latitude: +p.lat.toFixed(5), longitude: +p.lon.toFixed(5) });
const HOME = /^(zuhause|zu hause|nach hause|home|heim|meine wohnung)$/i;

export function createTools({ nav, ui }) {
  const O = (properties = {}, required = []) => ({ type: 'OBJECT', properties, required });
  const declarations = [
    { name: 'get_current_time', description: 'Aktuelles Datum und Uhrzeit des Nutzers.' },
    { name: 'get_current_location', description: 'Echter aktueller Standort des Nutzers (Koordinaten und Adresse). Nur nutzen, wenn der Standort gefragt ist oder für Orte/Navigation gebraucht wird.' },
    { name: 'search_places', description: 'Sucht echte Orte in der Nähe des Nutzers, z. B. nächster Supermarkt, Apotheke, Restaurant, oder einen benannten Ort.', parameters: O({ category: { type: 'STRING', enum: CAT_ENUM, description: 'Ortskategorie' }, query: { type: 'STRING', description: 'Freier Suchbegriff oder Adresse, wenn keine Kategorie passt' } }) },
    { name: 'start_navigation', description: 'Startet eine echte Fußgänger-Navigation mit Sprachansagen und Richtungspfeil. Ziel entweder als Name/Adresse, als Kategorie (nächstgelegener Ort) oder „zuhause“.', parameters: O({ destination: { type: 'STRING', description: 'Ziel (Name, Adresse oder „zuhause“)' }, category: { type: 'STRING', enum: CAT_ENUM, description: 'Statt eines Ziels: nächstgelegener Ort dieser Kategorie' } }) },
    { name: 'stop_navigation', description: 'Beendet die laufende Navigation.' },
    { name: 'create_note', description: 'Speichert eine Notiz dauerhaft auf dem Gerät (z. B. eine Adresse von einem Schild, eine Idee, die Heimatadresse mit Kategorie „Zuhause“).', parameters: O({ text: { type: 'STRING', description: 'Inhalt der Notiz' }, category: { type: 'STRING', description: 'Kategorie, z. B. Notiz, Adresse, Zuhause, Idee, Einkauf, Fakt' } }, ['text']) },
    { name: 'create_todo', description: 'Fügt einen Eintrag zur To-do-Liste hinzu.', parameters: O({ text: { type: 'STRING', description: 'Aufgabe' } }, ['text']) },
    { name: 'list_todos', description: 'Listet die To-dos auf.', parameters: O({ status: { type: 'STRING', enum: ['open', 'done', 'all'] } }) },
    { name: 'complete_todo', description: 'Hakt ein To-do als erledigt ab.', parameters: O({ text: { type: 'STRING', description: 'Teil des To-do-Textes' } }, ['text']) },
    { name: 'search_memory', description: 'Durchsucht gespeicherte Notizen, To-dos und den bisherigen Gesprächsverlauf (z. B. „Was habe ich dir vorhin gesagt?“).', parameters: O({ query: { type: 'STRING', description: 'Suchbegriffe; leer = neueste Einträge' } }) },
    { name: 'set_translation', description: 'Schaltet die Live-Übersetzung von Kameratext ein oder aus und setzt optional die Zielsprache.', parameters: O({ enabled: { type: 'BOOLEAN' }, target_language: { type: 'STRING', description: 'Zielsprache, z. B. Deutsch, Englisch, Spanisch' } }, ['enabled']) }
  ];

  const needPos = async () => { try { return { pos: await Geo.get() }; } catch (e) { return { err: e.message }; } };
  const impl = {
    async get_current_time() { const d = new Date(); return { lokal: d.toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' }), iso: d.toISOString() }; },
    async get_current_location() { const { pos, err } = await needPos(); if (err) return { error: err }; return { latitude: +pos.lat.toFixed(5), longitude: +pos.lon.toFixed(5), accuracy_m: Math.round(pos.acc), address: await reverse(pos) }; },
    async search_places(a) {
      const { pos, err } = await needPos(); if (err) return { error: err };
      let res = [];
      if (a.category) { if (!CATS[a.category]) throw new Error('Unbekannte Kategorie'); res = await nearby(a.category, pos); }
      else if (a.query) res = await geocode(str(a.query, 120), pos);
      else throw new Error('category oder query angeben');
      return { places: res.slice(0, 5).map(place), count: res.length };
    },
    async start_navigation(a) {
      const { pos, err } = await needPos(); if (err) return { error: err };
      let dest = null;
      if (a.destination && HOME.test(a.destination.trim())) {
        const home = (await db.list('note')).find(n => norm(n.cat) === 'zuhause');
        if (!home) return { error: 'Es ist keine Heimatadresse gespeichert. Bitte zuerst sagen: „Merk dir meine Heimatadresse …“.' };
        dest = (await geocode(home.text, pos))[0]; if (!dest) return { error: 'Die gespeicherte Heimatadresse wurde nicht gefunden.' };
      } else if (a.category) { dest = (await nearby(a.category, pos))[0]; if (!dest) return { error: `In der Nähe wurde kein Ort der Kategorie ${CATS[a.category].label} gefunden.` }; }
      else if (a.destination) { dest = (await geocode(str(a.destination, 160), pos))[0]; if (!dest) return { error: 'Das Ziel wurde nicht gefunden.' }; }
      else throw new Error('destination oder category angeben');
      const info = await nav.start({ name: dest.name, lat: dest.lat, lon: dest.lon, address: dest.address }, pos);
      return { started: true, ...info, hinweis: 'Die Navigation läuft jetzt im Lens-HUD mit Sprachansagen.' };
    },
    async stop_navigation() { const was = nav.active; nav.stop(); return { stopped: was }; },
    async create_note(a) { const it = await db.add({ type: 'note', text: str(a.text, 600), cat: (typeof a.category === 'string' && a.category.trim().slice(0, 30)) || 'Notiz' }); ui.memoryChanged(); return { saved: true, id: it.id, text: it.text, category: it.cat }; },
    async create_todo(a) { const it = await db.add({ type: 'todo', text: str(a.text, 300), done: false, cat: 'To-do' }); ui.memoryChanged(); return { saved: true, id: it.id, text: it.text }; },
    async list_todos(a) { const all = await db.list('todo'), s = a.status || 'open', r = all.filter(t => s === 'all' || (s === 'done' ? t.done : !t.done)); return { todos: r.slice(0, 20).map(t => ({ text: t.text, done: !!t.done })), count: r.length }; },
    async complete_todo(a) { const q = norm(str(a.text, 200)), t = (await db.list('todo')).find(x => !x.done && norm(x.text).includes(q)); if (!t) return { error: 'Kein passendes offenes To-do gefunden.' }; await db.update(t.id, { done: true }); ui.memoryChanged(); return { completed: t.text }; },
    async search_memory(a) { const r = await db.search(typeof a.query === 'string' ? a.query : '', { limit: 8 }); return { results: r.map(x => ({ art: x.kind, text: x.text, kategorie: x.cat || null, zeit: dt(x.created) })), count: r.length }; },
    async set_translation(a) { if (typeof a.enabled !== 'boolean') throw new Error('enabled erwartet'); let l = null; if (a.target_language) { l = langByName(String(a.target_language)); if (!l) return { error: 'Diese Zielsprache kenne ich nicht.' }; } ui.setTranslation(a.enabled, l); return { enabled: a.enabled, target: (l || ui.targetLang()).name }; }
  };
  return {
    declarations: [{ function_declarations: declarations }], names: Object.keys(impl),
    async run(name, args) {
      if (!Object.prototype.hasOwnProperty.call(impl, name)) return { error: 'Unbekanntes Werkzeug' };
      try { return await withTimeout(impl[name](args && typeof args === 'object' ? args : {}), 30000, 'Zeitüberschreitung'); }
      catch (e) { return { error: String(e && e.message || e).slice(0, 200) }; }
    }
  };
}
