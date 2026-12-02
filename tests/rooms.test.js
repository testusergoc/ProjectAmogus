'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const rooms = require(path.join(__dirname, '..', 'server', 'rooms.js'));
const T = rooms._test;

function fakeClient(id, name) {
  const msgs = [];
  return {
    id, name, colorId: 'red', ready: false, msgs,
    conn: { closed: false, send(raw) { msgs.push(JSON.parse(raw)); } },
  };
}

function makeRoom(clients) {
  return {
    code: 'TST1',
    name: 'Тестовая комната',
    hostId: clients[0].id,
    clients,
    settings: { impostors: 1, bots: 6 },
    state: 'lobby',
    match: null,
    chat: [],
    tickHandle: null,
    snapshotFrame: 0,
    startAt: 0,
    private: false,
  };
}

test('startRoom запускает матч и не раскрывает роли чужим', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);

  assert.doesNotThrow(() => T.startRoom(room));
  if (room.tickHandle) clearInterval(room.tickHandle);

  assert.strictEqual(room.state, 'playing');
  const gs = client.msgs.find((m) => m.type === 'gameStart');
  assert.ok(gs, 'клиент получил gameStart');
  assert.strictEqual(gs.match.players.length, 7);
  assert.strictEqual(gs.match.seed, undefined, 'seed не уходит клиенту');
  assert.strictEqual(new Set(gs.match.players.map((p) => p.id)).size, 7, 'id игроков уникальны');

  if (gs.youAreImpostor) {
    assert.ok(gs.impostors.length >= 1, 'саботажник видит своих');
  } else {
    assert.deepStrictEqual(gs.impostors, [], 'экипаж не получает имена саботажников');
    for (const p of gs.match.players) {
      if (p.alive) assert.notStrictEqual(p.role, 'impostor', 'роль живого игрока скрыта');
    }
  }
});

test('handleEvent не раскрывает убийцу и вентиляцию', () => {
  const out = [];
  T.handleEvent(null, null, { type: 'kill', killerId: 'u2', victimId: 'u3', x: 10, y: 20 }, out);
  assert.strictEqual(out[0].victimId, 'u3');
  assert.strictEqual(out[0].killerId, undefined);
  assert.strictEqual(out[0].x, 10);
  assert.strictEqual(out[0].y, 20);

  out.length = 0;
  T.handleEvent(null, null, { type: 'vent', playerId: 'u2', enter: true }, out);
  assert.strictEqual(out[0].playerId, undefined);
  assert.strictEqual(out[0].toAll, undefined, 'звук вента не уходит всему экипажу');
  assert.strictEqual(out[0].toImpostors, true);
});

test('handleEvent пересылает код кислорода только открывшему панель', () => {
  const out = [];
  T.handleEvent(null, null, { type: 'o2Open', playerId: 'u1', pointId: 'o2-a', code: '1234' }, out);
  assert.deepStrictEqual(out[0], { type: 'o2Open', toId: 'u1', pointId: 'o2-a', code: '1234' });

  out.length = 0;
  T.handleEvent(null, null, { type: 'o2Fixed', playerId: 'u1', pointId: 'o2-a' }, out);
  assert.strictEqual(out[0].type, 'o2Fixed');
  assert.strictEqual(out[0].toAll, true);
});

test('handleEvent кладёт meeting в сообщение о собрании', () => {
  const match = globalThis.VP.match.createMatch({ seed: 42, bots: 3, impostors: 1 });
  globalThis.VP.match.startMeeting(match, { kind: 'emergency', starterId: match.players[0].id });
  const out = [];
  T.handleEvent(null, match, { type: 'report', byId: match.players[0].id, victimId: null }, out);
  assert.strictEqual(out[0].type, 'meeting');
  assert.ok(out[0].meeting, 'клиенту приходит состояние собрания');
  assert.strictEqual(out[0].meeting.phase, 'discuss');
});
