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

const VP = globalThis.VP;
const M = VP.match;
const nav = VP.nav;
nav.build();

const TICK_MS = 1000 / M.TICK_RATE;
const SNAPSHOT_EVERY = 2; // кадров
const MAX_CLIENTS = 10;

let nextClientId = 1;
const clients = new Map(); // conn -> client
const rooms = new Map();   // code -> room

const ADJ = ['ГИПЕР', 'ТИХИЙ', 'ЗЛОЙ', 'НЕМОЙ', 'СТАЛЬНОЙ', 'ПУСТОЙ', 'СКРЫТЫЙ', 'ДРЕВНИЙ', 'СВЕТЛЫЙ', 'ХОЛОДНЫЙ'];
const NOUN = ['ВАКУУМ', 'ГЕЛИОС', 'НЕБУЛА', 'КВАЗАР', 'ПУЛЬСАР', 'ОРБИТА', 'ПРИЗРАК', 'КОМЕТА', 'АСТРА', 'ДРЕЙФ'];

function randomRoomName(rng) {
  const a = ADJ[Math.floor(rng() * ADJ.length)];
  const b = NOUN[Math.floor(rng() * NOUN.length)];
  return a + ' ' + b;
}

function code() {
  const U = VP.util;
  return U.makeRoomCode(U.makeRng((Math.random() * 4294967295) >>> 0));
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
  const name = String((hello && hello.name) || '').trim().slice(0, 14) || 'Гость-' + rng.int(10, 99);
  const client = {
    id: 'u' + (nextClientId++),
    conn,
    name,
    colorId: (hello && hello.colorId) || color.id,
    ready: false,
    room: null,
    lastInput: { mx: 0, my: 0, faceX: 0, faceY: 1 },
    inputSeq: 0,
  };
  return client;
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
  broadcast(room, { type: 'toast', text: client.name + ' присоединился' }, client.id);
  refreshLobby(room);
  return true;
}

function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  room.clients = room.clients.filter((c) => c !== client);
  client.room = null;
  if (room.clients.length === 0) {
    stopRoom(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === client.id) room.hostId = room.clients[0].id;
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

function refreshLobby(room) {
  if (room.state !== 'lobby') return;
  for (const c of room.clients) send(c, lobbyPayload(room, c.id));
}

function startRoom(room) {
  if (room.state !== 'lobby' || room.clients.length === 0) return;
  const seed = (Math.random() * 4294967295) >>> 0;
  // Боты занимают свободные места; реальные игроки затем подменяют их.
  const totalHumans = room.clients.length;
  const playerCount = Math.min(MAX_CLIENTS, Math.max(totalHumans + room.settings.bots, totalHumans));
  const match = M.createMatch({
    seed,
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
  });
  // Роли заново, чтобы люди не «попали» в уже посчитанного саботажника случайно дважды.
  const wanted = Math.max(1, Math.min(room.settings.impostors, Math.floor(match.players.length / 3)));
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
  match.stats.tasksTotal = M.countTasksTotal(match);
  match.humanIds = room.clients.map((c) => c.id);
  room.match = match;
  room.state = 'playing';
  room.startAt = Date.now();
  const impNames = match.players.filter((p) => p.isImpostor).map((p) => p.name);
  for (const c of room.clients) {
    const self = M.getPlayer(match, c.id);
    send(c, {
      type: 'gameStart',
      code: room.code,
      name: room.name,
      youId: c.id,
      youAreImpostor: !!(self && self.isImpostor),
      impostors: self && self.isImpostor ? impNames : [],
      humanCount: room.clients.length,
      match: serializeFullMatch(match, c.id),
      yourTasks: self ? self.tasks.map((t) => ({
        uid: t.uid, point: t.point, room: t.room, x: t.x, y: t.y, type: t.type, name: t.name, done: t.done,
      })) : [],
    });
  }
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

function tickRoom(room) {
  const match = room.match;
  if (!match) return;
  const inputs = {};
  for (const c of room.clients) {
    const p = M.getPlayer(match, c.id);
    if (p && p.alive) inputs[c.id] = c.lastInput;
  }
  M.tick(match, M.DT, inputs);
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
        players: match.players.map((p) => VP.serialize.serializePlayer(p, match, viewer, showAll)),
        sabotage: serializeSabotage(match),
        meeting: serializeMeeting(match, c.id),
        events: filterEventsFor(stateMessages, match, c.id),
      });
    }
  }

  if (match.state === M.STATE.END && !room.endHandled) {
    room.endHandled = true;
    setTimeout(() => {
      if (room.state !== 'playing') return;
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
    }, 9000);
  }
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
      out.push({ type: 'gameOver', toAll: true, winner: ev.winner, reason: ev.reason });
      const impostors = match.players.filter((p) => p.isImpostor).map((p) => ({ id: p.id, name: p.name, alive: p.alive }));
      out.push({ type: 'reveal', toAll: true, impostors, players: match.players.map((p) => ({ id: p.id, name: p.name, role: p.isImpostor ? 'impostor' : 'crew', alive: p.alive })) });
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
    leaveRoom(client);
    clients.delete(conn);
  });
}

function handleMessage(client, msg) {
  switch (msg.type) {
    case 'hello': {
      if (msg.name) client.name = String(msg.name).trim().slice(0, 14) || client.name;
      if (msg.colorId && VP.data.COLORS.some((c) => c.id === msg.colorId)) client.colorId = msg.colorId;
      send(client, { type: 'profile', id: client.id, name: client.name, colorId: client.colorId });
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
        client.name = String(msg.name).trim().slice(0, 14) || client.name;
        if (client.room) refreshLobby(client.room);
      }
      break;
    }
    case 'settings': {
      const room = client.room;
      if (!room || room.hostId !== client.id || room.state !== 'lobby') break;
      if (msg.impostors) room.settings.impostors = Math.max(1, Math.min(2, msg.impostors | 0));
      if (msg.bots != null) room.settings.bots = Math.max(0, Math.min(9, msg.bots | 0));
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
      const text = String(msg.text || '').trim().slice(0, 140);
      if (!text) break;
      room.chat.push({ fromId: client.id, name: client.name, text, at: Date.now() });
      if (room.state === 'lobby') refreshLobby(room);
      else if (room.match && room.match.state === M.STATE.MEETING) {
        const m = room.match.meeting;
        if (m) m.chat.push({ fromId: client.id, text, name: client.name });
      }
      if (room.state !== 'lobby') broadcast(room, { type: 'chat', fromId: client.id, name: client.name, text });
      break;
    }
    case 'input': {
      const room = client.room;
      if (!room || !room.match) break;
      const mx = Number(msg.mx) || 0, my = Number(msg.my) || 0;
      client.lastInput = {
        mx: Math.max(-1, Math.min(1, mx)),
        my: Math.max(-1, Math.min(1, my)),
        faceX: Number(msg.faceX) || 0,
        faceY: Number(msg.faceY) || 0,
      };
      client.inputSeq = msg.seq || 0;
      break;
    }
    case 'action':
      handleAction(client, msg);
      break;
    default:
      break;
  }
}

function handleAction(client, msg) {
  const room = client.room;
  const match = room && room.match;
  if (!match) return;
  const p = M.getPlayer(match, client.id);
  if (!p) return;
  const act = msg.action || {};
  switch (act.type) {
    case 'kill': case 'report': case 'ventEnter': case 'ventExit': case 'ventNext': case 'ventPrev':
    case 'vote': case 'emergency': {
      // Server-side validation: player must be alive
      if (!p.alive && act.type !== 'vote') { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      const res = M.action(match, client.id, act);
      if (!res.ok) send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq });
      break;
    }
    case 'sabotage': {
      // Server-side validation: only impostors can sabotage
      if (!p.alive || !p.isImpostor) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      M.action(match, client.id, act);
      break;
    }
    case 'reactorPad': {
      // Server-side validation: validate pad index
      if (!Number.isInteger(act.index) || act.index < 0 || act.index > 1) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      if (typeof act.holding !== 'boolean') { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      M.action(match, client.id, act);
      break;
    }
    case 'fixLights': {
      // Валидация: только у электрощита и только с решённой мини-игрой.
      const pt = VP.ship.sabotagePoints.lights;
      if (Math.hypot(pt.x - p.body.x, pt.y - p.body.y) < 70 && act.solved) M.action(match, client.id, { type: 'fixLights' });
      break;
    }
    case 'o2Open': {
      if (!p.alive) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      if (typeof act.pointId !== 'string') { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      M.action(match, client.id, act);
      break;
    }
    case 'o2Solve': {
      if (!p.alive) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      if (typeof act.pointId !== 'string' || typeof act.code !== 'string') { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      M.action(match, client.id, act);
      break;
    }
    case 'taskComplete': {
      const t = (p.tasks || []).find((x) => x.uid === act.uid);
      if (!t || t.done) break;
      if (Math.hypot(t.x - p.body.x, t.y - p.body.y) > 60) { send(client, { type: 'taskRejected', uid: act.uid }); break; }
      M.action(match, client.id, { type: 'taskComplete', uid: act.uid });
      send(client, { type: 'taskAccepted', uid: act.uid, tasksDone: M.countTasksDone(match), tasksTotal: M.countTasksTotal(match) });
      break;
    }
    case 'taskProgress': {
      if (!p.alive) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      if (typeof act.uid !== 'string') { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      if (typeof act.progress !== 'number' || act.progress < 0 || act.progress > 1) { send(client, { type: 'actionFailed', action: act.type, reason: msg.reasonSeq }); break; }
      M.action(match, client.id, act);
      break;
    }
    default:
      break;
  }
}

function stats() {
  return { rooms: rooms.size, clients: clients.size };
}

module.exports = {
  onConnection, stats, rooms,
  _test: { startRoom, handleEvent, filterEventsFor },
};
