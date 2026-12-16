// Navigation mit echten Daten: Standort (Geolocation), Ortssuche (Nominatim), Orte in der Nähe (Overpass),
// Fußwege (OSRM-Fußgängerprofil von routing.openstreetmap.de), Abbiege-Ansagen, Neuberechnung, Kompass.
import { Emitter, clamp, fmtDist, withTimeout } from './util.js';

const NOMI = 'https://nominatim.openstreetmap.org', OVER = 'https://overpass-api.de/api/interpreter', OSRM = 'https://routing.openstreetmap.de/routed-foot';
export const CATS = {
  supermarket: { label: 'Supermarkt', tags: ['shop=supermarket'] }, pharmacy: { label: 'Apotheke', tags: ['amenity=pharmacy'] },
  restaurant: { label: 'Restaurant', tags: ['amenity=restaurant', 'amenity=fast_food'] }, cafe: { label: 'Café', tags: ['amenity=cafe'] },
  bakery: { label: 'Bäckerei', tags: ['shop=bakery'] }, train_station: { label: 'Bahnhof', tags: ['railway=station', 'railway=halt', 'railway=tram_stop'] },
  bus_stop: { label: 'Haltestelle', tags: ['highway=bus_stop', 'railway=tram_stop'] }, atm: { label: 'Geldautomat', tags: ['amenity=atm', 'amenity=bank'] },
  hospital: { label: 'Krankenhaus', tags: ['amenity=hospital'] }, toilet: { label: 'Toilette', tags: ['amenity=toilets'] }, fuel: { label: 'Tankstelle', tags: ['amenity=fuel'] }
};
const R = 6371000, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
export const dist = (a, b) => { const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon), h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
export const bearing = (a, b) => { const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat)), x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon)); return (deg(Math.atan2(y, x)) + 360) % 360; };
const wrap180 = a => ((a % 360) + 540) % 360 - 180;

export class NavError extends Error { constructor(kind, msg) { super(msg); this.kind = kind; } }
async function jget(url, opt = {}, ms = 15000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { ...opt, signal: ac.signal }); if (!r.ok) throw new NavError('http', `Kartendienst antwortet mit Fehler ${r.status}.`); return await r.json(); }
  catch (e) { if (e instanceof NavError) throw e; throw new NavError('net', navigator.onLine === false ? 'Kein Netz.' : 'Der Kartendienst ist gerade nicht erreichbar.'); }
  finally { clearTimeout(t); }
}

// ---------- Standort ----------
export const Geo = Object.assign(new Emitter(), {
  last: null, watchId: null, heading: null, compassOn: false, compass: null,
  permissionMessage(e) { return e && e.code === 1 ? 'Standortzugriff verweigert. In Safari: „aA“ → Website-Einstellungen → Standort → Erlauben. Ohne Standort kann ich nicht navigieren.' : e && e.code === 3 ? 'Die Standortbestimmung hat zu lange gedauert. Geh kurz ins Freie und versuch es erneut.' : 'Dein Standort ist gerade nicht verfügbar.'; },
  get() {
    return new Promise((ok, no) => {
      if (!navigator.geolocation) return no(new NavError('geo', 'Dieses Gerät unterstützt keine Standortbestimmung.'));
      navigator.geolocation.getCurrentPosition(p => { this.last = this._p(p); ok(this.last); }, e => no(new NavError(e.code === 1 ? 'denied' : 'geo', this.permissionMessage(e))), { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 });
    });
  },
  _p(p) { return { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading, ts: p.timestamp }; },
  watch() {
    if (this.watchId != null || !navigator.geolocation) return;
    this.watchId = navigator.geolocation.watchPosition(p => { this.last = this._p(p); if (p.coords.speed > .7 && p.coords.heading != null && !isNaN(p.coords.heading)) this.gpsHeading = p.coords.heading; this.emit('pos', this.last); }, e => this.emit('error', new NavError(e.code === 1 ? 'denied' : 'geo', this.permissionMessage(e))), { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  },
  unwatch() { if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId); this.watchId = null; },
  // Kompass (iOS verlangt eine Berührung für die Erlaubnis)
  async enableCompass() {
    if (this.compassOn) return true;
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) { const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted') return false; }
      const h = e => { const v = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.alpha != null && e.absolute ? (360 - e.alpha) % 360 : null); if (v != null) { this.compass = v; this.compassTs = Date.now(); } };
      addEventListener('deviceorientationabsolute', h, true); addEventListener('deviceorientation', h, true); this.compassOn = true; return true;
    } catch (_) { return false; }
  },
  currentHeading() { if (this.compass != null && Date.now() - (this.compassTs || 0) < 3000) return this.compass; return this.gpsHeading != null ? this.gpsHeading : null; }
});

// ---------- Suche ----------
const viewbox = (p, d = .2) => `${p.lon - d},${p.lat + d},${p.lon + d},${p.lat - d}`;
export async function geocode(q, near) {
  const url = `${NOMI}/search?format=jsonv2&limit=5&addressdetails=1&accept-language=de&q=${encodeURIComponent(q)}${near ? `&viewbox=${viewbox(near)}` : ''}`;
  const j = await jget(url);
  return j.map(x => ({ name: (x.name || x.display_name.split(',')[0]).trim(), address: x.display_name, lat: +x.lat, lon: +x.lon, distance: near ? dist(near, { lat: +x.lat, lon: +x.lon }) : null }))
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
}
export async function reverse(p) { try { const j = await jget(`${NOMI}/reverse?format=jsonv2&zoom=18&accept-language=de&lat=${p.lat}&lon=${p.lon}`); return j && j.display_name || null; } catch (_) { return null; } }
export async function nearby(cat, p, radius = 1500) {
  const c = CATS[cat]; if (!c) throw new NavError('arg', 'Unbekannte Ortskategorie.');
  const q = `[out:json][timeout:12];(${c.tags.map(t => { const [k, v] = t.split('='); return `nwr(around:${radius},${p.lat},${p.lon})["${k}"="${v}"];`; }).join('')});out center 40;`;
  try {
    const j = await withTimeout(jget(OVER, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) }, 14000), 15000);
    const res = (j.elements || []).map(e => { const lat = e.lat ?? (e.center && e.center.lat), lon = e.lon ?? (e.center && e.center.lon); if (lat == null) return null; const t = e.tags || {}; const addr = [t['addr:street'] && (t['addr:street'] + ' ' + (t['addr:housenumber'] || '')).trim(), t['addr:city']].filter(Boolean).join(', ');
      return { name: t.name || t.brand || c.label, address: addr || null, lat, lon, distance: dist(p, { lat, lon }), category: c.label }; }).filter(Boolean).sort((a, b) => a.distance - b.distance);
    if (res.length) return res.slice(0, 6);
  } catch (_) { /* fällt unten auf Nominatim zurück */ }
  const g = await geocode(c.label, p); return g.map(x => ({ ...x, category: c.label })).slice(0, 6);
}

// ---------- Route ----------
const MOD = { left: ['links', -90], right: ['rechts', 90], 'slight left': ['leicht links', -45], 'slight right': ['leicht rechts', 45], 'sharp left': ['scharf links', -135], 'sharp right': ['scharf rechts', 135], straight: ['geradeaus', 0], uturn: ['zurück', 180] };
export function describe(step, isFirst) {
  const t = step.maneuver.type, m = step.maneuver.modifier, n = step.name ? ` auf ${step.name}` : '', mm = MOD[m] || ['geradeaus', 0];
  let text, angle = mm[1];
  if (t === 'depart') { text = `Los geht’s${step.name ? ' Richtung ' + step.name : ''}`; angle = 0; }
  else if (t === 'arrive') { text = m === 'left' ? 'Ziel erreicht, es liegt links' : m === 'right' ? 'Ziel erreicht, es liegt rechts' : 'Du hast dein Ziel erreicht'; angle = 0; }
  else if (t === 'roundabout' || t === 'rotary' || t === 'roundabout turn') { text = `Im Kreisverkehr die ${step.maneuver.exit || ''}. Ausfahrt nehmen${n}`.replace(' die . ', ' die '); angle = mm[1] || 90; }
  else if (m === 'uturn') text = 'Bitte wenden';
  else if (t === 'turn' || t === 'end of road' || t === 'fork' || t === 'off ramp' || t === 'on ramp' || t === 'merge') text = (m === 'straight' || !m ? 'Geradeaus weiter' : (m.includes('slight') ? `Leicht ${m.includes('left') ? 'links' : 'rechts'} halten` : `${m.includes('sharp') ? 'Scharf ' : ''}${m.includes('left') ? 'Links' : 'Rechts'} abbiegen`)) + n;
  else if (t === 'new name' || t === 'continue') text = `Weiter geradeaus${n}`;
  else text = `Weiter${n}`;
  return { text, angle, street: step.name || '' };
}
export async function route(from, to) {
  const url = `${OSRM}/route/v1/foot/${from.lon},${from.lat};${to.lon},${to.lat}?steps=true&geometries=geojson&overview=full&annotations=false`;
  const j = await jget(url, {}, 20000);
  if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new NavError('noroute', j.code === 'NoRoute' ? 'Dorthin finde ich keinen Fußweg.' : 'Die Route konnte nicht berechnet werden.');
  const r = j.routes[0], pts = r.geometry.coordinates.map(c => ({ lon: c[0], lat: c[1] })), cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const steps = []; let acc = 0; r.legs.forEach(l => l.steps.forEach((s, i) => { acc += s.distance; steps.push({ ...describe(s, i === 0), dist: s.distance, end: acc, loc: { lon: s.maneuver.location[0], lat: s.maneuver.location[1] }, type: s.maneuver.type }); }));
  return { distance: r.distance, duration: r.duration, pts, cum, total: cum[cum.length - 1] || r.distance, steps };
}
// Punkt auf Linie projizieren: liefert zurückgelegte Strecke + Abstand zur Route
function snap(rt, p) {
  const k = Math.cos(rad(p.lat)), X = q => (q.lon - p.lon) * 111320 * k, Y = q => (q.lat - p.lat) * 110540; let best = { d: 1e9, along: 0, i: 0 };
  for (let i = 0; i < rt.pts.length - 1; i++) {
    const ax = X(rt.pts[i]), ay = Y(rt.pts[i]), bx = X(rt.pts[i + 1]), by = Y(rt.pts[i + 1]), dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? clamp(-(ax * dx + ay * dy) / l2, 0, 1) : 0; const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, along: rt.cum[i] + t * (rt.cum[i + 1] - rt.cum[i]), i, t };
  }
  return best;
}
function pointAt(rt, along) { const a = clamp(along, 0, rt.total); let i = 1; while (i < rt.cum.length - 1 && rt.cum[i] < a) i++; const s = rt.cum[i] - rt.cum[i - 1] || 1, t = (a - rt.cum[i - 1]) / s, A = rt.pts[i - 1], B = rt.pts[i]; return { lat: A.lat + (B.lat - A.lat) * t, lon: A.lon + (B.lon - A.lon) * t }; }

export class Navigator extends Emitter {
  constructor() { super(); this.active = false; this.rt = null; this.dest = null; this.state = null; this.off = 0; this.lastReroute = 0; this.said = {}; this.rerouting = false; }
  async start(dest, pos) {
    const from = pos || await Geo.get(); const rt = await route(from, dest);
    this.stop(true); this.rt = rt; this.dest = dest; this.active = true; this.said = {}; this.off = 0; this.t0 = Date.now(); Geo.watch();
    this._h = p => this.onPos(p); Geo.on('pos', this._h);
    this.onPos(from, true);
    const mins = Math.round(rt.duration / 60);
    this.emit('say', `Route berechnet: ${fmtDist(rt.distance)}, etwa ${mins} Minuten zu Fuß. ${rt.steps[0] ? rt.steps[0].text : ''}.`);
    return { destination: dest.name, distance_m: Math.round(rt.distance), duration_min: Math.max(1, mins), first_instruction: rt.steps[0] ? rt.steps[0].text : '' };
  }
  stop(silent) { if (this._h) Geo.off('pos', this._h); this._h = null; const was = this.active; this.active = false; this.rt = null; this.state = null; if (was && !silent) this.emit('stop'); }
  onPos(p, first) {
    if (!this.active) return; const rt = this.rt, s = snap(rt, p), remaining = Math.max(0, rt.total - s.along);
    let i = rt.steps.findIndex(st => s.along < st.end - 0.5); if (i < 0) i = rt.steps.length - 1;
    const cur = rt.steps[i], next = rt.steps[i + 1] || null, toMan = Math.max(0, cur.end - s.along);
    // Ansagen (einmal pro Schritt und Schwelle)
    const say = (key, txt) => { if (!this.said[key]) { this.said[key] = 1; this.emit('say', txt); } };
    if (next) { if (toMan < 60) say('n' + i, `Gleich: ${next.text}`); else if (toMan < 200 && cur.dist > 260) say('f' + i, `In ${fmtDist(toMan)}: ${next.text}`); }
    // Ziel
    const dd = dist(p, this.dest);
    if ((remaining < 18 || dd < 18) && !first) { this.stop(true); this.emit('arrive', this.dest); return; }
    // Abseits der Route?
    if (s.d > Math.max(35, p.acc * 1.2) && !first) { this.off++; } else this.off = 0;
    if (this.off >= 2 && !this.rerouting && Date.now() - this.lastReroute > 10000) { this._reroute(p); }
    // Pfeil: Richtung zum Punkt 25 m voraus relativ zur Blickrichtung
    const ahead = pointAt(rt, s.along + 25), tb = bearing(p, ahead), hd = Geo.currentHeading();
    const arrow = hd != null ? wrap180(tb - hd) : null;
    this.state = { dest: this.dest, remaining, eta: remaining / 1.3, step: next || cur, toManeuver: next ? toMan : remaining, street: (next || cur).street, icon: (next || cur).angle, arrow, offRoute: this.off >= 2, hasHeading: hd != null, pos: p };
    this.emit('update', this.state);
  }
  async _reroute(p) {
    this.rerouting = true; this.lastReroute = Date.now(); this.emit('rerouting');
    try { const rt = await route(p, this.dest); this.rt = rt; this.said = {}; this.off = 0; this.emit('say', 'Ich habe die Route neu berechnet.'); this.onPos(p, true); }
    catch (e) { this.emit('error', e); } finally { this.rerouting = false; }
  }
}
