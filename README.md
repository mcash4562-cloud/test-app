# IRIS Lens

Eine simulierte **KI-Kontaktlinse** für den iPhone-Browser. Die App zeigt die Rückkamera, schickt der KI bei jeder Frage das aktuelle Kamerabild, versteht Sprache, liest und übersetzt Text, navigiert zu Fuß mit echten Routen und merkt sich Notizen und To-dos.

- **KI:** Google Gemini (multimodal: Bild + Sprache + Werkzeugaufrufe), angesprochen über einen eigenen Server
- **Sicherheit:** Der API-Schlüssel liegt nur auf dem Server (Vercel-Umgebungsvariable), nie im Browser
- **Kosten für den Betrieb:** Vercel Hobby (kostenlos) + Gemini-API (nutzungsabhängig, Details unten)

---

## In 10 Minuten online (ohne Kommandozeile)

### 1. Auf GitHub hochladen
1. Auf github.com einloggen → **New repository** → Name z. B. `iris-lens` → **Create repository**.
2. Auf der leeren Repo-Seite **„uploading an existing file“** anklicken.
3. Den **Inhalt dieses Ordners** per Drag-and-Drop hineinziehen (nicht den Ordner selbst: `api`, `public`, `package.json` usw. müssen direkt im Repo liegen). Der versteckte Ordner `.gitignore` bzw. die Datei `.env.example` sollten mit hochgeladen werden; falls dein Browser versteckte Dateien nicht anzeigt, ist das nicht schlimm, `.env.example` ist nur eine Vorlage.
4. **Commit changes**.

> Wichtig: Lade niemals eine Datei mit echtem Schlüssel hoch. Der Schlüssel wird in Schritt 3 direkt bei Vercel eingetragen.

### 2. Mit Vercel verbinden
1. Auf vercel.com mit GitHub anmelden → **Add New → Project** → dein Repo `iris-lens` → **Import**.
2. Bei „Framework Preset“ bleibt **Other**. Build- und Output-Einstellungen nicht ändern (`vercel.json` regelt alles).
3. **Noch nicht** auf Deploy klicken, zuerst Schritt 3.

### 3. Gemini-Schlüssel eintragen
1. Auf https://aistudio.google.com/apikey einen **API-Schlüssel** erstellen.
2. In Vercel unter **Environment Variables** eintragen:

| Name | Wert | Pflicht |
|---|---|---|
| `GEMINI_API_KEY` | dein Schlüssel | **ja** |
| `ACCESS_CODE` | ein eigener Code, z. B. 8 Zeichen | empfohlen |
| `GEMINI_MODEL` | Standard ist `gemini-3.6-flash` | nein |

3. **Deploy** klicken. Nach ca. einer Minute bekommst du eine Adresse wie `https://iris-lens-xyz.vercel.app`.

> **Warum `ACCESS_CODE`?** Jeder, der die Adresse kennt, könnte sonst dein Gemini-Kontingent verbrauchen. Mit Code funktioniert die KI nur nach Eingabe in den App-Einstellungen. Setze zusätzlich in Google AI Studio bzw. der Google-Cloud-Konsole ein Budget- oder Kontingentlimit.

### 4. Auf dem iPhone öffnen
1. Die `https://…vercel.app`-Adresse in **Safari** öffnen (HTTPS ist Pflicht für Kamera und Mikrofon, Vercel liefert es automatisch).
2. **Lens aktivieren** tippen und die Abfragen erlauben (Bewegungssensoren für den Kompass, Kamera, Mikrofon).
3. Optional: Teilen-Symbol → **Zum Home-Bildschirm** für den Vollbildmodus.
4. Falls du `ACCESS_CODE` gesetzt hast: Zahnrad → Zugangscode eintragen → Speichern.

Später geänderte Umgebungsvariablen greifen erst nach einem **Redeploy** (Vercel → Deployments → ⋯ → Redeploy).

---

## Bedienung

| Was | Wie |
|---|---|
| Etwas fragen | Orb antippen, sprechen. Nach dem letzten Wort stoppt die Aufnahme automatisch. Nochmal tippen beendet sie sofort. |
| IRIS unterbrechen | Während sie denkt oder spricht den Orb antippen. |
| Ohne Tippen sprechen | Einstellungen → **Dauergespräch**, dann Orb einmal tippen. Das Mikrofon pausiert, solange IRIS spricht. |
| Tippen statt sprechen | Tastatur-Symbol |
| Schnellfragen | „Was sehe ich?“, „Text lesen“, „Merk dir das“ |
| Live-Übersetzung | Symbol links unten. Die Kamera wird nur bei Szenenwechsel ausgewertet, Zielsprache unter Einstellungen. |
| Navigation | Pfeil-Symbol (Suche, Kategorien, „Nach Hause“) oder per Sprache: „Navigiere mich zur nächsten Apotheke“ |
| Notizen und To-dos | Dokument-Symbol: ansehen, suchen, bearbeiten, löschen, exportieren. Oder per Sprache: „Merk dir diese Adresse“ |
| Heimatadresse | „Merk dir meine Heimatadresse: Musterstraße 1, Berlin“, danach „Navigiere nach Hause“ |

Die **LIVE**-Anzeige oben links leuchtet nur, wenn tatsächlich Kamerabilder an die KI gehen (während einer Frage und kurz danach, oder bei aktiver Übersetzung). Sonst steht dort „KAMERA AN“ bzw. „KAMERA AUS“.

---

## Lokal testen (optional)

Benötigt Node.js 20 oder neuer.

```bash
cp .env.example .env        # dann GEMINI_API_KEY eintragen
npm run dev                 # http://localhost:3000
npm test                    # automatische Tests (kein Schlüssel nötig)
npm run check               # Projekt-Check (Dateien, IDs, Syntax, keine Schlüssel im Code)
```

Auf `localhost` funktionieren Kamera und Mikrofon auch ohne HTTPS. Fürs iPhone brauchst du die Vercel-Adresse (oder einen HTTPS-Tunnel).

---

## Funktionsstatus (ehrlich)

**Wichtig vorab:** Ich konnte beim Bauen weder einen echten Gemini-Schlüssel noch einen Browser oder ein iPhone benutzen. Getestet ist automatisch alles, was ohne diese drei Dinge prüfbar ist (siehe „Was getestet wurde“). Kamera, Mikrofon, Sprachausgabe, Standort und die echte KI-Antwort **musst du einmal selbst auf dem iPhone durchgehen** (Checkliste unten).

### Umgesetzt, Logik getestet, Praxistest auf dem iPhone steht aus
- Echter Kamera-Stream (Rückkamera bevorzugt, Wechsel, An/Aus, Fehlermeldungen bei verweigerter Berechtigung)
- Aktuelles Kamerabild geht bei **jeder** Frage mit an die KI (verkleinert auf max. 768 px, JPEG)
- Sprachfragen: Aufnahme im Browser → WAV → Gemini versteht Audio direkt, Transkript erscheint im Verlauf
- Antwort wird gestreamt und satzweise vorgelesen (iOS-Sprachausgabe), Unterbrechen per Tippen
- Werkzeugaufrufe: Notiz, To-do, To-dos lesen/abhaken, Gedächtnis durchsuchen, Uhrzeit, Standort, Ortssuche, Navigation starten/stoppen, Übersetzung an/aus. Alles wird validiert, die KI führt nie Code aus.
- Live-Übersetzung über das Kamerabild mit automatischer Spracherkennung, Zielsprache wählbar und gespeichert, optional vorgelesen
- Navigation mit echten Daten: Standort (GPS), Ortssuche (Nominatim), Orte in der Nähe (Overpass), Fußwege (OSRM), Abbiegehinweise, Neuberechnung bei Abweichung, Richtungspfeil per Kompass
- Persönliches Gedächtnis auf dem Gerät (IndexedDB): Notizen mit Kategorien und Zeitstempel, To-dos, Gesprächsverlauf, Suche, Bearbeiten, Löschen, JSON-Export
- Verbindungsstatus, Wiederverbinden bei Rückkehr in die App, Kamera-Neustart nach Hintergrundbetrieb, Bildschirm bleibt an (iOS 16.4+)
- Sicherheit: Schlüssel nur serverseitig, Eingabe-Validierung, Rate-Limit, optionaler Zugangscode, Herkunftsprüfung, Content-Security-Policy

### Teilweise
- **„Echtzeit“-Sehen:** Die KI bekommt das **aktuelle Bild zum Zeitpunkt jeder Frage** und bei der Übersetzung Bilder bei Szenenwechsel. Sie sieht **keinen durchgehenden Videostrom**. Das ist Absicht (zuverlässig auf iOS, günstig), kein Gemini-Live-WebSocket.
- **Sprachausgabe:** Qualität hängt von den auf dem iPhone installierten Stimmen ab (Einstellungen → Bedienungshilfen → Gesprochene Inhalte → Stimmen → „Erweitert“ laden). Navigationsansagen sind auf Deutsch.
- **Sprachunterbrechung:** per Tippen. Echtes Reinsprechen während IRIS spricht gibt es nicht (das Mikrofon pausiert dann, um Rückkopplung zu vermeiden).
- **Gedächtnis:** liegt **auf dem Gerät**, nicht in einer Server-Datenbank. Es ist privat und braucht kein Konto, wird aber nicht zwischen Geräten synchronisiert, und Safari kann Website-Daten nach längerer Nichtbenutzung löschen. Nutze den Export für Sicherungen.
- **Gebäude erkennen:** nur mit sichtbarer Schrift, Logo oder eindeutigem Wahrzeichen. Das ist bewusst so und im Systemprompt festgelegt.

### Nicht umgesetzt
- Bewertungen, Öffnungszeiten und Web-Recherche („Check die Reviews“): Die KI hat dafür kein Werkzeug und sagt das ehrlich.
- Google Maps (stattdessen OpenStreetMap-Dienste, kostenlos und ohne Schlüssel)
- Benutzerkonten und serverseitige Datenbank
- Dauerbetrieb im Hintergrund oder bei gesperrtem Bildschirm: Safari beendet Kamera und Mikrofon dann. Die App funktioniert nur im Vordergrund.
- Echte Kontaktlinsen-Hardware

---

## Benötigte Schlüssel und Berechtigungen

**Schlüssel:** nur `GEMINI_API_KEY`. Karten- und Routendienste (OpenStreetMap, Nominatim, Overpass, OSRM) brauchen keinen. Bitte deren Nutzungsregeln beachten; für den Dauerbetrieb im großen Stil gehören eigene Server her.

**Berechtigungen auf dem iPhone:** Kamera, Mikrofon, Standort (erst bei Navigation oder Ortssuche), Bewegung & Ausrichtung (Kompass). Alles bleibt optional: Ohne Kamera ist IRIS ein Sprachassistent, ohne Standort gibt es keine Navigation (die App erklärt das), ohne Kompass zeigt der Pfeil die Abbiegerichtung.

**Zusätzliche Hardware:** keine. Ein iPhone mit iOS 15 oder neuer reicht (Bildschirm-Wachhalten ab iOS 16.4).

---

## Kosten und Limits

Die KI-Nutzung wird von Google nach Tokens abgerechnet; Bilder und Audio zählen mit. Die App spart, wo sie kann: kleine Bilder, nur bei Fragen oder Szenenwechsel, kurze Antworten (max. 900 Tokens), Verlauf auf 10 Runden begrenzt. Aktuelle Preise und Gratis-Kontingente findest du bei Google AI Studio. **Setze dir dort ein Budgetlimit.**

---

## Aufbau

```
api/chat.js         Server: nimmt Anfragen an, prüft sie, ruft Gemini mit dem geheimen Schlüssel auf, streamt die Antwort
api/health.js       Server: meldet dem Browser, ob alles konfiguriert ist (ohne Geheimnisse)
api/_lib.js         Validierung, Rate-Limit, Zugangscode, Systemprompt
public/index.html   Oberfläche    public/css/app.css  Design
public/js/app.js    Steuerung der Oberfläche
public/js/ai.js     KI-Client: Streaming, Werkzeugschleife, Übersetzung
public/js/camera.js, audio.js, pcm-worklet.js   Kamera, Mikrofon, Sprachausgabe
public/js/nav.js    Standort, Suche, Routen, Ansagen
public/js/tools.js  Werkzeuge, die die KI aufrufen darf
public/js/db.js     Gedächtnis (IndexedDB)       public/js/util.js  Helfer
test/               automatische Tests           scripts/            Dev-Server, Projekt-Check
```

**Anderen KI-Anbieter nutzen:** Die gesamte Anbieter-Logik steckt in `api/chat.js` und `api/_lib.js` (Prompts, Anfrage-Format). Der Browser spricht nur mit `/api/chat`. Für einen anderen Anbieter ersetzt du dort den Aufruf und das Antwortformat; `public/js/ai.js` erwartet derzeit das Gemini-Streamformat.

---

## Was getestet wurde

Automatisch (`npm test`, 11 Tests, alle bestanden):
- Streaming-Parser inkl. mitten im Ereignis zerteilter Datenpakete
- Sprachrunde: Transkriptzeile wird abgetrennt, Verlauf bleibt Text, Bild und Audio gehen mit
- Werkzeugschleife: Aufruf → echtes Ergebnis → Folgeantwort, Signaturen bleiben erhalten
- Abbruch bei Unterbrechung ohne Fehlermeldung
- Werkzeuge speichern wirklich, lehnen leere und unbekannte Aufrufe ab
- Server: Streaming-Durchleitung gegen Gemini-Mock, Schlüssel erscheint nie in der Antwort, Validierung (8 Fehlerfälle), Methode, Herkunft, Zugangscode, Rate-Limit, verständliche Fehler bei fehlendem oder abgelehntem Schlüssel
- `npm run check`: Dateien, alle `#id`-Verweise, Syntax, keine Schlüssel im Code
- Lokaler Server liefert alle Dateien mit korrektem Typ aus

**Nicht getestet (braucht echten Schlüssel bzw. iPhone):** echte Gemini-Antworten und deren Qualität, Kamera, Mikrofon, Sprachausgabe, GPS, Kompass, Darstellung auf dem iPhone, Vercel-Deployment.

### Testprozedur auf dem iPhone (ca. 10 Minuten)
1. Startbildschirm zeigt keine gelbe Warnung (sonst: Schlüssel fehlt, siehe Zahnrad → Diagnose).
2. Lens aktivieren → Kamerabild erscheint, Badge zeigt „KAMERA AN“.
3. Auf ein Objekt richten, Orb tippen: „Was siehst du?“ → Antwort passt zum Bild, Badge zeigt kurz „LIVE · KI SIEHT“.
4. Auf ein Schild in Fremdsprache richten: „Was steht da?“ sowie Übersetzungs-Symbol → Karte erscheint.
5. „Merk dir: Test 123“ → Chip „Notiz gespeichert“, im Gedächtnis sichtbar. App neu laden → Notiz ist noch da.
6. „Wo ist die nächste Apotheke?“ und „Navigiere dorthin“ → Standort erlauben, Pfeil und Ansagen erscheinen.
7. Zahnrad → Diagnose zeigt Kamera, Mikrofon, Sprachausgabe, Speicher.

## Fehlerbehebung

| Problem | Lösung |
|---|---|
| „Auf dem Server fehlt GEMINI_API_KEY“ | Variable in Vercel eintragen, dann **Redeploy** |
| „Schlüssel abgelehnt“ | Schlüssel neu erstellen, Leerzeichen prüfen |
| „Modell nicht gefunden“ | `GEMINI_MODEL` auf ein aktuelles Modell setzen (Liste: ai.google.dev/gemini-api/docs/models) |
| Kamera/Mikrofon fragt nicht | Adresse muss mit `https://` beginnen. Safari: „aA“ → Website-Einstellungen |
| Keine Stimme | Lautlos-Schalter und Lautstärke prüfen; Einstellungen → Sprachausgabe an; Diagnose prüfen |
| Seite zeigt Altes nach Update | Safari-Tab schließen und neu öffnen (Service Worker lädt Updates zuerst aus dem Netz) |
| Notizen weg | Privater Modus speichert nicht dauerhaft (Diagnose zeigt „nur Arbeitsspeicher“) |

## Lizenz und Hinweise
Eigenes Projekt, keine Garantie. Die KI kann sich irren; verlasse dich bei Navigation, Medikamenten oder Sicherheit nicht allein darauf.
