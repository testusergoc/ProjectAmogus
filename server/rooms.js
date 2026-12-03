/* ============================================================
 *  VOID PROTOCOL — rooms.js
 *  Лобби, поток игры и синхронизация.
 *
 *  Авторитетная модель: сервер держит экземпляр матча и тикает его
 *  60 раз в секунду, рассылая снапшоты. Клиент отправляет только
 *  intents ввода; локально он интерполирует своё положение для
 *  отзывчивости. Прогресс заданий и мини-игры исполняются у клиента,
 *  сервер валидирует близость к точке задания.
 * ============================================================ */
'use strict';
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
require(path.join(SRC, 'core', 'util.js'));
require(path.join(SRC, 'world', 'ship.js'));
require(path.join(SRC, 'world', 'nav.js'));
require(path.join(SRC, 'game', 'data.js'));
require(path.join(SRC, 'game', 'minigames.js'));
require(path.join(SRC, 'game', 'match.js'));
require(path.join(SRC, 'game', 'serialize.js'));
require(path.join(SRC, 'game', 'rank.js'));
require(path.join(SRC, 'game', 'replay.js'));

const VP = globalThis.VP;
const M = VP.match;
const nav = VP.nav;
nav.build();

const TICK_MS = 1000 / M.TICK_RATE;
const SNAPSHOT_EVERY = 2; // кадров
const MAX_CLIENTS = 10;
const ACTION_WINDOW_MS = 5000;
const MAX_ACTIONS_PER_WINDOW = 20;
/** Сколько сервер держит место игрока после обрыва связи. */
const RESUME_GRACE_MS = 30000;
const AUDIT_HISTORY = 50;
/**
 * Лимит реплея в одном сообщении. Клиентский ws-парсер режет сообщения
 * больше 256 КБ, поэтому оставляем запас на конверт gameOver.
 */
const MAX_REPLAY_KB = 200;
const AUDIT_KICK_SCORE = 100;
const AUDIT_WEIGHTS = { rateLimit: 5, badAction: 2, badInput: 1, reject: 1 };
const auditTotals = { violations: 0, kicked: 0, byKind: {} };

let nextClientId = 1;
const clients = new Map(); // conn -> client
const rooms = new Map();   // code -> room
const sessions = new Map(); // resume token -> client

const ADJ = ['ГИПЕР', 'ТИХИЙ', 'ЗЛОЙ', 'НЕМОЙ', 'СТАЛЬНОЙ', 'ПУСТОЙ', 'СКРЫТЫЙ', 'ДРЕВНИЙ', 'СВЕТЛЫЙ', 'ХОЛОДНЫЙ'];
const NOUN = ['ВАКУУМ', 'ГЕЛИОС', 'НЕБУЛА', 'КВАЗАР', 'ПУЛЬСАР', 'ОРБИТА', 'ПРИЗРАК', 'КОМЕТА', 'АСТРА', 'ДРЕЙФ'];

function randomRoomName(rng) {
  const a = ADJ[Math.floor(rng() * ADJ.length)];
  const b = NOUN[Math.floor(rng() * NOUN.length)];
  return a + ' ' + b;
}

function cleanName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/<[^>]*>/g, '')
    .replace(/[<>\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 14);
}

function code() {
  const U = VP.util;
  return U.makeRoomCode(U.makeRng((Math.random() * 4294967295) >>> 0));
}

function recordAudit(client, kind, detail) {
  if (!client) return;
  const a = client.audit || (client.audit = { score: 0, history: [] });
  a.score += AUDIT_WEIGHTS[kind] || 1;
  a.history.push({ at: Date.now(), kind, detail: String(detail || '').slice(0, 80) });
  if (a.history.length > AUDIT_HISTORY) a.history.shift();
  auditTotals.violations++;
  auditTotals.byKind[kind] = (auditTotals.byKind[kind] || 0) + 1;
  if (a.score >= AUDIT_KICK_SCORE && !client.kicked) {
    client.kicked = true;
    auditTotals.kicked++;
    if (client.conn && typeof client.conn.close === 'function') client.conn.close();
  }
}

function send(client, msg) {
  if (!client || !client.conn || client.conn.closed) return;
  client.conn.send(JSON.stringify(msg));
}

function broadcast(room, msg, exceptId) {
  for (const c of room.clients) {
    if (c.id === exceptId) continue;
    send(c, msg);
  }
}

function lobbyPayload(room, toId) {
  return {
    type: 'lobby',
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    state: room.state,
    settings: {
      impostors: room.settings.impostors,
      maxPlayers: MAX_CLIENTS,
      bots: room.settings.bots,
    },
    players: room.clients.map((c) => ({
      id: c.id,
      name: c.name,
      colorId: c.colorId,
      ready: c.ready,
      bot: false,
      local: c.id === toId,
      self: c.id === toId,
    })),
    chat: room.chat.slice(-30),
    startAt: room.startAt,
  };
}

function makeClient(conn, hello) {
  const U = VP.util;
  const rng = U.makeRng((Math.random() * 4294967295) >>> 0);
  const color = VP.data.COLORS[Math.floor(rng() * VP.data.COLORS.length)];
  const name = cleanName(hello && hello.name) || 'Гость-' + rng.int(10, 99);
  const client = {
    id: 'u' + (nextClientId++),
    token: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9),
    conn,
    name,
    colorId: (hello && hello.colorId) || color.id,
    ready: false,
    room: null,
    lastInput: { mx: 0, my: 0, faceX: 0, faceY: 1 },
    inputSeq: 0,
    disconnected: false,
    resumeTimer: null,
    audit: { score: 0, history: [] },
    kicked: false,
    // Прогресс присылает клиент: сервер хранит его только для этого
    // соединения и не даёт очкам влиять на авторитетную логику матча.
    xp: 0,
    games: 0,
    wins: 0,
    skin: 'plain',
  };
  return client;
}

function dropSession(client) {
  if (client && sessions.get(client.token) === client) sessions.delete(client.token);
}

function sendSession(client) {
  if (!client.room) return;
  send(client, {
    type: 'session',
    token: client.token,
    roomCode: client.room.code,
    playerId: client.id,
    // Профиль переживает переподключение: клиент не теряет очки в лобби.
    name: client.name,
    colorId: client.colorId,
    level: VP.rank.levelForXp(client.xp || 0),
    xp: client.xp || 0,
    skin: client.skin || 'plain',
  });
}

/* =========================================================
 *  Валидация клиентского ввода
 * ========================================================= */

/**
 * Конечное число в диапазоне. `Number(x) || 0` не годится: Infinity
 * остаётся Infinity (он truthy), поэтому проверка `isFinite` обязательна.
 */
function finiteIn(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

/** Вектор взгляда: конечные числа, зажатые по модулю в [-1, 1]. */
function cleanAxis(value) {
  return finiteIn(value, -1, 1, 0);
}

const CHAT_WINDOW = 30;        // сколько строк истории хранит и отдаёт комната
const CHAT_BURST = 5;          // запас токенов на всплеск
const CHAT_PER_SECOND = 2;     // устойчивая скорость после всплеска

/**
 * Токен-бакет на клиента: без него цикл `send({type:'chat'})` держит
 * event loop и память процесса занятыми бесконечно.
 */
function takeChatToken(client, now) {
  const t = now == null ? Date.now() : now;
  const bucket = client.chatBucket || (client.chatBucket = { tokens: CHAT_BURST, at: t });
  const elapsed = Math.max(0, t - bucket.at) / 1000;
  bucket.tokens = Math.min(CHAT_BURST, bucket.tokens + elapsed * CHAT_PER_SECOND);
  bucket.at = t;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/** История чата хранится скользящим окном, а не всем, что прислали. */
function pushChat(list, entry) {
  list.push(entry);
  if (list.length > CHAT_WINDOW) list.splice(0, list.length - CHAT_WINDOW);
  return list;
}

/* =========================================================
 *  Комнаты
 * ========================================================= */
function createRoom(hostClient, opts) {
  let c = code();
  let guard = 0;
  while (rooms.has(c) && guard++ < 50) c = code();
  const U = VP.util;
  const room = {
    code: c,
    name: randomRoomName(U.makeRng(U.hashString(c + Date.now()))),
    hostId: hostClient.id,
    clients: [],
    chat: [],
    state: 'lobby',
    settings: { impostors: 1, bots: 6 },
    match: null,
    tickHandle: null,
    snapshotFrame: 0,
    startAt: 0,
    private: !!(opts && opts.private),
  };
  rooms.set(c, room);
  return room;
}

function joinRoom(client, room) {
  if (room.clients.length >= MAX_CLIENTS) {
    send(client, { type: 'error', message: 'Комната заполнена (10 игроков).' });
    return false;
  }
  client.room = room;
  room.clients.push(client);
  if (!room.hostId || !room.clients.find((c) => c.id === room.hostId)) room.hostId = client.id;
  sessions.set(client.token, client);
  broadcast(room, { type: 'toast', text: client.name + ' присоединился' }, client.id);
  refreshLobby(room);
  sendSession(client);
  return true;
}

function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  if (client.resumeTimer) { clearTimeout(client.resumeTimer); client.resumeTimer = null; }
  dropSession(client);
  room.clients = room.clients.filter((c) => c !== client);
  client.room = null;
  client.disconnected = false;
  if (room.clients.length === 0) {
    stopRoom(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === client.id) {
    const next = room.clients.find((c) => !c.disconnected) || room.clients[0];
    room.hostId = next.id;
  }
  if (room.match) {
    // Вышедший игрок «выпадает»: помечаем мёртвым и продолжаем.
    const p = M.getPlayer(room.match, client.id);
    if (p && p.alive) {
      p.alive = false;
      p.corpseX = p.body.x; p.corpseY = p.body.y;
      p.disconnected = true;
      room.match.events.push({ type: 'disconnect', playerId: client.id });
    }
  }
  broadcast(room, { type: 'toast', text: client.name + ' покинул игру' });
  refreshLobby(room);
}

/**
 * Обрыв связи не выкидывает из матча сразу: держим место RESUME_GRACE_MS,
 * чтобы клиент успел переподключиться и получить полный снапшот.
 */
function disconnectClient(client) {
  const room = client.room;
  if (!room) return;
  client.disconnected = true;
  client.conn = null;
  client.lastInput = { mx: 0, my: 0, faceX: 0, faceY: 1 };
  if (room.match) {
    const p = M.getPlayer(room.match, client.id);
    if (p) p.disconnected = true;
  }
  if (client.resumeTimer) clearTimeout(client.resumeTimer);
  client.resumeTimer = setTimeout(() => {
    client.resumeTimer = null;
    if (client.room) leaveRoom(client);
    else dropSession(client);
  }, RESUME_GRACE_MS);
  broadcast(room, { type: 'toast', text: client.name + ' переподключается' });
}

/** Пересадить старую сессию на новое соединение и вернуть полный матч. */
function resumeClient(client, token) {
  const old = sessions.get(String(token || ''));
  if (!old || !old.room) return false;
  const room = old.room;
  const idx = room.clients.indexOf(old);
  if (idx < 0) return false;
  if (client.room) leaveRoom(client);
  // Старое соединение могло ещё не получить close (гонка при реконнекте).
  if (old.conn && !old.conn.closed && typeof old.conn.close === 'function') old.conn.close();
  if (old.resumeTimer) { clearTimeout(old.resumeTimer); old.resumeTimer = null; }
  room.clients[idx] = client;
  client.id = old.id;
  client.name = old.name;
  client.colorId = old.colorId;
  client.ready = old.ready;
  client.token = old.token;
  client.actionTimes = old.actionTimes;
  client.lastInput = old.lastInput;
  client.chatBucket = old.chatBucket;
  client.room = room;
  client.disconnected = false;
  old.room = null;
  old.conn = null;
  old.disconnected = true;
  sessions.set(client.token, client);
  if (room.match) {
    const p = M.getPlayer(room.match, client.id);
    if (p) p.disconnected = false;
    sendGameStart(room, client, true);
  } else {
    refreshLobby(room);
  }
  sendSession(client);
  send(client, { type: 'resumed', code: room.code });
  return true;
}

function refreshLobby(room) {
  if (room.state !== 'lobby') return;
  for (const c of room.clients) send(c, lobbyPayload(room, c.id));
}

function maxImpostors(playerCount) {
  return playerCount >= 5 ? 2 : 1;
}

function gameStartPayload(room, client, resumed) {
  const match = room.match;
  const self = M.getPlayer(match, client.id);
  const impNames = match.players.filter((p) => p.isImpostor).map((p) => p.name);
  return {
    type: 'gameStart',
    code: room.code,
    name: room.name,
    youId: client.id,
    youAreImpostor: !!(self && self.isImpostor),
    impostors: self && self.isImpostor ? impNames : [],
    humanCount: room.clients.filter((c) => !c.disconnected).length,
    resumed: !!resumed,
    match: serializeFullMatch(match, client.id),
    yourTasks: self ? self.tasks.map((t) => ({
      uid: t.uid, point: t.point, room: t.room, x: t.x, y: t.y, type: t.type, name: t.name, done: t.done,
    })) : [],
  };
}

function sendGameStart(room, client, resumed) {
  send(client, gameStartPayload(room, client, resumed));
}

function startRoom(room) {
  if (room.state !== 'lobby' || room.clients.length === 0) return;
  const seed = (Math.random() * 4294967295) >>> 0;
  // Боты занимают свободные места; реальные игроки затем подменяют их.
  const totalHumans = room.clients.length;
  const playerCount = Math.min(MAX_CLIENTS, Math.max(totalHumans + room.settings.bots, totalHumans));
  const match = M.createMatch({
    seed,
    // createMatch добавляет ровно bots игроков; людей потом сажаем на их места.
    bots: playerCount,
    impostors: room.settings.impostors,
    localId: null,          // людей подключаем отдельно
    playerName: 'Гость',
  });
  // Реальные игроки занимают места ботов (имя + цвет).
  const botsList = match.players.filter((p) => p.bot);
  room.clients.forEach((c, i) => {
    const slot = botsList[i];
    if (!slot) return;
    slot.id = c.id;
    slot.bot = false;
    slot.local = c.id === room.hostId;
    slot.name = c.name;
    const col = VP.data.COLORS.find((x) => x.id === c.colorId);
    if (col) applyColor(slot, col, match);
    // Надетый скин приходит от клиента и уже провалидирован в hello.
    const skin = VP.rank.findSkin(c.skin);
    slot.hat = skin ? skin.hat : 0;
  });
  // Роли заново, чтобы люди не «попали» в уже посчитанного саботажника случайно дважды.
  // Инвариант: саботажников от 1 до n-1. Без верхней границы комната из
  // одного человека получала роль импостера единственному игроку.
  const n = match.players.length;
  const wanted = n >= 2
    ? Math.max(1, Math.min(room.settings.impostors, maxImpostors(n), n - 1))
    : 0;
  const pool = VP.util.makeRng(seed ^ 0xabcdef);
  for (const p of match.players) p.isImpostor = false;
  const shuffled = pool.shuffle(match.players.slice());
  for (let i = 0; i < wanted; i++) shuffled[i].isImpostor = true;
  match.impostorIds = [];
  for (const p of match.players) {
    p.role = p.isImpostor ? VP.data.ROLE.IMPOSTOR : VP.data.ROLE.CREW;
    if (p.isImpostor) { match.impostorIds.push(p.id); p.tasks = []; }
    else if (!p.tasks || p.tasks.length === 0) {
      const points = pool.shuffle(VP.ship.taskPoints.slice()).slice(0, VP.data.BALANCE.taskCount);
      p.tasks = points.map((pt, i) => ({
        uid: pt.id + '-' + i, point: pt.id, room: pt.room, x: pt.x, y: pt.y,
        type: pt.type, name: pt.name, done: false, progress: 0,
      }));
    }
  }
  // createMatch уже выдал инженера, но роли пересобраны вручную выше.
  // Без повторной выдачи онлайн-игра оставалась без инженера.
  match.engineerIds = [];
  const crewPool = match.players.filter((p) => !p.isImpostor);
  if (crewPool.length >= 3 && !room.settings.noEngineer) {
    const eng = crewPool[0];
    eng.role = VP.data.ROLE.ENGINEER;
    match.engineerIds = [eng.id];
  }
  // Сторож: второй уникальной роли нужен «запас» простых членов экипажа.
  match.watchIds = [];
  const watchPool = crewPool.filter((p) => p.role === VP.data.ROLE.CREW);
  if (crewPool.length >= 4 && watchPool.length >= 2 && !room.settings.noWatch) {
    const w = watchPool[0];
    w.role = VP.data.ROLE.WATCH;
    w.watchCharge = VP.data.BALANCE.watchChargeMax;
    w.watchRoom = VP.data.BALANCE.watchRoom;
    match.watchIds = [w.id];
  }
  match.stats.tasksTotal = M.countTasksTotal(match);
  match.humanIds = room.clients.map((c) => c.id);
  // Сервер пишет реплей авторитетно: у клиентов полного кадра нет.
  room.replay = VP.replay.createRecorder(match);
  for (const c of room.clients) c.actionTimes = [];
  room.match = match;
  room.state = 'playing';
  room.startAt = Date.now();
  const impNames = match.players.filter((p) => p.isImpostor).map((p) => p.name);
  for (const c of room.clients) sendGameStart(room, c, false);
  room.tickHandle = setInterval(() => tickRoom(room), TICK_MS);
  console.log(`[room ${room.code}] старт: ${match.players.length} игроков (людей: ${room.clients.length}), саботажники: ${impNames.join(', ')}`);
}

function applyColor(player, color, match) {
  player.colorId = color.id;
  player.hex = color.hex;
  player.hexDark = color.dark;
  player.hexLight = color.light;
}

function serializeFullMatch(match, viewerId) {
  return VP.serialize.buildSnapshot(match, viewerId);
}

function serializeSabotage(match) { return VP.serialize.serializeSabotage(match); }
function serializeMeeting(match, viewerId) { return VP.serialize.serializeMeeting(match, viewerId); }

function filterEventsFor(events, match, viewerId) {
  const viewer = viewerId ? M.getPlayer(match, viewerId) : null;
  return events.filter((m) => m.toAll || (m.toId && m.toId === viewerId) || (m.toImpostors && viewer && viewer.isImpostor));
}

/** Максимум тиков за один вызов: защита от «догоняющей» смерти event loop. */
const MAX_CATCHUP_STEPS = 4;
/** Отставание больше этого считаем потерей времени, а не работой. */
const MAX_LAG_SECONDS = 2;

/**
 * Сколько шагов ядра нужно сделать, чтобы догнать реальное время.
 * Возвращает { steps, lagSeconds }.
 */
function catchupPlan(room, now) {
  const nowMs = now == null ? Date.now() : now;
  const last = room.lastTickAt || nowMs;
  const lagSeconds = Math.max(0, (nowMs - last) / 1000);
  const steps = Math.min(MAX_CATCHUP_STEPS, Math.floor(lagSeconds / M.DT));
  return { steps, lagSeconds };
}

function tickRoom(room, now) {
  const match = room.match;
  if (!match) return;
  // Все люди вышли: держать таймер и доигрывать матч с ботами некому.
  // Раньше комната крутилась все 10 минут раунда вхолостую, а затем
  // finishRound отдавал «результат» в пустое лобби.
  if (room.clients.length === 0) {
    stopRoom(room);
    rooms.delete(room.code);
    return;
  }
  const nowMs = now == null ? Date.now() : now;
  // План считаем ДО перезаписи lastTickAt, иначе отставание всегда 0.
  const plan = catchupPlan(room, nowMs);
  room.lastTickAt = nowMs;
  const inputs = {};
  for (const c of room.clients) {
    const p = M.getPlayer(match, c.id);
    // Мёртвые тоже двигаются — призраками. Раньше их ввод отбрасывался,
    // и после смерти игрок до конца матча смотрел на неподвижную картинку.
    if (p) inputs[c.id] = c.lastInput;
  }
  // Ядро считает время тиками. Если event loop просел, тикать один раз
  // недостаточно: таймер раунда растянется вместе с задержкой. Догоняем
  // ограниченным числом шагов, а совсем большое отставание (пауза, отладка,
  // SIGSTOP) честно сдвигает часы матча, чтобы таймеры шли по реальному
  // времени, а не по счётчику кадров.
  const steps = Math.max(1, plan.steps);
  for (let i = 0; i < steps; i++) {
    M.tick(match, M.DT, inputs);
    if (room.replay) VP.replay.record(room.replay, match);
  }
  if (plan.lagSeconds > MAX_LAG_SECONDS) {
    const lost = plan.lagSeconds - steps * M.DT;
    match.time += lost;
    match.roundTimer = Math.max(0, match.roundTimer - lost);
    for (const p of match.players) {
      p.killReadyAt = Math.max(p.killReadyAt, match.time);
      p.ventCooldownUntil = Math.max(p.ventCooldownUntil, match.time);
      p.sabotageReadyAt = Math.max(p.sabotageReadyAt, match.time);
    }
  }
  room.snapshotFrame++;
  const events = match.events.splice(0, match.events.length);
  const stateMessages = [];

  // Превращаем события ядра в сообщения клиентам (с учётом приватности).
  for (const ev of events) {
    handleEvent(room, match, ev, stateMessages);
  }

  if (room.snapshotFrame % SNAPSHOT_EVERY === 0 || events.length) {
    for (const c of room.clients) {
      const viewer = M.getPlayer(match, c.id);
      const showAll = !!(viewer && viewer.isImpostor);
      send(c, {
        type: 'snap',
        t: Math.round(match.time * 100) / 100,
        state: match.state,
        roundTimer: Math.round(match.roundTimer * 10) / 10,
        tasksDone: M.countTasksDone(match),
        tasksTotal: M.countTasksTotal(match),
        result: match.result ? { winner: match.result.winner, reason: match.result.reason } : null,
        players: match.players.map((p) => VP.serialize.serializePlayer(p, match, viewer, showAll)),
        sabotage: serializeSabotage(match),
        meeting: serializeMeeting(match, c.id),
        events: filterEventsFor(stateMessages, match, c.id),
      });
    }
  }

  if (match.state === M.STATE.END && !room.endHandled) {
    room.endHandled = true;
    finishRound(room, match, 9000);
  }
}

/**
 * Завершает раунд и возвращает комнату в лобби, чтобы можно было играть снова.
 * delay вынесен параметром: в тестах его можно сделать нулевым.
 */
function finishRound(room, match, delay) {
  setTimeout(() => {
    if (room.state !== 'playing') return;
    // Без этой строки комната оставалась в 'playing': лобби рассылалось,
    // но startRoom() молча выходил, и второй раунд был невозможен.
    room.state = 'lobby';
    room.endHandled = false;
    for (const p of match.players) {
      if (p.bot) continue;
      const cl = room.clients.find((c) => c.id === p.id);
      if (cl) cl.ready = false;
    }
    if (room.tickHandle) { clearInterval(room.tickHandle); room.tickHandle = null; }
    room.match = null;
    refreshLobby(room);
    broadcast(room, { type: 'backToLobby' });
  }, delay == null ? 9000 : delay);
}

function handleEvent(room, match, ev, out) {
  switch (ev.type) {
    case 'matchStart':
    case 'roundStart':
      break;
    case 'kill': {
      // Убийцу не раскрываем: клиентам нужны только тело и место.
      out.push({ type: 'kill', toAll: true, victimId: ev.victimId, x: ev.x, y: ev.y });
      out.push({ type: 'sound', toAll: true, sound: 'kill' });
      // Жертве — отдельный сигнал: её камера переходит в режим призрака,
      // а из общего kill она своего персонажа не выделит.
      out.push({ type: 'selfKilled', toId: ev.victimId, x: ev.x, y: ev.y });
      break;
    }
    case 'report': {
      const victim = ev.victimId ? M.getPlayer(match, ev.victimId) : null;
      out.push({ type: 'meeting', toAll: true, kind: 'report', starterId: ev.byId, victimName: victim ? victim.name : null, victimId: ev.victimId, meeting: serializeMeeting(match) });
      break;
    }
    case 'meetingStart':
      out.push({ type: 'meetingState', toAll: true, meeting: serializeMeeting(match) });
      break;
    case 'emergency':
      out.push({ type: 'meeting', toAll: true, kind: 'emergency', starterId: ev.playerId, meeting: serializeMeeting(match) });
      break;
    case 'vote': {
      const m = match && match.meeting;
      out.push({
        type: 'voteCast', toAll: true,
        votedCount: m ? m.votedCount : 0,
        tally: m ? VP.serialize.tallyVotes(m.votes) : {},
      });
      break;
    }
    case 'votingStart':
      out.push({ type: 'votingStart', toAll: true, meeting: serializeMeeting(match) });
      break;
    case 'voteResult': {
      out.push({ type: 'voteResult', toAll: true, tally: ev.tally, skip: ev.skip, ejected: ev.ejected });
      const ej = ev.ejected ? M.getPlayer(match, ev.ejected) : null;
      out.push({ type: 'revealEject', toAll: true, wasImpostor: !!(ej && ej.isImpostor), name: ej ? ej.name : null, colorId: ej ? ej.colorId : null });
      break;
    }
    case 'eject':
      break;
    case 'state': {
      if (ev.state === M.STATE.MEETING) {
        out.push({ type: 'meetingState', toAll: true, meeting: serializeMeeting(match) });
      }
      break;
    }
    case 'sabotage':
      out.push({ type: 'sabotage', toAll: true, kind: ev.kind });
      out.push({ type: 'sound', toAll: true, sound: 'alarm' });
      break;
    case 'sabotageFixed':
      out.push({ type: 'sabotageFixed', toAll: true, kind: ev.kind });
      break;
    case 'o2Open':
      out.push({ type: 'o2Open', toId: ev.playerId, pointId: ev.pointId, code: ev.code });
      break;
    case 'o2Fixed':
      out.push({ type: 'o2Fixed', toAll: true, playerId: ev.playerId, pointId: ev.pointId });
      out.push({ type: 'sound', toAll: true, sound: 'task' });
      break;
    case 'taskDone': {
      out.push({ type: 'taskDone', toId: ev.playerId, uid: ev.uid, room: ev.room });
      out.push({ type: 'sound', toAll: true, sound: 'task' });
      break;
    }
    case 'vent':
      // Вентиляция — приватность саботажника: звук слышат только свои.
      out.push({ type: 'vent', toImpostors: true, enter: ev.enter });
      break;
    case 'gameOver': {
      const impostors = match.players.filter((p) => p.isImpostor).map((p) => ({ id: p.id, name: p.name, alive: p.alive }));
      // reveal раньше gameOver: клиент успевает сохранить роли до показа экрана.
      out.push({ type: 'reveal', toAll: true, impostors, players: match.players.map((p) => ({ id: p.id, name: p.name, colorId: p.colorId, role: p.isImpostor ? 'impostor' : 'crew', alive: p.alive })) });
      // Статистика для рангов: клиент считает очки сам, но факты берёт отсюда.
      const rank = {};
      for (const p of match.players) {
        const st = VP.rank.statsFromMatch(match, p.id);
        if (st) rank[p.id] = st;
      }
      // Реплей: только для людей этой комнаты и только если он уложился в лимит.
      let replay = null;
      // room может быть null: handleEvent вызывают и без комнаты (тесты, отладка).
      if (room && room.replay) {
        VP.replay.finish(room.replay, match);
        if (VP.replay.sizeKb(room.replay) <= MAX_REPLAY_KB) replay = room.replay;
        room.replay = null;
      }
      out.push({ type: 'gameOver', toAll: true, winner: ev.winner, reason: ev.reason, rank, replay });
      break;
    }
    case 'disconnect':
      out.push({ type: 'disconnect', toAll: true, playerId: ev.playerId });
      break;
    default:
      break;
  }
}

function stopRoom(room) {
  if (room.tickHandle) { clearInterval(room.tickHandle); room.tickHandle = null; }
  room.replay = null;
  room.match = null;
  room.state = 'lobby';
}

/* =========================================================
 *  Обработчик подключений
 * ========================================================= */
function onConnection(conn) {
  const client = makeClient(conn, null);
  clients.set(conn, client);
  client.conn = conn;

  send(client, { type: 'hello', id: client.id, version: 1 });

  conn.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg || typeof msg.type !== 'string') return;
    handleMessage(client, msg);
  });

  conn.on('close', () => {
    if (client.room) disconnectClient(client);
    else dropSession(client);
    clients.delete(conn);
  });
}

function handleMessage(client, msg) {
  switch (msg.type) {
    case 'hello': {
      if (msg.name) client.name = cleanName(msg.name) || client.name;
      if (msg.colorId && VP.data.COLORS.some((c) => c.id === msg.colorId)) client.colorId = msg.colorId;
      // Прогресс валидируем тем же sanitizeProfile, что и локальный профиль:
      // отрицательные очки и чужой скин от подделанного клиента не пройдут.
      if (msg.rank && typeof msg.rank === 'object') {
        const r = VP.rank.sanitizeProfile(Object.assign({}, msg.rank, {
          name: client.name, colorId: client.colorId,
        }));
        client.xp = r.xp; client.games = r.games; client.wins = r.wins; client.skin = r.skin;
      }
      send(client, {
        type: 'profile', id: client.id, name: client.name, colorId: client.colorId,
        level: VP.rank.levelForXp(client.xp),
        rankName: VP.rank.rankName(VP.rank.levelForXp(client.xp)),
        xp: client.xp, games: client.games, wins: client.wins, skin: client.skin,
      });
      break;
    }
    case 'create': {
      if (client.room) leaveRoom(client);
      const room = createRoom(client, msg);
      joinRoom(client, room);
      console.log(`[room ${room.code}] создана (${room.name})`);
      break;
    }
    case 'join': {
      const c = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(c);
      if (!room) { send(client, { type: 'error', message: 'Комната ' + (c || '—') + ' не найдена.' }); break; }
      if (room.state !== 'lobby') { send(client, { type: 'error', message: 'Игра уже идёт. Попробуйте позже.' }); break; }
      if (client.room) leaveRoom(client);
      joinRoom(client, room);
      break;
    }
    case 'resume': {
      if (!resumeClient(client, msg.token)) send(client, { type: 'resumeFailed' });
      break;
    }
    case 'leave':
      leaveRoom(client);
      send(client, { type: 'left' });
      break;
    case 'color': {
      if (msg.colorId && VP.data.COLORS.some((c) => c.id === msg.colorId)) {
        client.colorId = msg.colorId;
        if (client.room) refreshLobby(client.room);
      }
      break;
    }
    case 'name': {
      if (msg.name) {
        client.name = cleanName(msg.name) || client.name;
        if (client.room) refreshLobby(client.room);
      }
      break;
    }
    case 'settings': {
      const room = client.room;
      if (!room || room.hostId !== client.id || room.state !== 'lobby') break;
      if (msg.bots != null) room.settings.bots = Math.max(0, Math.min(9, msg.bots | 0));
      const maxImp = maxImpostors(room.clients.length + room.settings.bots);
      if (msg.impostors) room.settings.impostors = Math.max(1, Math.min(maxImp, msg.impostors | 0));
      else room.settings.impostors = Math.max(1, Math.min(maxImp, room.settings.impostors));
      refreshLobby(room);
      break;
    }
    case 'start': {
      const room = client.room;
      if (!room || room.hostId !== client.id || room.state !== 'lobby') break;
      startRoom(room);
      break;
    }
    case 'chat': {
      const room = client.room;
      if (!room) break;
      const speaker = room.match ? M.getPlayer(room.match, client.id) : null;
      // Мёртвые не должны подсказывать живым во время матча.
      if (room.match && (!speaker || !speaker.alive)) break;
      const text = String(msg.text || '').trim().slice(0, 140);
      if (!text) break;
      // Флуд отбрасываем молча: клиенту нечего чинить, а сервер не тонет.
      if (!takeChatToken(client)) break;
      pushChat(room.chat, { fromId: client.id, name: client.name, text, at: Date.now() });
      if (room.state === 'lobby') refreshLobby(room);
      else if (room.match && room.match.state === M.STATE.MEETING) {
        const m = room.match.meeting;
        if (m) pushChat(m.chat, { fromId: client.id, text, name: client.name });
      }
      if (room.state !== 'lobby') broadcast(room, { type: 'chat', fromId: client.id, name: client.name, text });
      break;
    }
    case 'input': {
      const room = client.room;
      if (!room || !room.match) break;
      for (const k of ['mx', 'my', 'faceX', 'faceY']) {
        if (msg[k] != null && !Number.isFinite(Number(msg[k]))) recordAudit(client, 'badInput', k);
      }
      // Раньше mx/my зажимались, а faceX/faceY — нет: Infinity проходил
      // в снапшот, оттуда в рендер и ломал картинку всем в комнате.
      client.lastInput = {
        mx: cleanAxis(msg.mx),
        my: cleanAxis(msg.my),
        faceX: cleanAxis(msg.faceX),
        faceY: finiteIn(msg.faceY, -1, 1, 1),
      };
      client.inputSeq = finiteIn(msg.seq, 0, Number.MAX_SAFE_INTEGER, client.inputSeq);
      break;
    }
    case 'action':
      handleAction(client, msg);
      break;
    default:
      break;
  }
}

function rejectAction(client, act, msg) {
  recordAudit(client, 'reject', act && act.type);
  send(client, { type: 'actionFailed', action: act.type, reason: msg && msg.reasonSeq });
}

/** Токен-бакет действий: не даёт одному клиенту забить сервер. */
function allowAction(client, now) {
  const t = now == null ? Date.now() : now;
  const recent = (client.actionTimes || []).filter((ts) => t - ts < ACTION_WINDOW_MS);
  if (recent.length >= MAX_ACTIONS_PER_WINDOW) {
    client.actionTimes = recent;
    return false;
  }
  recent.push(t);
  client.actionTimes = recent;
  return true;
}

function actType(msg) {
  return msg && msg.action && typeof msg.action.type === 'string' ? msg.action.type : 'unknown';
}

function handleAction(client, msg) {
  const room = client.room;
  const match = room && room.match;
  if (!match) return;
  const p = M.getPlayer(match, client.id);
  if (!p) return;
  if (!allowAction(client)) {
    recordAudit(client, 'rateLimit', actType(msg));
    send(client, { type: 'actionRateLimited', action: 'rateLimit' });
    return;
  }
  const act = msg.action;
  if (!act || typeof act !== 'object' || Array.isArray(act)) {
    recordAudit(client, 'badAction', 'shape');
    send(client, { type: 'actionFailed', action: 'unknown' });
    return;
  }
  switch (act.type) {
    case 'kill': case 'report': case 'ventEnter': case 'ventExit': case 'ventNext': case 'ventPrev':
    case 'vote': case 'emergency': {
      if (!p.alive && act.type !== 'vote') { rejectAction(client, act, msg); break; }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'sabotage': {
      if (!p.alive || !p.isImpostor) { rejectAction(client, act, msg); break; }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'reactorPad': {
      if (!Number.isInteger(act.index) || act.index < 0 || act.index > 1 || typeof act.holding !== 'boolean') {
        rejectAction(client, act, msg);
        break;
      }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'watch': {
      // Камеру может включать только сторож; комната — существующая.
      if (!p.alive || !M.isWatch(p)) { rejectAction(client, act, msg); break; }
      const roomId = typeof act.room === 'string' ? act.room : null;
      if (act.on && roomId && !VP.ship.roomById(roomId)) { rejectAction(client, act, msg); break; }
      const res = M.action(match, client.id, { type: 'watch', on: !!act.on, room: roomId });
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'fixComms': {
      if (!p.alive) { rejectAction(client, act, msg); break; }
      const res = M.action(match, client.id, { type: 'fixComms' });
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'fixLights': {
      // Валидация: обычный член экипажа — только у электрощита, инженер — издалека.
      const pt = VP.ship.sabotagePoints.lights;
      const far = Math.hypot(pt.x - p.body.x, pt.y - p.body.y) >= 70;
      if ((!M.isEngineer(p) && far) || !act.solved) {
        send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq });
        break;
      }
      const res = M.action(match, client.id, { type: 'fixLights' });
      if (!res.ok) send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq });
      break;
    }
    case 'o2Open': {
      if (!p.alive || typeof act.pointId !== 'string') { rejectAction(client, act, msg); break; }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'o2Solve': {
      if (!p.alive || typeof act.pointId !== 'string' || typeof act.code !== 'string') {
        rejectAction(client, act, msg);
        break;
      }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    case 'taskComplete': {
      const t = (p.tasks || []).find((x) => x.uid === act.uid);
      if (!t || t.done) break;
      const range = VP.data.BALANCE.taskDistance * 1.35;
      if (Math.hypot(t.x - p.body.x, t.y - p.body.y) > range) { send(client, { type: 'taskRejected', uid: act.uid }); break; }
      // Ядро тоже валидирует задание (дистанция, состояние матча, живость):
      // без проверки res.ok клиент получал taskAccepted на отказ.
      const res = M.action(match, client.id, { type: 'taskComplete', uid: act.uid });
      if (!res.ok) { send(client, { type: 'taskRejected', uid: act.uid }); break; }
      send(client, { type: 'taskAccepted', uid: act.uid, tasksDone: M.countTasksDone(match), tasksTotal: M.countTasksTotal(match) });
      break;
    }
    case 'taskProgress': {
      if (!p.alive || typeof act.uid !== 'string'
        || typeof act.progress !== 'number' || !Number.isFinite(act.progress)
        || act.progress < 0 || act.progress > 1) {
        rejectAction(client, act, msg);
        break;
      }
      const res = M.action(match, client.id, act);
      if (!res.ok) rejectAction(client, act, msg);
      break;
    }
    default:
      break;
  }
}

function stats() {
  return {
    rooms: rooms.size,
    clients: clients.size,
    audit: {
      violations: auditTotals.violations,
      kicked: auditTotals.kicked,
      byKind: Object.assign({}, auditTotals.byKind),
    },
  };
}

module.exports = {
  onConnection, stats, rooms,
  _test: { startRoom, tickRoom, handleMessage, handleEvent, filterEventsFor, finishRound, disconnectClient, leaveRoom, MAX_REPLAY_KB },
};
