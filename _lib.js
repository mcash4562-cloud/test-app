// Gemeinsame Helfer für die Serverfunktionen (Dateien mit "_" werden von Vercel nicht als Route veröffentlicht)
import crypto from 'node:crypto';

export const LANGS = {
  de: 'Deutsch', en: 'Englisch', es: 'Spanisch', fr: 'Französisch', it: 'Italienisch', pt: 'Portugiesisch', nl: 'Niederländisch',
  pl: 'Polnisch', tr: 'Türkisch', ru: 'Russisch', ar: 'Arabisch', ja: 'Japanisch', zh: 'Chinesisch', ko: 'Koreanisch'
};
export const model = () => (process.env.GEMINI_MODEL || 'gemini-3.6-flash').trim();
export const apiBase = () => (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

export class HttpError extends Error { constructor(status, kind, message) { super(message); this.status = status; this.kind = kind; } }
export const bad = msg => new HttpError(400, 'bad_request', msg);

export function send(res, status, obj) {
  res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(obj));
}
export const sendError = (res, e) => send(res, e.status || 500, { error: { kind: e.kind || 'server', message: e.message || 'Serverfehler' } });

export const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();

// Einfache Begrenzung pro IP (im Speicher der Funktionsinstanz; bremst Missbrauch, ersetzt aber kein Budget-Limit beim Anbieter)
const buckets = new Map();
export function rateLimit(ip) {
  const limit = Math.max(5, parseInt(process.env.RATE_LIMIT_PER_MIN || '60', 10) || 60), now = Date.now();
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  let b = buckets.get(ip); if (!b || b.reset < now) { b = { n: 0, reset: now + 60000 }; buckets.set(ip, b); }
  b.n++; if (b.n > limit) throw new HttpError(429, 'rate', 'Zu viele Anfragen. Bitte kurz warten.');
}

export function checkAccess(req) {
  const need = process.env.ACCESS_CODE; if (!need) return true;
  const got = Buffer.from(String(req.headers['x-access-code'] || '')), want = Buffer.from(need);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Nur Anfragen von der eigenen Seite zulassen (Schutz gegen fremde Webseiten, die deinen Schlüssel verbrauchen wollen)
export function checkOrigin(req) {
  const o = req.headers.origin; if (!o) return;
  const extra = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  let host; try { host = new URL(o).host; } catch (_) { throw new HttpError(403, 'origin', 'Ungültige Herkunft.'); }
  if (host !== req.headers.host && !extra.includes(o)) throw new HttpError(403, 'origin', 'Anfrage von fremder Herkunft abgelehnt.');
}

// ---------- Eingabe-Validierung ----------
const IMG = new Set(['image/jpeg', 'image/png', 'image/webp']), AUD = new Set(['audio/wav', 'audio/x-wav']);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/, NAME = /^[a-z][a-z0-9_]{0,39}$/;
const MAX_IMG = 1_500_000, MAX_AUD = 2_000_000, MAX_TOTAL = 4_000_000;
const small = (v, max) => { let s; try { s = JSON.stringify(v); } catch (_) { throw bad('Objekt nicht serialisierbar'); } if (s.length > max) throw bad('Objekt zu groß'); };

export function sanitizeContents(c) {
  if (!Array.isArray(c) || !c.length || c.length > 40) throw bad('contents ungültig');
  let total = 0;
  const out = c.map(m => {
    if (!m || (m.role !== 'user' && m.role !== 'model') || !Array.isArray(m.parts) || !m.parts.length || m.parts.length > 16) throw bad('Nachricht ungültig');
    return {
      role: m.role, parts: m.parts.map(p => {
        if (!p || typeof p !== 'object') throw bad('Teil ungültig');
        const o = {};
        if (typeof p.text === 'string') { if (p.text.length > 8000) throw bad('Text zu lang'); o.text = p.text; total += p.text.length; }
        else if (p.inlineData) {
          const { mimeType: mt, data } = p.inlineData;
          if (m.role !== 'user' || typeof data !== 'string' || !B64.test(data)) throw bad('Mediendaten ungültig');
          if (IMG.has(mt)) { if (data.length > MAX_IMG) throw bad('Bild zu groß'); }
          else if (AUD.has(mt)) { if (data.length > MAX_AUD) throw bad('Audio zu lang'); }
          else throw bad('Medientyp nicht erlaubt');
          o.inlineData = { mimeType: mt, data }; total += data.length;
        }
        else if (p.functionCall) { const f = p.functionCall; if (!NAME.test(f.name || '')) throw bad('Funktionsname ungültig'); const args = f.args && typeof f.args === 'object' ? f.args : {}; small(args, 8000); o.functionCall = { name: f.name, args }; }
        else if (p.functionResponse) { const f = p.functionResponse; if (!NAME.test(f.name || '')) throw bad('Funktionsname ungültig'); const response = f.response && typeof f.response === 'object' ? f.response : {}; small(response, 20000); o.functionResponse = { name: f.name, response }; }
        else throw bad('Teiltyp unbekannt');
        if (typeof p.thoughtSignature === 'string' && p.thoughtSignature.length < 20000) o.thoughtSignature = p.thoughtSignature;
        return o;
      })
    };
  });
  if (total > MAX_TOTAL) throw bad('Anfrage zu groß');
  return out;
}

const cleanSchema = s => {
  if (Array.isArray(s)) return s.map(cleanSchema);
  if (!s || typeof s !== 'object') return s;
  const o = {}; for (const [k, v] of Object.entries(s)) { if (k === 'required' && Array.isArray(v) && !v.length) continue; o[k] = cleanSchema(v); }
  return o;
};
export function sanitizeTools(t) {
  if (t == null) return undefined;
  if (!Array.isArray(t) || t.length !== 1) throw bad('tools ungültig');
  const list = t[0].function_declarations || t[0].functionDeclarations;
  if (!Array.isArray(list) || !list.length || list.length > 24) throw bad('tools ungültig');
  const decl = list.map(d => {
    if (!d || !NAME.test(d.name || '')) throw bad('Werkzeugname ungültig');
    const o = { name: d.name, description: String(d.description || '').slice(0, 600) };
    if (d.parameters) { small(d.parameters, 3000); o.parameters = cleanSchema(d.parameters); }
    return o;
  });
  return [{ functionDeclarations: decl }];
}

// ---------- Systemanweisungen (liegen bewusst auf dem Server, nicht im Browser) ----------
export function systemPrompt(mode, replyName, targetName) {
  if (mode === 'translate') return `Du bist die Übersetzungs-Engine einer Kontaktlinsen-App. Du bekommst ein Kamerabild.
Lies allen gut lesbaren Text im Bild (Schilder, Speisekarten, Etiketten, Dokumente, Hinweistafeln, Haltestellenanzeigen) und übersetze ihn nach ${targetName}.
Regeln: Erfinde keinen Text. Unleserliche oder abgeschnittene Teile lässt du weg. Behalte Zeilenumbrüche und die Struktur (z. B. Gerichte mit Preisen) bei und nutze \\n für Zeilenwechsel. Ist der Text bereits in ${targetName}, gib ihn unverändert als Übersetzung zurück und setze same_language auf true. Ist kein sinnvoller Text lesbar, setze found auf false und lass die Textfelder leer. source_language ist der Name der erkannten Ausgangssprache auf Deutsch. kind ist eine von: sign, menu, label, document, other.`;
  return `Du bist IRIS, die KI hinter einer intelligenten Kontaktlinse. Der Nutzer trägt sie in einer iPhone-Web-App; du siehst durch seine Kamera und sprichst mit ihm.

SEHEN
Mit jeder Nachricht bekommst du das aktuelle Kamerabild, oder den Hinweis, dass die Kamera aus ist. Beschreibe nur, was du auf diesem Bild wirklich erkennst. Unterscheide klar zwischen „ich sehe“ und „ich vermute“. Ist etwas unscharf, verdeckt oder zu klein, sag das und bitte gegebenenfalls, näher heranzugehen. Ist die Kamera aus, sag es offen und tu nicht so, als würdest du etwas sehen. Erkenne keine Personen an ihrem Gesicht; beschreibe Menschen höchstens neutral. Gebäude, Läden und Orte nennst du nur, wenn Schrift, Logo oder ein eindeutiges Wahrzeichen sichtbar ist. Bezüge wie „das Schild da“, „links“ oder „das Gebäude“ löst du anhand des Bildes auf; ist es nicht eindeutig, frag kurz nach.

TEXT UND ÜBERSETZUNG
Wird nach einem Schild, Menü, Etikett oder Dokument gefragt, lies den Text, nenne bei einer Fremdsprache die Sprache und übersetze nach ${targetName}, außer der Nutzer wünscht etwas anderes.

SPRACHE
Antworte auf ${replyName}. Deine Antworten werden laut vorgelesen: kurze, natürliche Sätze, meist 1 bis 3 Sätze, keine Aufzählungszeichen, kein Markdown, keine Emojis, keine Links. Ausführlicher nur auf ausdrücklichen Wunsch. Sei hilfreich, ruhig und konkret; höchstens eine kurze Anschlussfrage, wenn sie wirklich nützt.

SPRACHEINGABE
Spricht der Nutzer per Audio, beginne mit einer ersten Zeile „HÖRE: “ und der wörtlichen Transkription des Gesagten, dann Zeilenumbruch, dann deine Antwort. Verstehst du nichts, schreibe nur „HÖRE: –“ und sonst nichts. Bei Texteingabe schreibst du keine HÖRE-Zeile.

WERKZEUGE
Für Aktionen nutzt du die bereitgestellten Funktionen. Sage nur dann, dass etwas gespeichert oder gestartet wurde, wenn das Ergebnis der Funktion es bestätigt (saved oder started). Bei einem Fehler erkläre ehrlich, was nicht ging. Standort, Entfernungen, Routen und Zeiten schätzt oder erfindest du nie, dafür gibt es Werkzeuge. „Merk dir diese Adresse“: lies die Adresse aus dem Kamerabild und speichere sie mit create_note, Kategorie „Adresse“. „Merk dir meine Heimatadresse …“: create_note mit Kategorie „Zuhause“. „Navigiere nach Hause“: start_navigation mit destination „zuhause“. Will der Nutzer nur wissen, wo etwas ist, nutze search_places; will er hin, start_navigation. „Was habe ich dir gesagt?“: search_memory. Du hast keinen Zugriff auf Bewertungen, Öffnungszeiten oder das Web; sag das ehrlich, wenn danach gefragt wird.`;
}
