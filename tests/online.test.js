'use strict';
/* ============================================================
 *  Интеграционный тест онлайн-режима.
 *
 *  В отличие от tests/rooms.test.js, который дёргает внутренние
 *  функции, здесь поднимается настоящий сервер и два настоящих
 *  WebSocket-клиента. Проверяется то, что видит игрок:
 *  лобби, старт, приватность снапшотов, чат и удержание соединения.
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 18094;
// Глобальный WebSocket появился только в Node 22. На 18/20 тест честно
// пропускается — серверный код всё равно проверяется в tests/rooms.test.js.
const HAS_WS = typeof WebSocket === 'function';
const SKIP = HAS_WS ? false : 'нужен глобальный WebSocket (Node >= 22)';
const URL = 'http://127.0.0.1:' + PORT;

function get(p, port) {
  const base = 'http://127.0.0.1:' + (port || PORT);
  return new Promise((resolve, reject) => {
    const req = http.get(base + p, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('таймаут')));
  });
}

function waitFor(ws, type, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('нет сообщения ' + type)), timeout);
    ws.addEventListener('message', function handler(ev) {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type !== type) return;
      clearTimeout(timer);
      ws.removeEventListener('message', handler);
      resolve(msg);
    });
  });
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + (port || PORT) + '/ws');
    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', () => reject(new Error('не удалось подключиться')));
  });
}

function send(ws, obj) { ws.send(JSON.stringify(obj)); }
function close(ws) { try { ws.close(); } catch (e) { /* уже закрыт */ } }

test('онлайн: лобби, старт матча и приватность снапшотов', { skip: SKIP }, async (t) => {
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: 'ignore',
  });
  t.after(() => proc.kill());

  let ready = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { if (await get('/api/health') === 200) { ready = true; break; } } catch (e) { /* ждём */ }
  }
  assert.ok(ready, 'сервер поднялся');

  const host = await connect();
  const guest = await connect();
  t.after(() => { close(host); close(guest); });

  // --- лобби ---
  send(host, { type: 'hello', name: 'Хост', colorId: 'red' });
  const profile = await waitFor(host, 'profile');
  assert.strictEqual(profile.name, 'Хост');

  const lobbyPromise = waitFor(host, 'lobby');
  send(host, { type: 'create', name: 'Тест' });
  const lobby = await lobbyPromise;
  assert.match(lobby.code, /^[A-Z0-9]{4}$/, 'код комнаты из 4 символов');
  assert.strictEqual(lobby.hostId, profile.id);
  assert.strictEqual(lobby.state, 'lobby');

  send(guest, { type: 'hello', name: 'Гость' });
  const guestProfile = await waitFor(guest, 'profile');
  const hostLobbyUpdate = waitFor(host, 'lobby');
  send(guest, { type: 'join', code: lobby.code });
  const joined = await hostLobbyUpdate;
  assert.strictEqual(joined.players.length, 2, 'хост видит второго игрока');
  assert.ok(joined.players.some((p) => p.id === guestProfile.id));

  // не-хост не может стартовать игру
  const guestSilence = new Promise((r) => setTimeout(() => r('тишина'), 400));
  send(guest, { type: 'start' });
  assert.strictEqual(await Promise.race([waitFor(guest, 'gameStart', 400).catch(() => 'тишина'), guestSilence]), 'тишина');

  // --- старт матча ---
  const startHost = waitFor(host, 'gameStart');
  const startGuest = waitFor(guest, 'gameStart');
  send(host, { type: 'start' });
  const [gsHost, gsGuest] = await Promise.all([startHost, startGuest]);

  assert.strictEqual(gsHost.youId, profile.id);
  assert.strictEqual(gsGuest.youId, guestProfile.id);
  assert.ok(gsHost.match, 'полный снапшот в gameStart');
  // isImpostor в снапшот не попадает вовсе — роль видна только полем role.
  assert.strictEqual(gsHost.match.players[0].isImpostor, undefined, 'флаг роли не утекает');
  // Своя роль приходит отдельным флагом youAreImpostor, а не через role.
  assert.strictEqual(typeof gsHost.youAreImpostor, 'boolean');
  assert.strictEqual(gsHost.impostors.length > 0, gsHost.youAreImpostor,
    'список саботажников виден только саботажнику');

  // приватность: экипаж не получает список саботажников и чужих ролей
  if (!gsHost.youAreImpostor) {
    assert.deepStrictEqual(gsHost.impostors, [], 'саботажники не раскрыты экипажу');
    assert.deepStrictEqual(gsHost.match.impostorIds || [], [], 'impostorIds пуст для экипажа');
    const strangers = gsHost.match.players.filter((p) => p.id !== profile.id);
    for (const p of strangers) {
      assert.strictEqual(p.role, 'unknown', 'чужую роль экипаж не видит: ' + p.name);
    }
  }

  // --- снапшоты ---
  const snap = await waitFor(host, 'snap');
  assert.strictEqual(typeof snap.state, 'string');
  assert.ok(Array.isArray(snap.players));
  assert.strictEqual(snap.seed, undefined, 'seed не уходит клиенту');
  const meSnap = snap.players.find((p) => p.id === profile.id);
  assert.ok(meSnap, 'свой игрок в снапшоте');

  // --- чат во время матча ---
  const chatOnGuest = waitFor(guest, 'chat');
  send(host, { type: 'chat', text: 'привет' });
  const chat = await chatOnGuest;
  assert.strictEqual(chat.text, 'привет');

  // --- соединение живое: несколько снапшотов подряд ---
  await waitFor(host, 'snap');
  await waitFor(host, 'snap');
});

test('онлайн: неверный код комнаты даёт ошибку, а не падение', { skip: SKIP }, async (t) => {
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT + 1) }),
    stdio: 'ignore',
  });
  t.after(() => proc.kill());

  let ready = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      const code = await new Promise((resolve, reject) => {
        const req = http.get('http://127.0.0.1:' + (PORT + 1) + '/api/health', (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
      });
      if (code === 200) { ready = true; break; }
    } catch (e) { /* ждём */ }
  }
  assert.ok(ready, 'сервер поднялся');

  const ws = await connectTo(PORT + 1);
  t.after(() => close(ws));

  send(ws, { type: 'join', code: 'ZZZZ' });
  const err = await waitFor(ws, 'error');
  assert.match(err.message, /не найдена/i);

  // сервер жив после ошибки
  send(ws, { type: 'create', name: 'Вторая' });
  const lobby = await waitFor(ws, 'lobby');
  assert.match(lobby.code, /^[A-Z0-9]{4}$/);
});

function connectTo(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    ws.addEventListener('open', () => resolve(ws));
    ws.addEventListener('error', () => reject(new Error('не удалось подключиться')));
  });
}

test('онлайн: конец раунда возвращает комнату в лобби', async (t) => {
  // Сервер в тесте живёт в том же процессе, поэтому комнату можно взять напрямую.
  const rooms = require(path.join(ROOT, 'server', 'rooms.js'));
  const T = rooms._test;

  const sent = [];
  const client = {
    id: 'host-1',
    name: 'Хост',
    colorId: 'red',
    ready: false,
    conn: { send: (raw) => sent.push(JSON.parse(raw)), closed: false },
    room: null,
  };
  const room = {
    code: 'TEST', name: 'Тест', hostId: 'host-1', clients: [client],
    chat: [], state: 'lobby', settings: { impostors: 1, bots: 3 }, match: null,
  };
  rooms.rooms.set('TEST', room);
  t.after(() => rooms.rooms.delete('TEST'));
  client.room = room;

  T.startRoom(room);
  assert.strictEqual(room.state, 'playing');
  assert.ok(room.match, 'матч создан');

  // Завершаем раунд как это делает tickRoom, но без ожидания 9 секунд.
  const match = room.match;
  match.state = 'end';
  T.finishRound(room, match, 0);

  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(room.state, 'lobby', 'комната вернулась в лобби');
  assert.strictEqual(room.match, null, 'матч сброшен');
  assert.ok(sent.some((m) => m.type === 'lobby'), 'лобби разослано');
  assert.ok(sent.some((m) => m.type === 'backToLobby'), 'клиенту сказано вернуться в лобби');

  // Главное: второй раунд реально стартует.
  T.startRoom(room);
  assert.strictEqual(room.state, 'playing', 'второй раунд стартовал');
  assert.ok(room.match && room.match !== match, 'создан новый матч');
  if (room.tickHandle) clearInterval(room.tickHandle);
  room.tickHandle = null;
});

test('онлайн: мусорный reactorPad не убивает сервер', { skip: SKIP }, async (t) => {
  const rooms = require(path.join(ROOT, 'server', 'rooms.js'));
  const T = rooms._test;
  const sent = [];
  const client = {
    id: 'host-9', name: 'Хост', colorId: 'red', ready: false,
    conn: { send: (raw) => sent.push(JSON.parse(raw)), closed: false },
    room: null,
  };
  const room = {
    code: 'PADS', name: 'Тест', hostId: 'host-9', clients: [client],
    chat: [], state: 'lobby', settings: { impostors: 1, bots: 5 }, match: null,
  };
  client.room = room;
  rooms.rooms.set('PADS', room);
  t.after(() => { if (room.tickHandle) clearInterval(room.tickHandle); rooms.rooms.delete('PADS'); });

  T.startRoom(room);
  const match = room.match;
  assert.ok(match, 'матч создан');

  // Действие приходит от клиента: раньше TypeError ронял весь процесс.
  const act = { type: 'action', action: { type: 'reactorPad', index: 99, holding: true } };
  assert.doesNotThrow(() => T.handleMessage(client, act));
  assert.ok(match.players.length > 0, 'матч цел');
  assert.deepStrictEqual(match.sabotage.pads, [false, false], 'панели не тронуты');
});

test('онлайн: флуд чатом и мусор во вводе не топят сервер', { skip: SKIP }, async (t) => {
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: 'ignore',
  });
  t.after(() => proc.kill());

  let ready = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { if (await get('/api/health') === 200) { ready = true; break; } } catch (e) { /* ждём */ }
  }
  assert.ok(ready, 'сервер поднялся');

  const host = await connect();
  t.after(() => close(host));
  send(host, { type: 'hello', name: 'Флудер' });
  await waitFor(host, 'profile');

  const lobbyPromise = waitFor(host, 'lobby');
  send(host, { type: 'create', name: 'Стресс' });
  const lobby = await lobbyPromise;

  // 300 сообщений в один тик — сервер должен остаться живым и не копить всё.
  for (let i = 0; i < 300; i++) send(host, { type: 'chat', text: 'флуд ' + i });
  // Мусор во вводе: без game не дойдёт до матча, но парсер не должен падать.
  send(host, { type: 'input', mx: null, faceX: 'x', seq: {} });

  await new Promise((r) => setTimeout(r, 500));
  assert.strictEqual(await get('/api/health'), 200, 'сервер отвечает после флуда');

  // Комната пережила флуд: лобби снова приходит по запросу настроек.
  const updated = waitFor(host, 'lobby');
  send(host, { type: 'settings', bots: 3 });
  const after = await updated;
  assert.strictEqual(after.code, lobby.code, 'та же комната');
  assert.ok(Array.isArray(after.chat), 'чат — массив');
  assert.ok(after.chat.length <= 30, 'история чата не разрослась: ' + after.chat.length);
});

test('онлайн: переподключение возвращает в идущий матч', { skip: SKIP }, async (t) => {
  const PORT2 = 18095;
  const proc = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT2) }),
    stdio: 'ignore',
  });
  t.after(() => proc.kill());

  let ready = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { if (await get('/api/health', PORT2) === 200) { ready = true; break; } } catch (e) { /* ждём */ }
  }
  assert.ok(ready, 'сервер поднялся');

  const host = await connect(PORT2);
  send(host, { type: 'hello', name: 'Хост', colorId: 'red' });
  const profile = await waitFor(host, 'profile');
  const lobbyP = waitFor(host, 'lobby');
  const sessionP = waitFor(host, 'session');
  send(host, { type: 'create', name: 'Ресинк' });
  const lobby = await lobbyP;
  const session = await sessionP;
  assert.ok(session.token, 'токен сессии выдан');
  send(host, { type: 'start' });
  const gs = await waitFor(host, 'gameStart');
  const oldId = gs.youId;
  assert.strictEqual(oldId, profile.id);

  close(host);
  await new Promise((r) => setTimeout(r, 150));

  const again = await connect(PORT2);
  t.after(() => close(again));
  send(again, { type: 'hello', name: 'Хост' });
  await waitFor(again, 'profile');
  send(again, { type: 'resume', token: session.token });
  const resumed = await waitFor(again, 'gameStart');
  assert.strictEqual(resumed.resumed, true, 'gameStart помечен resumed');
  assert.strictEqual(resumed.youId, oldId, 'тот же id игрока');
  assert.strictEqual(resumed.code, lobby.code);
  assert.ok(resumed.match && resumed.match.players.some((p) => p.id === oldId), 'полный снапшот матча');

  // Повторный обрыв: close старого сокета не должен удалить новую сессию.
  close(again);
  await new Promise((r) => setTimeout(r, 150));
  const third = await connect(PORT2);
  t.after(() => close(third));
  send(third, { type: 'hello', name: 'Хост' });
  await waitFor(third, 'profile');
  send(third, { type: 'resume', token: session.token });
  const resumedAgain = await waitFor(third, 'gameStart');
  assert.strictEqual(resumedAgain.resumed, true, 'сессия жива после второго обрыва');
  assert.strictEqual(resumedAgain.youId, oldId);
});
