// Prüft das Projekt vor dem Hochladen: Pflichtdateien, #id-Verweise, Syntax und versehentlich eingecheckte Schlüssel.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { execFileSync } from 'node:child_process'; import os from 'node:os';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); let bad = 0;
const fail = m => { console.log('✗ ' + m); bad++; }, ok = m => console.log('✓ ' + m);
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.name === 'node_modules' || e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

for (const f of ['package.json', 'vercel.json', '.env.example', '.gitignore', 'README.md', 'api/chat.js', 'api/health.js', 'api/_lib.js', 'public/index.html', 'public/manifest.webmanifest', 'public/sw.js', 'public/css/app.css', 'public/js/app.js', 'public/js/ai.js', 'public/icons/icon-192.png', 'public/icons/icon-512.png', 'public/icons/apple-touch-icon.png'])
  fs.existsSync(path.join(root, f)) ? 0 : fail('Datei fehlt: ' + f);

const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8'); let missing = 0;
for (const m of app.matchAll(/\$\('#([a-z0-9-]+)(?:[ '.\[][^']*)?'\)/gi)) if (!ids.has(m[1])) { fail('app.js verweist auf #' + m[1] + ', das in index.html fehlt'); missing++; }
for (const m of html.matchAll(/href="#(i-[a-z]+)"/g)) if (!ids.has(m[1])) { fail('Icon fehlt im Sprite: ' + m[1]); missing++; }
if (!missing) ok('Alle #id-Verweise und Icons vorhanden');

const files = walk(root).filter(f => /\.(js|mjs)$/.test(f)); let syn = 0;
for (const f of files) { const tmp = path.join(os.tmpdir(), 'chk-' + path.basename(f) + '.mjs'); fs.copyFileSync(f, tmp); try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } catch (e) { fail('Syntaxfehler in ' + path.relative(root, f)); syn++; } }
if (!syn) ok(files.length + ' JavaScript-Dateien: Syntax in Ordnung');

const secret = /AIza[0-9A-Za-z_\-]{30,}|sk-[A-Za-z0-9]{30,}|GEMINI_API_KEY\s*=\s*[^\s#]+/;
const hits = walk(root).filter(f => !/\.(png|ico)$/.test(f) && !f.endsWith('check.js') && !f.includes(path.sep + 'test' + path.sep) && secret.test(fs.readFileSync(f, 'utf8')));
hits.length ? hits.forEach(f => fail('Möglicher Schlüssel in ' + path.relative(root, f))) : ok('Keine Schlüssel im Code gefunden');
if (fs.existsSync(path.join(root, '.env'))) console.log('! Es gibt eine lokale .env (korrekt: sie steht in .gitignore und wird nicht hochgeladen).');
console.log(bad ? `\n${bad} Problem(e) gefunden.` : '\nAlles in Ordnung.'); process.exit(bad ? 1 : 0);
