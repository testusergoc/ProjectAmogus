'use strict';
/* ============================================================
 *  WebSocket-клиент: переподключение, отмена таймеров, профиль.
 *  Сокет подменяется фейком, поэтому тест не ходит в сеть.
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function loadNet() {
  const sockets = [];
  const sandbox = {
    location: { protocol: 'http:', host: 'localhost:8080' },
    console,
    setTimeout, clearTimeout,
  };
  sandbox.globalThis = sandbox;
  sandbox.WebSocket = function FakeSocket() {
    const s = {
      readyState: 0,
      sent: [],
      onopen: null, onclose: null, onmessage: null, onerror: null,
      send(m) { this.sent.push(JSON.parse(m)); },
      close() { this.readyState = 3; if (this.onclose) this.onclose(); },
      open() { this.readyState = 1; if (this.onopen) this.onopen(); },
      fail() { this.readyState = 3; if (this.onclose) this.onclose(); },
    };
    sockets.push(s);
    return s;
  };
  sandbox.WebSocket.OPEN = 1;
  const src = fs.readFileSync(path.join(ROOT, 'public/js/net.js'), 'utf8');
  new Function('window', 'location', 'WebSocket', 'console', 'setTimeout', 'clearTimeout', src)(
    sandbox, sandbox.location, sandbox.WebSocket, console, setTimeout, clearTimeout);
  return { net: sandbox.VP.net, sockets };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('net: close() отменяет запланированное переподключение', async () => {
  // Раньше таймер переподключения не отменялся: после ухода в меню он
  // продолжал создавать сокеты, и каждый цикл держал свой.
  const { net, sockets } = loadNet();
  net.connect();
  assert.strictEqual(sockets.length, 1);
  sockets[0].fail();

  net.close();
  await wait(900);
  assert.strictEqual(sockets.length, 1, 'после close() новых сокетов нет: ' + sockets.length);
});

test('net: повторный connect() не плодит циклы переподключения', async () => {
  const { net, sockets } = loadNet();
  net.connect();
  sockets[0].fail();
  // Игрок сам нажимает «Онлайн» до срабатывания таймера.
  net.connect();
  await wait(900);
  assert.strictEqual(sockets.length, 2, 'ровно один новый сокет: ' + sockets.length);
});

test('net: переподключение восстанавливает профиль и не шлёт старые действия', async () => {
  const { net, sockets } = loadNet();
  net.setProfile('Борис', 'red');
  net.connect();
  sockets[0].open();
  sockets[0].sent.length = 0;

  sockets[0].fail();
  await wait(700);
  assert.ok(sockets.length >= 2, 'переподключение случилось');
  const s = sockets[sockets.length - 1];
  s.open();
  const types = s.sent.map((m) => m.type);
  assert.deepStrictEqual(types, ['hello'], 'только hello с профилем: ' + JSON.stringify(types));
  assert.strictEqual(s.sent[0].name, 'Борис');
});
