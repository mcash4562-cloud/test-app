// Lokaler Entwicklungsserver ohne Zusatzpakete:  node scripts/dev.js   →  http://localhost:3000
// (Kamera/Mikrofon funktionieren auf localhost auch ohne HTTPS. Fürs iPhone bitte auf Vercel deployen.)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), pub = path.join(root, 'public');
try { for (const l of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch (_) { console.log('Hinweis: keine .env gefunden (cp .env.example .env).'); }
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const routes = { '/api/chat': './api/chat.js', '/api/health': './api/health.js' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (routes[u.pathname]) {
    let body = ''; for await (const c of req) body += c;
    try { req.body = body ? JSON.parse(body) : undefined; } catch (_) { req.body = body; }
    const mod = await import(pathToFileURL(path.join(root, routes[u.pathname])).href); return mod.default(req, res);
  }
  let f = path.normalize(path.join(pub, u.pathname === '/' ? 'index.html' : u.pathname));
  if (!f.startsWith(pub) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end('404'); }
  res.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream'); res.setHeader('cache-control', 'no-store'); fs.createReadStream(f).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log('IRIS Lens läuft auf http://localhost:' + (process.env.PORT || 3000)));
