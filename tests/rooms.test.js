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

test('startRoom назначает ровно одного инженера в онлайне', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);

  const match = room.match;
  const engineers = match.players.filter((p) => p.role === 'engineer');
  assert.strictEqual(engineers.length, 1, 'в онлайн-матче есть инженер');
  assert.strictEqual(engineers[0].isImpostor, false, 'инженер не саботажник');
  assert.deepStrictEqual(match.engineerIds, [engineers[0].id], 'id инженера сохранён');
});

test('инженер в онлайне чинит свет издалека', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);

  const match = room.match;
  const eng = match.players.find((p) => p.role === 'engineer');
  assert.ok(eng, 'инженер найден');
  match.state = globalThis.VP.match.STATE.PLAY;
  match.sabotage.active = 'lights';
  match.sabotage.timer = 60;
  match.sabotage.fixed = {};
  eng.body.x = globalThis.VP.ship.sabotagePoints.lights.x + 400;
  eng.body.y = globalThis.VP.ship.sabotagePoints.lights.y + 400;

  const actor = fakeClient(eng.id, eng.name);
  actor.room = room;
  T.handleMessage(actor, { type: 'action', action: { type: 'fixLights', solved: true } });
  assert.strictEqual(match.sabotage.active, null, 'инженер починил свет издалека');
  assert.ok(!actor.msgs.some((m) => m.type === 'actionFailed'), 'отказа не было');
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

test('снапшот собрания не раскрывает голоса, но отдаёт счётчики', () => {
  const match = globalThis.VP.match.createMatch({ seed: 77, bots: 4, impostors: 1 });
  globalThis.VP.match.startMeeting(match, { kind: 'emergency', starterId: match.players[0].id });
  match.meeting.phase = 'vote';
  const alive = match.players.filter((p) => p.alive);

  assert.strictEqual(globalThis.VP.match.castVote(match, alive[0].id, alive[1].id), true);
  const snap = globalThis.VP.serialize.buildSnapshot(match, alive[2].id);
  assert.strictEqual(snap.meeting.votes, undefined, 'сырые голоса не уходят клиенту');
  assert.deepStrictEqual(snap.meeting.tally, { [alive[1].id]: 1 });
  assert.strictEqual(snap.meeting.myVote, null);
  assert.strictEqual(globalThis.VP.serialize.buildSnapshot(match, alive[0].id).meeting.myVote, alive[1].id);

  assert.strictEqual(globalThis.VP.match.castVote(match, alive[2].id, alive[1].id), true);
  const out = [];
  T.handleEvent(null, match, { type: 'vote', voterId: alive[2].id, targetId: alive[1].id }, out);
  const ev = out.find((x) => x.type === 'voteCast');
  assert.ok(ev);
  assert.strictEqual(ev.voterId, undefined, 'автор голоса не раскрывается');
  assert.strictEqual(ev.targetId, undefined, 'цель голоса не раскрывается');
  assert.deepStrictEqual(ev.tally, { [alive[1].id]: 2 });
  assert.strictEqual(ev.votedCount, 2);
});

test('снапшот собрания сообщает зрителю его id и живость', () => {
  const match = globalThis.VP.match.createMatch({ seed: 79, bots: 3, impostors: 1 });
  globalThis.VP.match.startMeeting(match, { kind: 'emergency', starterId: match.players[0].id });
  const viewer = match.players.find((p) => p.alive);

  const snap = globalThis.VP.serialize.buildSnapshot(match, viewer.id);
  assert.strictEqual(snap.meeting.youId, viewer.id);
  assert.strictEqual(snap.meeting.youAlive, true);

  viewer.alive = false;
  const dead = globalThis.VP.serialize.buildSnapshot(match, viewer.id);
  assert.strictEqual(dead.meeting.youAlive, false, 'мёртвый зритель видит свой статус');
});

test('filterEventsFor доставляет приватные события только адресатам', () => {
  const match = globalThis.VP.match.createMatch({ seed: 78, bots: 3, impostors: 1 });
  const imp = match.players.find((p) => p.isImpostor);
  const crew = match.players.find((p) => !p.isImpostor);
  const out = [];

  T.handleEvent(null, match, { type: 'vent', playerId: imp.id, enter: true }, out);
  assert.strictEqual(out[0].toImpostors, true);
  assert.deepStrictEqual(T.filterEventsFor(out, match, crew.id), []);
  assert.strictEqual(T.filterEventsFor(out, match, imp.id).length, 1);

  out.length = 0;
  T.handleEvent(null, match, { type: 'o2Open', playerId: crew.id, pointId: 'o2-a', code: '1234' }, out);
  assert.deepStrictEqual(T.filterEventsFor(out, match, imp.id), []);
  assert.strictEqual(T.filterEventsFor(out, match, crew.id).length, 1);
});

test('мёртвые не могут писать в чат матча', () => {
  const match = globalThis.VP.match.createMatch({ seed: 79, bots: 4, impostors: 1 });
  const dead = match.players.find((p) => !p.isImpostor);
  const alive = match.players.find((p) => p.id !== dead.id && p.alive);
  dead.alive = false;
  const deadClient = fakeClient(dead.id, dead.name);
  const aliveClient = fakeClient(alive.id, alive.name);
  const room = makeRoom([aliveClient, deadClient]);
  room.state = 'playing';
  room.match = match;
  deadClient.room = room;
  aliveClient.room = room;

  T.handleMessage(deadClient, { type: 'chat', text: 'я вижу убийцу' });
  assert.strictEqual(room.chat.length, 0, 'мёртвый не пишет в общий чат');
  T.handleMessage(aliveClient, { type: 'chat', text: 'обсуждаем' });
  assert.strictEqual(room.chat.length, 1, 'живой пишет в общий чат');

  globalThis.VP.match.startMeeting(match, { kind: 'emergency', starterId: alive.id });
  match.meeting.chat.length = 0;
  T.handleMessage(deadClient, { type: 'chat', text: 'ghost' });
  assert.strictEqual(match.meeting.chat.length, 0, 'мёртвый не пишет в чат собрания');
  T.handleMessage(aliveClient, { type: 'chat', text: 'alive' });
  assert.strictEqual(match.meeting.chat.length, 1, 'живой пишет в чат собрания');
});

test('имена очищаются от HTML и управляющих символов', () => {
  const client = fakeClient('u1', 'Гость');
  T.handleMessage(client, { type: 'hello', name: '<b>Вад</b>\u0007' });
  assert.strictEqual(client.name, 'Вад');

  T.handleMessage(client, { type: 'name', name: '<img src=x>' + 'A'.repeat(30) });
  assert.strictEqual(client.name, 'A'.repeat(14));
  assert.ok(!/[<>]/.test(client.name), 'в имени нет HTML-тегов');
});

test('сервер не даёт включить двух саботажников в маленькой комнате', () => {
  const sent = [];
  const client = {
    id: 'h', name: 'Хост', colorId: 'red', ready: false,
    conn: { send: (raw) => sent.push(JSON.parse(raw)), closed: false },
    room: null,
  };
  const room = {
    code: 'SMALL', name: 'Тест', hostId: 'h', clients: [client],
    chat: [], state: 'lobby', settings: { impostors: 1, bots: 2 }, match: null,
  };
  client.room = room;
  rooms.rooms.set('SMALL', room);
  try {
    T.handleMessage(client, { type: 'settings', impostors: 2 });
    assert.strictEqual(room.settings.impostors, 1, 'двое импостеров на 3 игроках запрещены');
    room.settings.bots = 6;
    T.handleMessage(client, { type: 'settings', impostors: 2 });
    assert.strictEqual(room.settings.impostors, 2, 'в большой комнате двое разрешены');
  } finally {
    rooms.rooms.delete('SMALL');
  }
});

test('снапшот конца матча отдаёт winner и reason', () => {
  const match = globalThis.VP.match.createMatch({ seed: 94, bots: 4, impostors: 1 });
  globalThis.VP.match.beginRound(match);
  globalThis.VP.match.endGame(match, 'crew', 'tasks');
  const snap = globalThis.VP.serialize.buildSnapshot(match, match.players[0].id);
  assert.deepStrictEqual(snap.result, { winner: 'crew', reason: 'tasks' });
});

test('gameOver отправляет reveal до gameOver и с цветами', () => {
  const match = globalThis.VP.match.createMatch({ seed: 95, bots: 4, impostors: 1 });
  const out = [];
  T.handleEvent(null, match, { type: 'gameOver', winner: 'crew', reason: 'tasks' }, out);
  assert.strictEqual(out[0].type, 'reveal', 'роли приходят раньше итога');
  assert.strictEqual(out[1].type, 'gameOver');
  assert.ok(out[0].players.every((p) => p.colorId), 'у ролей есть цвет для финальных чипов');
});

test('лимит импосторов одинаков в настройках и startRoom', () => {
  const client = fakeClient('h5', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  room.settings = { impostors: 1, bots: 4 };

  T.handleMessage(client, { type: 'settings', impostors: 2 });
  assert.strictEqual(room.settings.impostors, 2, '5 игроков разрешают двоих');

  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  assert.strictEqual(room.match.players.length, 5);
  assert.strictEqual(room.match.players.filter((p) => p.isImpostor).length, 2,
    'startRoom создаёт столько же саботажников, сколько разрешили настройки');
});

test('уменьшение ботов сбрасывает лишнего саботажника', () => {
  const client = fakeClient('h6', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  room.settings = { impostors: 1, bots: 6 };

  T.handleMessage(client, { type: 'settings', bots: 6, impostors: 2 });
  assert.strictEqual(room.settings.impostors, 2);

  T.handleMessage(client, { type: 'settings', bots: 2 });
  assert.strictEqual(room.settings.impostors, 1, 'на 3 игроках остаётся один');
});

test('taskComplete: отказ ядра не превращается в taskAccepted', () => {
  const client = fakeClient('u-task', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);

  const match = room.match;
  // Хост мог случайно получить роль саботажника — берём любого члена экипажа.
  const crew = match.players.find((x) => !x.isImpostor && x.tasks.length);
  const actor = fakeClient(crew.id, crew.name);
  actor.room = room;
  const t = crew.tasks[0];
  crew.body.x = t.x;
  crew.body.y = t.y;

  match.state = globalThis.VP.match.STATE.MEETING;
  actor.msgs.length = 0;
  T.handleMessage(actor, { type: 'action', action: { type: 'taskComplete', uid: t.uid } });
  assert.strictEqual(t.done, false, 'задание не закрыто');
  assert.ok(actor.msgs.some((m) => m.type === 'taskRejected'), 'пришёл taskRejected');
  assert.ok(!actor.msgs.some((m) => m.type === 'taskAccepted'), 'нет ложного taskAccepted');

  match.state = globalThis.VP.match.STATE.PLAY;
  actor.msgs.length = 0;
  T.handleMessage(actor, { type: 'action', action: { type: 'taskComplete', uid: t.uid } });
  assert.strictEqual(t.done, true, 'в игре задание закрывается');
  assert.ok(actor.msgs.some((m) => m.type === 'taskAccepted'), 'пришёл taskAccepted');
});

test('реальный снапшот tickRoom отдаёт result после конца матча', () => {
  const client = fakeClient('u-end', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);

  const match = room.match;
  room.endHandled = true;
  globalThis.VP.match.endGame(match, 'crew', 'tasks');
  client.msgs.length = 0;
  T.tickRoom(room);

  const snap = client.msgs.find((m) => m.type === 'snap');
  assert.ok(snap, 'снапшот отправлен');
  assert.deepStrictEqual(snap.result, { winner: 'crew', reason: 'tasks' });
});

test('чат: история ограничена окном, флуд отбрасывается', () => {
  // Без окна и rate limit один клиент в цикле копил room.chat до OOM.
  const client = fakeClient('u1', 'Флудер');
  const room = makeRoom([client]);
  // handleMessage('create') открывает свою комнату, а не тестовую заглушку.
  T.handleMessage(client, { type: 'create', name: 'Чат-тест' });
  const live = client.room;
  T.handleMessage(client, { type: 'leave' });
  client.room = room;
  room.chat = live.chat;
  client.chatBucket = { tokens: 5, at: Date.now() + 60000 };
  for (let i = 0; i < 5000; i++) {
    client.chatBucket.tokens = 5;
    T.handleMessage(client, { type: 'chat', text: 'msg' + i });
  }
  assert.ok(room.chat.length <= 30, 'в комнате не больше 30 строк, а не ' + room.chat.length);
  assert.ok(room.chat.length >= 1, 'часть сообщений всё же доставлена');

  // Токен-бакет: за один миг больше CHAT_BURST сообщений не пройдёт.
  const fresh = fakeClient('u2', 'Флудер');
  const out = [];
  fresh.conn.send = (raw) => out.push(JSON.parse(raw));
  fresh.room = makeRoom([fresh]);
  for (let i = 0; i < 50; i++) T.handleMessage(fresh, { type: 'chat', text: 'x' });
  const delivered = out.filter((m) => m.type === 'lobby' || m.type === 'chat').length;
  assert.ok(delivered > 0, 'часть флуда всё же проходит — окно не нулевое');
  assert.ok(delivered <= 12, 'флуд не рассылается всем: ' + delivered + ' рассылок за 50 сообщений');
  assert.ok(fresh.room.chat.length <= 5, 'флуд не копится в истории: ' + fresh.room.chat.length);
});

test('ввод: Infinity и NaN не проходят в lastInput', () => {
  const client = fakeClient('u1', 'Игрок');
  const room = makeRoom([client]);
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  // Клиент появляется в матче только через join; fakeClient его не имеет.
  room.match.players.push({
    id: client.id, name: client.name, alive: true, isImpostor: false,
  });
  room.match.state = 'play';
  client.room = room;

  T.handleMessage(client, { type: 'input', mx: Infinity, my: -Infinity, faceX: Infinity, faceY: NaN, seq: -5 });
  for (const [k, v] of Object.entries(client.lastInput)) {
    assert.ok(Number.isFinite(v), 'поле ' + k + ' конечно: ' + v);
  }
  assert.ok(client.inputSeq >= 0, 'seq не отрицательный');

  T.handleMessage(client, { type: 'input', mx: '0.5', my: 7, faceX: 'нет', faceY: 1e9, seq: 42 });
  assert.strictEqual(client.lastInput.mx, 0.5);
  assert.strictEqual(client.lastInput.my, 1, 'my зажат в 1');
  assert.strictEqual(client.lastInput.faceX, 0, 'нечисло → 0');
  assert.strictEqual(client.lastInput.faceY, 1, '1e9 зажат в 1');
  assert.strictEqual(client.inputSeq, 42);
});

test('tickRoom догоняет отставание реального времени', () => {
  // Раньше цикл всегда делал ровно один шаг ядра: при просадке event loop
  // 10-минутный таймер раунда растягивался на все 30 минут задержки.
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const m = room.match;
  const base = Date.now();

  const start = m.time;
  T.tickRoom(room, base);
  const oneStep = m.time - start;
  assert.ok(oneStep > 0 && oneStep < 0.05, 'обычный тик — один шаг: ' + oneStep);

  // Отставание 100 мс — ядро догоняет несколькими шагами.
  const t1 = m.time;
  T.tickRoom(room, base + 100);
  const caught = m.time - t1;
  assert.ok(caught > oneStep * 1.5, 'отставание догоняется: ' + caught);
  assert.ok(caught <= oneStep * 5, 'но не больше MAX_CATCHUP_STEPS: ' + caught);

  // Огромная пауза: часы матча идут по реальному времени, а не по кадрам.
  const t2 = m.time;
  const timer2 = m.roundTimer;
  T.tickRoom(room, base + 5000);
  assert.ok(m.time - t2 > 4.5, 'пятисекундная пауза сдвигает часы: ' + (m.time - t2));
  assert.ok(timer2 - m.roundTimer > 4.5, 'таймер раунда тоже сдвинут');

  // Часы назад не откатывают матч.
  const t3 = m.time;
  T.tickRoom(room, base - 1000);
  assert.ok(m.time - t3 < 0.05, 'отрицательная дельта не откатывает время');
});

test('отказ саботажа и починки света приходит клиенту, а не теряется', () => {
  // Раньше handleAction вызывал M.action(sabotage) без проверки результата:
  // импостер жал кнопку и не понимал, почему ничего не произошло.
  const client = fakeClient('u1', 'Импостер');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  match.state = 'play';
  // В startRoom клиент подменяет бота, поэтому «свой» игрок ищется по id.
  const imp = match.players.find((p) => p.id === client.id);
  imp.isImpostor = true;
  imp.alive = true;
  imp.sabotageReadyAt = 0;
  match.sabotage.active = null;
  client.msgs.length = 0;

  // Первый саботаж проходит — сообщения об отказе быть не должно.
  T.handleMessage(client, { type: 'action', action: { type: 'sabotage', kind: 'lights' } });
  const failedFirst = client.msgs.filter((m) => m.type === 'actionFailed');
  assert.strictEqual(failedFirst.length, 0, 'успешный саботаж без ошибок');

  // Второй подряд — отказ, и клиент о нём узнаёт.
  client.msgs.length = 0;
  T.handleMessage(client, { type: 'action', action: { type: 'sabotage', kind: 'reactor' } });
  const failed = client.msgs.filter((m) => m.type === 'actionFailed');
  assert.strictEqual(failed.length, 1, 'отказ доставлен клиенту');
  assert.strictEqual(failed[0].action, 'sabotage');

  // Починка света вдали от щита — тоже отказ, а не тишина.
  const crew = match.players.find((p) => p.id === client.id);
  crew.body.x = 0; crew.body.y = 0;
  client.msgs.length = 0;
  T.handleMessage(client, { type: 'action', action: { type: 'fixLights', solved: true } });
  const lightFail = client.msgs.filter((m) => m.type === 'actionFailed' && m.action === 'fixLights');
  assert.strictEqual(lightFail.length, 1, 'починка вдали от щита отклонена с сообщением');
});

test('онлайн: комната из одного человека не получает импостера', () => {
  // startRoom переназначает роли своим RNG, минуя инвариант assignRoles:
  // wanted = max(1, ...) давал саботажника единственному игроку.
  const solo = fakeClient('u1', 'Один');
  const room = makeRoom([solo]);
  room.settings = { impostors: 1, bots: 0 };
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const m = room.match;
  assert.strictEqual(m.players.length, 1, 'в матче ровно один игрок');
  assert.strictEqual(m.players.filter((p) => p.isImpostor).length, 0, 'импостер не назначен');
  assert.deepStrictEqual(m.impostorIds, [], 'список импостеров пуст');

  // А с двумя людьми роли уже нужны.
  const a = fakeClient('u2', 'А');
  const b = fakeClient('u3', 'Б');
  const room2 = makeRoom([a, b]);
  room2.code = 'TST2';
  room2.settings = { impostors: 1, bots: 0 };
  T.startRoom(room2);
  if (room2.tickHandle) clearInterval(room2.tickHandle);
  const m2 = room2.match;
  const imps = m2.players.filter((p) => p.isImpostor).length;
  assert.strictEqual(m2.players.length, 2);
  assert.strictEqual(imps, 1, 'ровно один саботажник на двоих');
});

test('tickRoom закрывает комнату, из которой вышли все люди', () => {
  // Без этой проверки матч с ботами доигрывался все 10 минут раунда,
  // а таймер комнаты всё это время крутился вхолостую.
  const client = fakeClient('u1', 'Ушедший');
  // Комнату создаёт сам сервер: makeRoom делает заглушку с другим кодом,
  // и проверка «комната удалена из реестра» была бы ложноположительной.
  T.handleMessage(client, { type: 'create', name: 'Пустая' });
  const room = client.room;
  assert.ok(room, 'комната создана');
  room.settings.bots = 4;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  assert.ok(room.match, 'матч создан');
  const code = room.code;

  // Игрок вышел: сервер убирает его из комнаты.
  room.clients = [];
  T.tickRoom(room, Date.now());

  assert.strictEqual(room.match, null, 'матч остановлен');
  assert.strictEqual(room.tickHandle, null, 'таймер снят');
  assert.strictEqual(room.state, 'lobby', 'комната вернулась в лобби');
  assert.strictEqual(rooms.rooms.has(code), false, 'комната удалена из реестра');
});

test('сервер ограничивает частоту действий клиента', () => {
  const client = fakeClient('u-rate', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  room.match.state = globalThis.VP.match.STATE.PLAY;
  client.msgs.length = 0;

  for (let i = 0; i < 21; i++) {
    T.handleMessage(client, { type: 'action', action: { type: 'taskProgress', uid: 'none', progress: 0.5 } });
  }
  assert.ok(client.msgs.some((m) => m.type === 'actionRateLimited'), 'пришёл actionRateLimited');
});

test('сервер отклоняет мусорные действия до ядра', () => {
  const client = fakeClient('u-bad', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  match.state = globalThis.VP.match.STATE.PLAY;

  const crew = match.players.find((p) => !p.isImpostor && p.alive);
  const crewClient = fakeClient(crew.id, crew.name);
  crewClient.room = room;
  crewClient.msgs.length = 0;
  T.handleMessage(crewClient, { type: 'action', action: { type: 'sabotage', kind: 'lights' } });
  assert.ok(crewClient.msgs.some((m) => m.type === 'actionFailed'), 'экипаж не саботирует');

  const badPad = fakeClient(crew.id, crew.name);
  badPad.room = room;
  T.handleMessage(badPad, { type: 'action', action: { type: 'reactorPad', index: 7, holding: true } });
  assert.ok(badPad.msgs.some((m) => m.type === 'actionFailed'), 'плохой index отклонён');

  const badO2 = fakeClient(crew.id, crew.name);
  badO2.room = room;
  T.handleMessage(badO2, { type: 'action', action: { type: 'o2Solve', pointId: 42, code: {} } });
  assert.ok(badO2.msgs.some((m) => m.type === 'actionFailed'), 'плохой o2Solve отклонён');

  const badShape = fakeClient(crew.id, crew.name);
  badShape.room = room;
  T.handleMessage(badShape, { type: 'action', action: 'kill' });
  assert.ok(badShape.msgs.some((m) => m.type === 'actionFailed'), 'не-объект отклонён');

  const badProgress = fakeClient(crew.id, crew.name);
  badProgress.room = room;
  T.handleMessage(badProgress, { type: 'action', action: { type: 'taskProgress', uid: 't', progress: Infinity } });
  assert.ok(badProgress.msgs.some((m) => m.type === 'actionFailed'), 'Infinity отклонён');
});

test('онлайн: два клиента видят движение, чат и голос друг друга', () => {
  const M = globalThis.VP.match;
  const c1 = fakeClient('u1', 'Хост');
  const c2 = fakeClient('u2', 'Гость');
  const room = makeRoom([c1, c2]);
  c1.room = room;
  c2.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const m = room.match;
  const p1 = M.getPlayer(m, 'u1');
  const p2 = M.getPlayer(m, 'u2');

  // Движение первого клиента попадает в снапшот второго. Спавн может
  // упираться в стену, поэтому пробуем все четыре направления.
  for (const p of m.players) if (p !== p1) p.bot = false;
  m.state = M.STATE.PLAY;
  m.meeting = null;
  let seen = null;
  for (const [mx, my] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    p1.body.x = VP.ship.spawn.x;
    p1.body.y = VP.ship.spawn.y;
    const before = { x: p1.body.x, y: p1.body.y };
    T.handleMessage(c1, { type: 'input', mx, my, faceX: mx, faceY: my });
    room.snapshotFrame = 2;
    T.tickRoom(room, Date.now());
    const snap = c2.msgs.filter((x) => x.type === 'snap').pop();
    assert.ok(snap, 'второй клиент получил снапшот');
    seen = snap.players.find((p) => p.id === 'u1');
    if (Math.hypot(seen.x - before.x, seen.y - before.y) > 0.5) break;
  }
  assert.ok(seen && (seen.x !== undefined && seen.y !== undefined), 'игрок есть в снапшоте');
  assert.ok(Math.hypot(seen.x - VP.ship.spawn.x, seen.y - VP.ship.spawn.y) > 0.5,
    'второй клиент видит движение');

  // Чат матча доходит до второго клиента.
  T.handleMessage(c1, { type: 'chat', text: 'привет' });
  assert.ok(c2.msgs.some((x) => x.type === 'chat' && x.text === 'привет'), 'чат доставлен');

  // Собрание: чат и голос.
  M.startMeeting(m, { kind: 'emergency', starterId: 'u1' });
  m.meeting.phase = 'vote';
  m.meeting.discussLeft = 0;
  T.handleMessage(c1, { type: 'chat', text: 'кто саботажник?' });
  assert.ok(m.meeting.chat.some((x) => x.text === 'кто саботажник?'), 'чат собрания записан');
  T.handleMessage(c1, { type: 'action', action: { type: 'vote', targetId: 'u2' } });
  assert.strictEqual(m.meeting.votes['u1'], 'u2', 'голос первого учтён');

  // Отключение второго не мешает первому получать снапшоты.
  room.clients = [c1];
  c2.conn.closed = true;
  room.snapshotFrame = 2;
  const n = c1.msgs.length;
  T.tickRoom(room, Date.now());
  assert.ok(c1.msgs.length > n, 'первый клиент продолжает получать сообщения');
  assert.ok(p2, 'второй игрок остаётся в матче как бот/зритель');
});

test('онлайн: переподключение возвращает игрока в идущий матч', () => {
  const c1 = fakeClient('u1', 'Хост');
  c1.token = 'tok-resume-1';
  T.handleMessage(c1, { type: 'create' });
  const room = c1.room;
  assert.ok(room, 'комната создана');
  const session = c1.msgs.find((m) => m.type === 'session');
  assert.ok(session && session.token, 'клиент получил токен сессии');
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const oldId = c1.id;

  T.disconnectClient(c1);
  assert.strictEqual(c1.conn, null, 'старое соединение отключено');
  assert.ok(room.clients.includes(c1), 'место в комнате сохранено на время grace');

  const c2 = fakeClient('tmp', 'Хост');
  c2.token = 'tok-resume-2';
  T.handleMessage(c2, { type: 'resume', token: session.token });
  assert.strictEqual(c2.id, oldId, 'новое соединение получило старый id');
  assert.ok(room.clients.includes(c2), 'новое соединение в комнате');
  assert.ok(!room.clients.includes(c1), 'старый объект убран');
  const gs = c2.msgs.find((m) => m.type === 'gameStart');
  assert.ok(gs, 'после resume пришёл полный gameStart');
  assert.strictEqual(gs.resumed, true, 'gameStart помечен как resumed');
  assert.ok(gs.match && gs.match.players.length > 0, 'снапшот матча передан');
  const p = globalThis.VP.match.getPlayer(room.match, oldId);
  assert.strictEqual(p.disconnected, false, 'игрок снова подключён');
  T.handleMessage(c2, { type: 'leave' });
});

test('resume забирает сессию, даже если старый сокет ещё не закрылся', () => {
  const c1 = fakeClient('u1', 'Хост');
  c1.token = 'tok-race-1';
  T.handleMessage(c1, { type: 'create' });
  const room = c1.room;
  const session = c1.msgs.find((m) => m.type === 'session');
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);

  const oldConn = c1.conn;
  oldConn.close = () => { oldConn.closed = true; };
  const c2 = fakeClient('tmp', 'Хост');
  c2.token = 'tok-race-2';
  // c1.disconnected ещё false: имитируем гонку close/resume.
  T.handleMessage(c2, { type: 'resume', token: session.token });
  assert.strictEqual(c2.id, c1.id);
  assert.ok(c2.msgs.some((m) => m.type === 'gameStart' && m.resumed));
  assert.strictEqual(oldConn.closed, true, 'старый сокет закрыт');
  T.handleMessage(c2, { type: 'leave' });
});

test('закрытие старого сокета после resume не удаляет новую сессию', async () => {
  const { EventEmitter } = require('events');
  const makeConn = () => {
    const c = new EventEmitter();
    c.closed = false;
    c.sent = [];
    c.send = (raw) => c.sent.push(JSON.parse(raw));
    // close намеренно асинхронный: сервер получает его уже после resume.
    c.close = () => setTimeout(() => {
      if (c.closed) return;
      c.closed = true;
      c.emit('close');
    }, 5);
    return c;
  };
  const post = (c, obj) => c.emit('message', JSON.stringify(obj));
  const first = makeConn();
  rooms.onConnection(first);
  post(first, { type: 'hello', name: 'Хост' });
  post(first, { type: 'create', name: 'Гонка' });
  const session = first.sent.find((m) => m.type === 'session');
  assert.ok(session && session.token);

  const second = makeConn();
  rooms.onConnection(second);
  post(second, { type: 'hello', name: 'Хост' });
  post(second, { type: 'resume', token: session.token });
  assert.ok(second.sent.some((m) => m.type === 'resumed'));
  await new Promise((r) => setTimeout(r, 30)); // first.close приходит после resume

  const third = makeConn();
  rooms.onConnection(third);
  post(third, { type: 'hello', name: 'Хост' });
  post(third, { type: 'resume', token: session.token });
  assert.ok(third.sent.some((m) => m.type === 'resumed'), 'сессия пережила закрытие старого сокета');

  post(third, { type: 'leave' });
});


test('хост ушёл — управление переходит живому, а не другому отключённому', () => {
  const host = fakeClient('h', 'Хост');
  const offline = fakeClient('o', 'Офлайн');
  const alive = fakeClient('a', 'Живой');
  offline.disconnected = true;
  const room = makeRoom([host, offline, alive]);
  host.room = room; offline.room = room; alive.room = room;
  T.leaveRoom(host);
  assert.strictEqual(room.hostId, 'a', 'хост — подключённый игрок');
});

test('аудит: мусорный ввод и действие попадают в статистику', () => {
  const client = fakeClient('u-audit', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const before = rooms.stats().audit.violations;

  T.handleMessage(client, { type: 'action', action: null });
  T.handleMessage(client, { type: 'input', mx: Infinity, my: 0, faceX: 0, faceY: 1 });
  const after = rooms.stats().audit;
  assert.ok(after.violations >= before + 2, 'оба нарушения учтены');
  assert.ok(after.byKind.badAction >= 1, 'badAction посчитан');
  assert.ok(after.byKind.badInput >= 1, 'badInput посчитан');
});

test('аудит: частые действия выше лимита приводят к кику', () => {
  const client = fakeClient('u-kick', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  room.match.state = globalThis.VP.match.STATE.PLAY;
  let closed = false;
  client.conn.close = () => { closed = true; client.conn.closed = true; };
  const before = rooms.stats().audit.kicked;

  for (let i = 0; i < 45; i++) {
    T.handleMessage(client, { type: 'action', action: { type: 'taskProgress', uid: 'none', progress: 0.5 } });
  }
  assert.strictEqual(client.kicked, true, 'клиент помечен кикнутым');
  assert.strictEqual(closed, true, 'сокет закрыт');
  assert.ok(rooms.stats().audit.kicked >= before + 1, 'кик попал в метрику');
});

/* ============================================================
 *  Ранги: прогресс игрока на сервере (issue #99).
 * ============================================================ */

test('ранги: hello принимает прогресс и отвечает уровнем', () => {
  const client = fakeClient('u-rank', 'Игрок');
  T.handleMessage(client, { type: 'hello', name: 'Игрок', colorId: 'red', rank: { xp: 500, games: 7, wins: 3, skin: 'cap' } });
  const prof = client.msgs.find((m) => m.type === 'profile');
  assert.ok(prof, 'профиль пришёл');
  assert.strictEqual(prof.xp, 500);
  assert.strictEqual(prof.games, 7);
  assert.strictEqual(prof.wins, 3);
  assert.strictEqual(prof.level, globalThis.VP.rank.levelForXp(500));
  assert.ok(prof.rankName, 'название ранга есть');
});

test('ранги: подделанный прогресс не проходит валидацию', () => {
  const client = fakeClient('u-cheat', 'Хитрец');
  T.handleMessage(client, {
    type: 'hello', name: 'Хитрец', colorId: 'red',
    rank: { xp: -999, games: 'много', wins: NaN, skin: 'crest' },
  });
  const prof = client.msgs.find((m) => m.type === 'profile');
  assert.strictEqual(prof.xp, 0, 'отрицательные очки обнулены');
  assert.strictEqual(prof.games, 0, 'мусорные игры обнулены');
  assert.strictEqual(prof.skin, 'plain', 'недоступный скин снят');
});

test('ранги: gameOver присылает статистику для начисления очков', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  const human = match.players.find((p) => p.id === client.id);
  human.stats.tasksDone = 5;

  const out = [];
  T.handleEvent(room, match, { type: 'gameOver', winner: 'crew', reason: 'tasks' }, out);
  const over = out.find((m) => m.type === 'gameOver');
  assert.ok(over, 'событие gameOver сформировано');
  assert.ok(over.rank && over.rank[client.id], 'статистика для игрока есть');
  assert.strictEqual(over.rank[client.id].tasks, 5);
  for (const id of Object.keys(over.rank)) {
    assert.ok(Number.isFinite(over.rank[id].won), 'поле won числовое');
  }
});

test('ранги: session возвращает уровень после переподключения', () => {
  const client = fakeClient('u-sess', 'Игрок');
  // Прогресс приходит раньше, чем игрок входит в комнату.
  T.handleMessage(client, { type: 'hello', name: 'Игрок', colorId: 'red', rank: { xp: 120, skin: 'antenna' } });
  client.msgs.length = 0;
  T.handleMessage(client, { type: 'create', name: 'Ранг-тест' });
  const list = client.msgs.filter((m) => m.type === 'session');
  assert.ok(list.length >= 1, 'сообщение сессии пришло при входе в комнату');
  const s = list[list.length - 1];
  assert.strictEqual(s.level, globalThis.VP.rank.levelForXp(120));
  assert.strictEqual(s.xp, 120);
  assert.strictEqual(s.skin, 'antenna');
  T.handleMessage(client, { type: 'leave' });
});

/* ============================================================
 *  Роль «Сторож» в онлайне (issue #102).
 * ============================================================ */

test('сторож в онлайне: действие камеры валидируется по роли', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  match.state = globalThis.VP.match.STATE.PLAY;
  const watch = match.players.find((p) => p.role === globalThis.VP.data.ROLE.WATCH);
  assert.ok(watch, 'в онлайн-матче есть сторож');

  const actor = fakeClient(watch.id, watch.name);
  actor.room = room;
  actor.msgs.length = 0;
  T.handleMessage(actor, { type: 'action', action: { type: 'watch', on: true, room: 'medbay' } });
  assert.strictEqual(watch.watching, true, 'сторож включил камеру');
  assert.ok(!actor.msgs.some((m) => m.type === 'actionFailed'), 'ошибки нет');
  assert.strictEqual(watch.watchRoom, 'medbay');

  // Чужому то же действие недоступно.
  const other = match.players.find((p) => !p.isImpostor && p !== watch);
  const stranger = fakeClient(other.id, other.name);
  stranger.room = room;
  stranger.msgs.length = 0;
  T.handleMessage(stranger, { type: 'action', action: { type: 'watch', on: true, room: 'medbay' } });
  assert.strictEqual(other.watching, false, 'не сторож камеру не включает');
  assert.ok(stranger.msgs.some((m) => m.type === 'actionFailed'), 'отказ пришёл');

  // Несуществующая комната отклоняется.
  actor.msgs.length = 0;
  T.handleMessage(actor, { type: 'action', action: { type: 'watch', on: true, room: 'атлантида' } });
  assert.ok(actor.msgs.some((m) => m.type === 'actionFailed'), 'нет такой комнаты — отказ');
  assert.strictEqual(watch.watchRoom, 'medbay', 'комната не перезаписана мусором');
});

test('сторож в онлайне: снапшот с камерой уходит только владельцу', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  const VPm = globalThis.VP;
  match.state = VPm.match.STATE.PLAY;
  const watch = match.players.find((p) => p.role === VPm.data.ROLE.WATCH);
  assert.ok(watch, 'сторож найден');
  match.players.forEach((p) => { p.body.x = 160; p.body.y = 130; });
  VPm.match.action(match, watch.id, { type: 'watch', on: true, room: 'cafeteria' });

  // Владелец камеры видит свой заряд и свою роль.
  const mine = T.snapshotFor ? T.snapshotFor(match, watch.id) : VPm.serialize.buildSnapshot(match, watch.id);
  const row = mine.players.find((p) => p.id === watch.id);
  assert.ok(row.watchCharge != null, 'своему заряд виден');
  assert.strictEqual(row.role, 'watch', 'свою роль сторож знает');
  assert.ok(mine.watch, 'обзор камеры пришёл владельцу');

  // Остальные видят скрытую роль и не видят обзор.
  const stranger = match.players.find((p) => !p.isImpostor && p !== watch);
  const other = VPm.serialize.buildSnapshot(match, stranger.id);
  assert.strictEqual(other.watch, null, 'чужой обзор не уходит');
  assert.strictEqual(other.players.find((p) => p.id === watch.id).role, 'unknown', 'сторож скрыт');
  assert.strictEqual(other.players.find((p) => p.id === watch.id).watchCharge, null, 'заряд скрыт');
});

/* ============================================================
 *  Реплеи в онлайне (issue #103).
 * ============================================================ */

test('реплей: сервер пишет кадры матча и присылает запись в gameOver', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  assert.ok(room.replay, 'запись создана на старте');

  const framesBefore = room.replay.frames.length;
  for (let i = 0; i < 30; i++) T.tickRoom(room);
  assert.ok(room.replay.frames.length > framesBefore, 'кадры пишутся по ходу матча');

  const out = [];
  globalThis.VP.match.endGame(match, 'crew', 'tasks');
  T.handleEvent(room, match, { type: 'gameOver', winner: 'crew', reason: 'tasks' }, out);
  const over = out.find((m) => m.type === 'gameOver');
  assert.ok(over.replay, 'реплей пришёл в событии');
  assert.ok(over.replay.frames.length > 1, 'в записи есть кадры');
  assert.strictEqual(over.replay.result.winner, 'crew', 'итог записан');
  assert.strictEqual(room.replay, null, 'после отправки запись освобождена');
});

test('реплей: серверная запись проходит клиентскую валидацию', () => {
  const client = fakeClient('u1', 'Хост');
  const room = makeRoom([client]);
  client.room = room;
  T.startRoom(room);
  if (room.tickHandle) clearInterval(room.tickHandle);
  const match = room.match;
  for (let i = 0; i < 20; i++) T.tickRoom(room);
  const out = [];
  T.handleEvent(room, match, { type: 'gameOver', winner: 'impostor', reason: 'wiped' }, out);
  const over = out.find((m) => m.type === 'gameOver');
  const clean = globalThis.VP.replay.sanitizeReplay(over.replay);
  assert.ok(clean, 'sanitizeReplay принимает серверный реплей');
  assert.strictEqual(clean.players.length, match.players.length);
  const view = globalThis.VP.replay.viewAt(clean, 0);
  assert.strictEqual(view.players.length, match.players.length, 'вид собирается');
});

test('реплей: комната без матча не падает на gameOver', () => {
  const match = globalThis.VP.match.createMatch({ seed: 7, bots: 3, impostors: 1 });
  const out = [];
  assert.doesNotThrow(() => T.handleEvent(null, match, { type: 'gameOver', winner: 'crew', reason: 'tasks' }, out));
  const over = out.find((m) => m.type === 'gameOver');
  assert.strictEqual(over.replay, null, 'без комнаты реплея нет');
});


test('лимит реплея влезает в одно WebSocket-сообщение', () => {
  const ws = require(path.join(__dirname, '..', 'server', 'ws.js'));
  assert.ok(T.MAX_REPLAY_KB * 1024 + 4096 < ws.MAX_MESSAGE, 'запас на конверт gameOver');
});
