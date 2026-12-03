/* ============================================================
 *  VOID PROTOCOL — index.js
 *  HTTP + WebSocket сервер без единой зависимости.
 *  PORT=8080 → http://localhost:8080
 * ============================================================ */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ws = require('./ws.js');
const roomsModule = require('./rooms.js');

const PORT = Number(process.env.PORT) || 8080;
const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SRC_DIR = path.join(ROOT, 'src');
const SIGNAL_DIR = path.join(ROOT, 'deep-signal');
const ORBITAL_DIR = path.join(ROOT, 'orbital-drift');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
};

function safeJoin(base, target) {
  const p = path.normalize(path.join(base, target));
  if (!p.startsWith(base)) return null;
  return p;
}

function serveFile(res, filePath, req) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 — не найдено');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const etag = '"' + st.size.toString(16) + '-' + st.mtimeMs.toString(16) + '"';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return;
    }
    const head = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'ETag': etag,
    };
    res.writeHead(200, head);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (e) { pathname = '/'; }

  // API
  if (pathname === '/api/health' || pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, uptime: process.uptime(), ...roomsModule.stats() }));
    return;
  }
  if (pathname === '/api/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(roomsModule.stats()));
    return;
  }

  // Отдельный проект DEEP SIGNAL живёт рядом с основным клиентом.
  if (pathname === '/deep-signal' || pathname.startsWith('/deep-signal/')) {
    let sub = pathname.slice('/deep-signal'.length) || '/index.html';
    if (sub === '/') sub = '/index.html';
    const f = safeJoin(SIGNAL_DIR, sub);
    if (!f) { res.writeHead(403); res.end(); return; }
    serveFile(res, f, req);
    return;
  }

  // Второй самостоятельный проект — гравитационный слалом.
  if (pathname === '/orbital-drift' || pathname.startsWith('/orbital-drift/')) {
    let sub = pathname.slice('/orbital-drift'.length) || '/index.html';
    if (sub === '/') sub = '/index.html';
    const f = safeJoin(ORBITAL_DIR, sub);
    if (!f) { res.writeHead(403); res.end(); return; }
    serveFile(res, f, req);
    return;
  }

  // Статика: /assets → public/, /src → src/
  if (pathname.startsWith('/src/')) {
    const f = safeJoin(SRC_DIR, pathname.slice(5));
    if (!f) { res.writeHead(403); res.end(); return; }
    serveFile(res, f, req);
    return;
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const f = safeJoin(PUBLIC_DIR, pathname);
  if (!f) { res.writeHead(403); res.end(); return; }
  serveFile(res, f, req);
});

ws.attach(server, roomsModule.onConnection);

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║   VOID PROTOCOL  ·  ГЕЛИОС-7                 ║');
  console.log('  ║   http://localhost:' + String(PORT).padEnd(25) + '║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log('');
});

process.on('SIGINT', () => { server.close(); process.exit(0); });
process.on('SIGTERM', () => { server.close(); process.exit(0); });
