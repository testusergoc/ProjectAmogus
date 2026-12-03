'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8093;

function get(p) {
  return new Promise((resolve, reject) => {
    const req = http.get('http://127.0.0.1:' + PORT + p, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('таймаут')));
  });
}

test('HTTP-сервер: статика, API, защита путей', async (t) => {
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: 'ignore',
  });
  t.after(() => proc.kill());
  // ждём готовности
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { await get('/api/health'); ready = true; break; } catch (e) { /* ждём */ }
  }
  assert.ok(ready, 'сервер поднялся');

  const health = await get('/api/health');
  assert.strictEqual(health.status, 200);
  const json = JSON.parse(health.body);
  assert.strictEqual(json.ok, true);

  const index = await get('/');
  assert.strictEqual(index.status, 200);
  assert.ok(index.headers['content-type'].includes('text/html'));
  assert.ok(index.body.includes('VOID'), 'на главной есть название игры');

  const src = await get('/src/game/match.js');
  assert.strictEqual(src.status, 200);

  const js = await get('/js/main.js');
  assert.strictEqual(js.status, 200);
  assert.ok(js.headers['content-type'].includes('javascript'));

  const signal = await get('/deep-signal/');
  assert.strictEqual(signal.status, 200);
  assert.ok(signal.headers['content-type'].includes('text/html'));
  assert.ok(signal.body.includes('SIGNAL'), 'страница нового проекта отдаётся');

  const signalCore = await get('/deep-signal/core.js');
  assert.strictEqual(signalCore.status, 200);
  assert.ok(signalCore.headers['content-type'].includes('javascript'));

  const missing = await get('/nope.js');
  assert.strictEqual(missing.status, 404);

  const traversal = await get('/src/../../etc/passwd');
  assert.notStrictEqual(traversal.status, 200, 'path traversal заблокирован');
});
