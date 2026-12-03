'use strict';
const test = require('node:test');
const assert = require('node:assert');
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
const VP = globalThis.VP;
const M = VP.match;
VP.nav.build();

const make = (seed) => M.createMatch({ seed: seed || 1, bots: 7, impostors: 1 });
// Хелперы для новых тестов: создаём матч с локальным игроком и сразу в игру.
const makeMatch = (opts) => M.createMatch(Object.assign({ localId: 'me' }, opts));
const STATE_PLAY = () => M.STATE.PLAY;
const play = (match, seconds) => {
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps && match.state !== M.STATE.END; i++) {
    M.tick(match, M.DT, {});
    match.events.length = 0;
  }
  return match;
};

test('создание матча: 7 игроков, 1 саботажник, задания у экипажа', () => {
  const m = make(11);
  assert.strictEqual(m.players.length, 7);
  const imps = m.players.filter((p) => p.isImpostor);
  assert.strictEqual(imps.length, 1);
  for (const p of m.players) {
    if (p.isImpostor) assert.strictEqual(p.tasks.length, 0);
    else assert.strictEqual(p.tasks.length, VP.data.BALANCE.taskCount);
  }
  assert.ok(m.stats.tasksTotal > 0);
});

test('все игроки стартуют на проходимом полу', () => {
  const m = make(12);
  for (const p of m.players) {
    assert.ok(VP.ship.isFree(p.body.x, p.body.y, 8), p.name + ' в стене: ' + p.body.x + ',' + p.body.y);
  }
});

test('интро переходит в игру', () => {
  const m = make(13);
  play(m, 3);
  assert.strictEqual(m.state, M.STATE.PLAY);
});

test('убийство: саботажник убивает жертву вблизи, кулдаун работает', () => {
  const m = play(make(14), 3);
  // Боты-саботажники могли устроить собрание прямо на старте — разводим его.
  if (m.state === M.STATE.MEETING) {
    m.meeting.phase = 'vote';
    m.meeting.timeLeft = 0;
    M.resolveVotes(m);
    m.ejection.timer = 0.01;
    play(m, 0.2);
  }
  assert.strictEqual(m.state, M.STATE.PLAY);
  const imp = m.players.find((p) => p.isImpostor);
  const victim = m.players.find((p) => !p.isImpostor);
  victim.body.x = imp.body.x + 10;
  victim.body.y = imp.body.y;
  imp.killReadyAt = 0;
  const ok = M.action(m, imp.id, { type: 'kill' });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(victim.alive, false);
  // второй раз сразу — нельзя
  const victim2 = m.players.find((p) => !p.isImpostor && p.alive);
  if (victim2) {
    victim2.body.x = imp.body.x + 10;
    victim2.body.y = imp.body.y;
    const again = M.action(m, imp.id, { type: 'kill' });
    assert.strictEqual(again.ok, false, 'кулдаун должен блокировать');
  }
});

test('убийство на расстоянии невозможно', () => {
  const m = play(make(15), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.killReadyAt = 0;
  // Убираем весь экипаж: иначе другой член экипажа может оказаться рядом.
  for (const p of m.players) {
    if (p === imp || p.isImpostor) continue;
    p.body.x = imp.body.x + 400;
    p.body.y = imp.body.y + 400;
  }
  const res = M.action(m, imp.id, { type: 'kill' });
  assert.strictEqual(res.ok, false);
});

test('отчёт о трупе открывает собрание', () => {
  const m = play(make(16), 3);
  const imp = m.players.find((p) => p.isImpostor);
  const victim = m.players.find((p) => !p.isImpostor);
  victim.body.x = imp.body.x; victim.body.y = imp.body.y;
  imp.killReadyAt = 0;
  M.action(m, imp.id, { type: 'kill' });
  const witness = m.players.find((p) => p.alive && !p.isImpostor);
  witness.body.x = victim.corpseX + 5;
  witness.body.y = victim.corpseY;
  const rep = M.action(m, witness.id, { type: 'report' });
  assert.strictEqual(rep.ok, true);
  assert.strictEqual(m.state, M.STATE.MEETING);
});

test('голосование: большинство изгоняет, равенство — нет', () => {
  const m = play(make(17), 3);
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.phase = 'vote';
  const alive = m.players.filter((p) => p.alive);
  const targetA = alive[0], targetB = alive[1];
  // 3 голоса за A, 2 за B, остальные пропуск
  M.castVote(m, alive[2].id, targetA.id);
  M.castVote(m, alive[3].id, targetA.id);
  M.castVote(m, alive[4].id, targetA.id);
  M.castVote(m, alive[5].id, targetB.id);
  M.castVote(m, alive[6].id, targetB.id);
  M.resolveVotes(m);
  assert.ok(m.meeting.result, 'результат голосования есть');
  assert.strictEqual(m.meeting.result.ejected, targetA.id);
  assert.strictEqual(m.state, M.STATE.EJECT);
});

test('равный счёт при большем пропуске — никого не изгоняют', () => {
  const m = play(make(18), 3);
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.phase = 'vote';
  const alive = m.players.filter((p) => p.alive);
  M.castVote(m, alive[0].id, alive[1].id);
  M.castVote(m, alive[2].id, alive[3].id);
  M.castVote(m, alive[4].id, null);
  M.castVote(m, alive[5].id, null);
  M.resolveVotes(m);
  assert.strictEqual(m.meeting.result.ejected, null);
});

test('саботаж реактора: не починили — взрыв и победа саботажника', () => {
  const m = play(make(19), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null; // сбрасываем случайный саботаж ботов
  m.sabotage.timer = 0;
  const ok = M.action(m, imp.id, { type: 'sabotage', kind: 'reactor' });
  assert.strictEqual(ok.ok, true);
  m.sabotage.timer = 0.01;
  M.tick(m, 0.05, {});
  assert.strictEqual(m.state, M.STATE.END);
  assert.strictEqual(m.result.winner, 'impostor');
  assert.strictEqual(m.result.reason, 'reactor');
});

test('саботаж света: починка возвращает свет', () => {
  const m = play(make(20), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null; // сбрасываем случайный саботаж ботов
  M.action(m, imp.id, { type: 'sabotage', kind: 'lights' });
  assert.strictEqual(m.sabotage.active, 'lights');
  assert.strictEqual(M.isLightsOut(m), true);
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const pt = VP.ship.sabotagePoints.lights;
  crew.body.x = pt.x; crew.body.y = pt.y;
  const fixed = M.action(m, crew.id, { type: 'fixLights' });
  assert.strictEqual(fixed.ok, true);
  assert.strictEqual(M.isLightsOut(m), false);
  assert.strictEqual(m.sabotage.active, null);
});

test('саботаж связи: чинится у панели и гасит мини-карту', () => {
  const m = play(make(201), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  assert.strictEqual(M.action(m, imp.id, { type: 'sabotage', kind: 'comms' }).ok, true);
  assert.strictEqual(m.sabotage.active, 'comms');
  assert.strictEqual(M.isCommsDown(m), true);
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const pt = VP.ship.sabotagePoints.comms;
  crew.body.x = pt.x + 300; crew.body.y = pt.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixComms' }).ok, false, 'издалека не чинится');
  crew.body.x = pt.x; crew.body.y = pt.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixComms' }).ok, true);
  assert.strictEqual(m.sabotage.active, null);
  assert.strictEqual(M.isCommsDown(m), false);
});

test('саботаж связи: таймер истёк — связь вернулась без взрыва', () => {
  const m = play(make(202), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  M.action(m, imp.id, { type: 'sabotage', kind: 'comms' });
  m.sabotage.timer = 0.01;
  M.tick(m, 0.05, {});
  assert.strictEqual(m.sabotage.active, null);
  assert.notStrictEqual(m.state, M.STATE.END, 'сбой связи не убивает');
  assert.strictEqual(M.isCommsDown(m), false);
});

test('кислород: два кода — починка', () => {
  const m = play(make(21), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  M.action(m, imp.id, { type: 'sabotage', kind: 'o2' });
  const crew = m.players.filter((p) => !p.isImpostor && p.alive);
  for (const pointId of ['o2-a', 'o2-b']) {
    const pt = VP.ship.sabotagePoints.o2.find((q) => q.id === pointId);
    const c = crew[pointId === 'o2-a' ? 0 : 1];
    c.body.x = pt.x; c.body.y = pt.y;
    const opened = M.action(m, c.id, { type: 'o2Open', pointId });
    assert.strictEqual(opened.ok, true);
    const solved = M.action(m, c.id, { type: 'o2Solve', pointId, code: m.o2Codes[pointId] });
    assert.strictEqual(solved.ok, true);
  }
  assert.strictEqual(m.sabotage.active, null);
});

test('неверный код кислорода не чинит', () => {
  const m = play(make(22), 3);
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  M.action(m, imp.id, { type: 'sabotage', kind: 'o2' });
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const pt = VP.ship.sabotagePoints.o2[0];
  crew.body.x = pt.x; crew.body.y = pt.y;
  const res = M.action(m, crew.id, { type: 'o2Solve', pointId: pt.id, code: 'zzzz' });
  assert.strictEqual(res.ok, false);
  assert.ok(m.sabotage.active);
});

test('вентиляция: вход только саботажнику рядом с решёткой', () => {
  const m = play(make(23), 3);
  const imp = m.players.find((p) => p.isImpostor);
  const vent = VP.ship.vents[0];
  imp.body.x = vent.x; imp.body.y = vent.y + 20;
  imp.ventCooldownUntil = 0; // бот-саботажник мог только что выйти из вента
  const entered = M.action(m, imp.id, { type: 'ventEnter' });
  assert.strictEqual(entered.ok, true);
  assert.strictEqual(imp.venting, true);
  // В вентиляции нельзя убивать
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  crew.body.x = vent.x + 10; crew.body.y = vent.y;
  imp.killReadyAt = 0;
  assert.strictEqual(M.action(m, imp.id, { type: 'kill' }).ok, false);
  // Выход
  assert.strictEqual(M.action(m, imp.id, { type: 'ventExit' }).ok, true);
  assert.ok(VP.ship.isFree(imp.body.x, imp.body.y, 8));
});

test('экипаж не может пользоваться вентиляцией', () => {
  const m = play(make(24), 3);
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const vent = VP.ship.vents[1];
  crew.body.x = vent.x; crew.body.y = vent.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'ventEnter' }).ok, false);
});

test('все задания выполнены — победа экипажа', () => {
  const m = play(make(25), 3);
  for (const p of m.players) {
    if (p.isImpostor) continue;
    for (const t of p.tasks) {
      t.done = true;
    }
  }
  M.tick(m, M.DT, {});
  assert.strictEqual(m.state, M.STATE.END);
  assert.strictEqual(m.result.winner, 'crew');
  assert.strictEqual(m.result.reason, 'tasks');
});

test('саботажник изгнан — победа экипажа после собрания', () => {
  const m = play(make(26), 3);
  const imp = m.players.find((p) => p.isImpostor);
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.phase = 'vote';
  for (const p of m.players) if (p.alive) M.castVote(m, p.id, imp.id);
  M.resolveVotes(m);
  m.ejection.timer = 0.01;
  M.tick(m, 0.05, {});
  assert.strictEqual(m.state, M.STATE.END);
  assert.strictEqual(m.result.winner, 'crew');
});

test('детерминизм: один сид — одна партия', () => {
  const a = make(777);
  const b = make(777);
  for (const [i, p] of a.players.entries()) {
    assert.strictEqual(p.isImpostor, b.players[i].isImpostor);
    assert.strictEqual(p.name, b.players[i].name);
    assert.strictEqual(p.tasks.map((t) => t.uid).join(','), b.players[i].tasks.map((t) => t.uid).join(','));
  }
  play(a, 20); play(b, 20);
  assert.strictEqual(a.state, b.state);
  for (const [i, p] of a.players.entries()) {
    assert.ok(Math.abs(p.body.x - b.players[i].body.x) < 1, 'расхождение позиции у ' + p.name);
  }
});

test('снапшот скрывает роль и вентиляцию от чужих', () => {
  const m = play(make(27), 3);
  const imp = m.players.find((p) => p.isImpostor);
  const crew = m.players.find((p) => !p.isImpostor);
  const snap = VP.serialize.buildSnapshot(m, crew.id);
  const impView = snap.players.find((p) => p.id === imp.id);
  assert.strictEqual(impView.role, 'unknown', 'экипаж не видит роль саботажника');
  const snapImp = VP.serialize.buildSnapshot(m, imp.id);
  assert.strictEqual(snapImp.players.find((p) => p.id === imp.id).role, 'impostor');
  // Вентиляция видна только владельцу
  const vent = VP.ship.vents[0];
  imp.body.x = vent.x; imp.body.y = vent.y;
  M.action(m, imp.id, { type: 'ventEnter' });
  const crewSnap = VP.serialize.buildSnapshot(m, crew.id);
  const hidden = crewSnap.players.find((p) => p.id === imp.id);
  assert.ok(hidden.hidden, 'чужой агент в венте скрыт');
});

test('tryMove скользит по одной оси и не затаскивает в стену', () => {
  const r = VP.data.BALANCE.playerRadius;
  const deltas = [8, 12, 16];
  let found = null;
  for (const room of VP.ship.rooms) {
    for (let x = room.x + 20; x < room.x + room.w - 20 && !found; x += 4) {
      for (let y = room.y + 20; y < room.y + room.h - 20; y += 4) {
        if (!VP.ship.isFree(x, y, r)) continue;
        for (const d of deltas) {
          if (!VP.ship.isFree(x + d, y + d, r) && VP.ship.isFree(x + d, y, r) && !VP.ship.isFree(x, y + d, r)) {
            found = { x, y, d };
            break;
          }
        }
        if (found) break;
      }
    }
    if (found) break;
  }
  assert.ok(found, 'не нашли точку у стены для проверки');
  const body = { x: found.x, y: found.y };
  assert.strictEqual(M.tryMove(body, found.d, found.d, r), true);
  assert.strictEqual(body.x, found.x + found.d, 'движение по свободной оси');
  assert.strictEqual(body.y, found.y, 'заблокированная ось не применяется');
});

test('tryMove: нулевое смещение по одной оси не возвращает true без движения', () => {
  const r = VP.data.BALANCE.playerRadius;
  // Ставим точку в свободной клетке оранжереи.
  const room = VP.ship.rooms.find((rr) => rr.id === 'cafeteria');
  let x = room.x + 40, y = room.y + 40;
  while (!VP.ship.isFree(x, y, r)) { x += 4; if (x > room.x + room.w - 40) { x = room.x + 40; y += 4; } }
  assert.ok(VP.ship.isFree(x, y, r), 'точка должна быть свободна');
  const body = { x, y };
  // Пытаемся двигаться вправо на огромное расстояние (стена впереди).
  const huge = 9999;
  const ret = M.tryMove(body, huge, 0, r);
  // С флагом dx≠0: движение заблокировано — должно вернуться false.
  assert.strictEqual(ret, false, 'заблокированное движение с dy=0 не должно возвращать true');
  // Тело не должно сдвинуться (микроскольжение максимум 0.5).
  assert.ok(Math.abs(body.x - x) <= 1, 'тело не должно сдвинуться далеко');
  assert.strictEqual(body.y, y, 'ось Y не должна двигаться при dy=0');
});

test('голос нельзя отдать за себя или мёртвого', () => {
  const m = M.createMatch({ seed: 28, bots: 4, impostors: 1 });
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.phase = 'vote';
  const alive = m.players.filter((p) => p.alive);
  assert.strictEqual(M.castVote(m, alive[0].id, alive[0].id), false, 'себя выбирать нельзя');
  const victim = alive[1];
  victim.alive = false;
  assert.strictEqual(M.castVote(m, alive[2].id, victim.id), false, 'мёртвого выбирать нельзя');
  assert.strictEqual(M.castVote(m, alive[2].id, alive[3].id), true, 'живого выбрать можно');
});

test('мёртвый не чинит саботаж и не выполняет задания', () => {
  const m = play(make(29), 3);
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  crew.alive = false;

  const task = crew.tasks[0];
  assert.strictEqual(M.action(m, crew.id, { type: 'taskComplete', uid: task.uid }).ok, false);
  assert.strictEqual(M.action(m, crew.id, { type: 'taskProgress', uid: task.uid, progress: 1 }).ok, false);

  m.sabotage.active = 'lights';
  m.sabotage.timer = 60;
  const lights = VP.ship.sabotagePoints.lights;
  crew.body.x = lights.x;
  crew.body.y = lights.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixLights' }).ok, false);
  assert.strictEqual(m.sabotage.active, 'lights', 'мёртвый не починил свет');

  m.sabotage.active = 'o2';
  m.sabotage.timer = 60;
  m.sabotage.fixed = {};
  m.o2Codes = { 'o2-a': '1234' };
  const o2 = VP.ship.sabotagePoints.o2.find((p) => p.id === 'o2-a');
  crew.body.x = o2.x;
  crew.body.y = o2.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'o2Open', pointId: 'o2-a' }).ok, false);
  assert.strictEqual(M.action(m, crew.id, { type: 'o2Solve', pointId: 'o2-a', code: '1234' }).ok, false);
  assert.strictEqual(m.sabotage.active, 'o2', 'мёртвый не починил кислород');
});

test('не проголосовавшие считаются пропуском', () => {
  const m = play(make(30), 3);
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.phase = 'vote';
  const alive = m.players.filter((p) => p.alive);
  const [voterA, voterB, target] = alive;

  assert.strictEqual(M.castVote(m, voterA.id, target.id), true);
  assert.strictEqual(M.castVote(m, voterB.id, target.id), true);
  M.resolveVotes(m);

  assert.strictEqual(m.meeting.result.tally[target.id], 2);
  assert.strictEqual(m.meeting.result.skip, alive.length - 2, 'остальные — пропуск');
  assert.strictEqual(m.meeting.result.ejected, null, '2 голоса не перевешивают 5 пропусков');
  assert.strictEqual(m.meeting.votedCount, alive.length, 'пропуска учтены в votedCount');
});

test('отключившегося нельзя «отрепортить» как труп', () => {
  const m = M.createMatch({ seed: 91, bots: 5, impostors: 1 });
  M.beginRound(m);
  const reporter = m.players.find((p) => p.alive && !p.isImpostor);
  const quitter = m.players.find((p) => p.alive && p !== reporter);

  // Так же, как это делает server/rooms.js в leaveRoom().
  quitter.alive = false;
  quitter.corpseX = reporter.body.x + 10;
  quitter.corpseY = reporter.body.y;
  quitter.disconnected = true;

  assert.strictEqual(M.nearestCorpse(m, reporter), null, 'вышедший не считается трупом');
  assert.strictEqual(M.tryReport(m, reporter), false, 'собрание по вышедшему не созывается');
  assert.strictEqual(m.state, M.STATE.PLAY, 'матч продолжается');

  // А настоящий труп по-прежнему репортится.
  const victim = m.players.find((p) => p.alive && p !== reporter && p !== quitter);
  victim.alive = false;
  victim.corpseX = reporter.body.x + 5;
  victim.corpseY = reporter.body.y;
  victim.disconnected = false;
  assert.ok(M.nearestCorpse(m, reporter), 'настоящий труп найден');
  assert.strictEqual(M.tryReport(m, reporter), true);
});

test('победа по заданиям достижима после убийств', () => {
  const m = M.createMatch({ seed: 92, bots: 5, impostors: 1 });
  M.beginRound(m);
  const crew = m.players.filter((p) => !p.isImpostor);
  const total = M.countTasksTotal(m);
  assert.ok(total > 0);

  // Двое погибают: их задания больше не должны висеть в счёте.
  // Трупы не оставляем: иначе бот рядом может начать собрание, и проверка
  // победы по заданиям сменится состоянием meeting. Тест не про отчёты.
  for (const p of crew.slice(0, 2)) {
    p.alive = false;
    p.corpseX = null;
    p.corpseY = null;
  }
  const perPlayer = crew[0].tasks.length;
  assert.strictEqual(M.countTasksTotal(m), total - 2 * perPlayer,
    'задания мёртвых не учитываются');

  // Выжившие закрывают все свои задания — экипаж побеждает.
  for (const p of m.players) {
    if (!p.alive || p.isImpostor) continue;
    for (const t of p.tasks) t.done = true;
  }
  assert.strictEqual(M.countTasksDone(m), M.countTasksTotal(m));
  M.tick(m, 0.016, {});
  assert.strictEqual(m.state, M.STATE.END, 'матч завершён');
  assert.strictEqual(m.result.winner, 'crew');
  assert.strictEqual(m.result.reason, 'tasks');
});

test('задания вышедшего игрока не блокируют победу', () => {
  const m = M.createMatch({ seed: 93, bots: 4, impostors: 1 });
  M.beginRound(m);
  const quitter = m.players.find((p) => !p.isImpostor && p.alive);
  // Так делает server/rooms.js в leaveRoom().
  quitter.alive = false;
  quitter.disconnected = true;
  const total = M.countTasksTotal(m);
  for (const p of m.players) {
    if (!p.alive || p.isImpostor) continue;
    for (const t of p.tasks) t.done = true;
  }
  assert.strictEqual(M.countTasksDone(m), total, 'счётчики совпали');
});

test('матч создаётся для любого числа игроков 1..10', () => {
  // Раньше на 10 игроках падало: цветов всего 8, find() возвращал undefined.
  for (let n = 1; n <= 10; n++) {
    for (const imps of [1, 2, 3]) {
      const m = M.createMatch({ seed: 100 + n, bots: n, impostors: imps });
      assert.strictEqual(m.players.length, n, 'игроков ' + n);
      for (const p of m.players) {
        assert.ok(p.colorId, 'у игрока есть цвет (n=' + n + ')');
        assert.ok(p.hex, 'у игрока есть оттенок (n=' + n + ')');
      }
    }
  }
});

test('цвета повторяются, когда игроков больше, чем цветов', () => {
  const m = M.createMatch({ seed: 77, bots: 10, impostors: 1 });
  const uniq = new Set(m.players.map((p) => p.colorId));
  assert.strictEqual(uniq.size, 8, 'задействованы все 8 цветов');
  assert.strictEqual(m.players.length, 10);
});

test('выполненные задания мёртвых не приближают победу', () => {
  const m = M.createMatch({ seed: 96, bots: 5, impostors: 1 });
  M.beginRound(m);
  const crew = m.players.filter((p) => !p.isImpostor && p.alive);
  const dead = crew[0];
  const living = crew.slice(1);

  for (const t of dead.tasks) t.done = true;
  dead.alive = false;

  const total = M.countTasksTotal(m);
  let remaining = 1;
  for (const p of living) {
    for (const t of p.tasks) {
      if (remaining > 0) { remaining--; continue; }
      t.done = true;
    }
  }

  assert.strictEqual(M.countTasksDone(m), total - 1, 'задания мёртвого не в числителе');
  M.tick(m, 0.016, {});
  assert.notStrictEqual(m.state, M.STATE.END, 'одно незакрытое задание не даёт победу');

  for (const p of living) for (const t of p.tasks) t.done = true;
  M.tick(m, 0.016, {});
  assert.strictEqual(m.result.winner, 'crew');
  assert.strictEqual(m.result.reason, 'tasks');
});

test('прогресс задания принимает только конечные числа', () => {
  const m = M.createMatch({ seed: 98, bots: 4, impostors: 1 });
  M.beginRound(m);
  const p = m.players.find((x) => !x.isImpostor && x.alive);
  const t = p.tasks[0];

  for (const bad of [null, undefined, NaN, {}, 'abc', Infinity]) {
    const res = M.action(m, p.id, { type: 'taskProgress', uid: t.uid, progress: bad });
    assert.strictEqual(res.ok, false, 'мусор ' + String(bad) + ' отклонён');
  }
  assert.strictEqual(t.progress || 0, 0, 'прогресс не испорчен');

  assert.strictEqual(M.action(m, p.id, { type: 'taskProgress', uid: t.uid, progress: 0.5 }).ok, true);
  assert.strictEqual(t.progress, 0.5);
  assert.strictEqual(M.action(m, p.id, { type: 'taskProgress', uid: t.uid, progress: 99 }).ok, true);
  assert.strictEqual(t.progress, 1, 'значение ограничено единицей');
});

test('задание нельзя закрыть издалека', () => {
  const m = M.createMatch({ seed: 99, bots: 4, impostors: 1 });
  M.beginRound(m);
  const p = m.players.find((x) => !x.isImpostor && x.alive);
  const t = p.tasks[0];

  // Уводим игрока в противоположный угол.
  p.body.x = t.x + 400;
  p.body.y = t.y + 400;
  assert.strictEqual(M.action(m, p.id, { type: 'taskComplete', uid: t.uid }).ok, false, 'издалека нельзя');
  assert.strictEqual(t.done, false);

  // У терминала — можно.
  p.body.x = t.x + 5;
  p.body.y = t.y + 5;
  assert.strictEqual(M.action(m, p.id, { type: 'taskComplete', uid: t.uid }).ok, true);
  assert.strictEqual(t.done, true);
});

test('свет нельзя починить издалека', () => {
  const m = play(make(30), 3);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  M.action(m, imp.id, { type: 'sabotage', kind: 'lights' });

  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const pt = VP.ship.sabotagePoints.lights;
  crew.body.x = pt.x + 400;
  crew.body.y = pt.y + 400;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixLights' }).ok, false);
  assert.strictEqual(m.sabotage.active, 'lights', 'издалека не починил');

  crew.body.x = pt.x;
  crew.body.y = pt.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixLights' }).ok, true);
});

test('кислород нельзя ввести издалека', () => {
  const m = play(make(31), 3);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  M.action(m, imp.id, { type: 'sabotage', kind: 'o2' });

  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const pt = VP.ship.sabotagePoints.o2[0];
  const code = m.o2Codes[pt.id];
  crew.body.x = pt.x + 400;
  crew.body.y = pt.y + 400;
  assert.strictEqual(M.action(m, crew.id, { type: 'o2Solve', pointId: pt.id, code }).ok, false);
  assert.strictEqual(m.sabotage.active, 'o2', 'издалека не ввёл код');

  crew.body.x = pt.x;
  crew.body.y = pt.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'o2Solve', pointId: pt.id, code }).ok, true);
});

test('саботаж не чинится вне STATE.PLAY', () => {
  const m = play(make(32), 3);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const crew = m.players.find((p) => !p.isImpostor && p.alive);
  const lights = VP.ship.sabotagePoints.lights;
  crew.body.x = lights.x;
  crew.body.y = lights.y;
  m.sabotage.active = 'lights';
  m.sabotage.timer = 60;
  m.sabotage.fixed = {};

  m.state = M.STATE.MEETING;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixLights' }).ok, false);

  m.state = M.STATE.PLAY;
  assert.strictEqual(M.action(m, crew.id, { type: 'fixLights' }).ok, true);
});

test('панель реактора с мусорным индексом не роняет сервер', () => {
  const m = play(make(120), 3);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  assert.strictEqual(M.action(m, imp.id, { type: 'sabotage', kind: 'reactor' }).ok, true);

  // Раньше любой такой вызов бросал TypeError и убивал процесс сервера.
  for (const bad of [7, -1, 'x', null, 1.5, 100500]) {
    const res = M.action(m, imp.id, { type: 'reactorPad', index: bad, holding: true });
    assert.strictEqual(res.ok, false, 'индекс ' + String(bad) + ' отклонён');
  }
  assert.deepStrictEqual(m.sabotage.pads, [false, false], 'панели не тронуты');
  assert.strictEqual(m.sabotage.active, 'reactor', 'саботаж продолжается');
});

test('реактор чинится только двумя живыми у панелей', () => {
  const m = play(make(121), 4);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  imp.sabotageReadyAt = 0;
  m.sabotage.active = null;
  M.action(m, imp.id, { type: 'sabotage', kind: 'reactor' });

  const pads = VP.ship.reactorPads;
  const crew = m.players.filter((p) => p.alive && !p.isImpostor).slice(0, 2);

  // Одна панель — саботаж не снимается.
  crew[0].body.x = pads[0].x; crew[0].body.y = pads[0].y;
  assert.strictEqual(M.action(m, crew[0].id, { type: 'reactorPad', index: 0, holding: true }).ok, true);
  assert.strictEqual(m.sabotage.active, 'reactor', 'одной панели мало');

  // Держать панель издалека нельзя.
  crew[1].body.x = pads[1].x + 400; crew[1].body.y = pads[1].y;
  M.action(m, crew[1].id, { type: 'reactorPad', index: 1, holding: true });
  assert.strictEqual(m.sabotage.pads[1], false, 'издалека панель не держится');
  assert.strictEqual(m.sabotage.active, 'reactor');

  // Вторая панель у нужной точки — саботаж снят.
  crew[1].body.x = pads[1].x; crew[1].body.y = pads[1].y;
  M.action(m, crew[1].id, { type: 'reactorPad', index: 1, holding: true });
  assert.strictEqual(m.sabotage.active, null, 'реактор починен');
});

test('импостер-бот не свидетельствует сам себя на собрании', () => {
  // Раньше в режиме побега саботажник сканировал трупы и в 95% случаев
  // сам же и созывал собрание по собственной жертве.
  let selfReports = 0;
  let total = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const m = make(seed * 31);
    let wasMeeting = false;
    for (let i = 0; i < 300 * 60 && m.state !== M.STATE.END; i++) {
      M.tick(m, M.DT, {});
      m.events.length = 0;
      const inMeeting = m.state === M.STATE.MEETING && !!m.meeting;
      if (inMeeting && !wasMeeting) {
        total++;
        const by = m.players.find((p) => p.id === m.meeting.starterId);
        if (by && by.isImpostor) selfReports++;
      }
      wasMeeting = inMeeting;
    }
  }
  assert.ok(total > 0, 'собрания в матчах случаются');
  assert.ok(selfReports / total <= 0.25,
    'доля собраний, открытых импостером: ' + selfReports + '/' + total);
});

test('импостер-бот реально убивает, когда жертва одна', () => {
  // Проверяем намерение, а не случайность: цель в одиночестве и рядом,
  // кулдаун готов — бот должен напасть, а не просто бродить.
  const m = make(77);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  const crew = m.players.filter((p) => p.alive && !p.isImpostor);
  // Разводим экипаж по разным концам корабля, оставляем одну жертву рядом.
  crew.forEach((p, i) => {
    p.body.x = 120 + i * 40; p.body.y = 120;
    p.ai.mode = 'task';
  });
  const victim = crew[0];
  victim.body.x = imp.body.x + 10;
  victim.body.y = imp.body.y + 6;
  imp.killReadyAt = 0;
  imp.ai.mode = 'idle';
  imp.ai.killTarget = victim.id;

  let killed = false;
  for (let i = 0; i < 20 * 60 && !killed; i++) {
    M.tick(m, M.DT, {});
    m.events.length = 0;
    killed = !victim.alive;
  }
  assert.ok(killed, 'жертва в одиночестве должна погибнуть');
});

test('реплики ботов не дублируют имя автора', () => {
  // В шаблонах было "{a}: ...", а клиент и так печатает имя автора перед
  // репликой — получалось «Борис Борис: я вообще не заходил туда».
  const m = play(make(5), 45);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const crew = m.players.find((p) => p.alive && !p.isImpostor);
  const em = VP.ship.sabotagePoints.emergency;
  crew.body.x = em.x; crew.body.y = em.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'emergency' }).ok, true);
  assert.ok(m.meeting.chat.length > 0, 'боты что-то говорят');

  for (const line of m.meeting.chat) {
    const author = m.players.find((p) => p.id === line.fromId);
    assert.ok(author, 'автор реплики существует');
    assert.ok(!line.text.includes('{'), 'нет незаполненных подстановок: ' + line.text);
    assert.ok(!line.text.startsWith(author.name + ':'),
      'имя автора не дублируется в тексте: ' + line.text);
  }
});

test('бот в вентиляции не ходит по кораблю невидимым', () => {
  // Бот мог оказаться в вентиляции без режима escape и продолжал
  // двигаться обычным шагом: для остальных он hidden, то есть невидимый
  // убийца. Проверяем инвариант: пока venting, позиция не меняется сама.
  const m = make(12);
  play(m, 1);
  m.state = M.STATE.PLAY;
  m.meeting = null;
  const imp = m.players.find((p) => p.isImpostor);
  const v = VP.ship.vents[0];
  imp.body.x = v.x;
  imp.body.y = v.y + 20;
  imp.ventCooldownUntil = 0;
  imp.ai.mode = 'idle';
  assert.strictEqual(M.action(m, imp.id, { type: 'ventEnter' }).ok, true, 'вход в вентиляцию');

  for (let i = 0; i < 30; i++) {
    const x = imp.body.x, y = imp.body.y;
    M.tick(m, M.DT, {});
    m.events.length = 0;
    if (m.state !== M.STATE.PLAY) break;
    if (imp.venting) {
      assert.ok(Math.hypot(imp.body.x - x, imp.body.y - y) < 1.5,
        'в вентиляции бот не перемещается по карте');
    }
  }
  assert.strictEqual(imp.venting, false, 'бот покинул вентиляцию');
});

test('в матче всегда есть и экипаж, и саботажник', () => {
  // createMatch({ bots: 1, impostors: 1 }) выдавал роль единственному
  // игроку: матч заканчивался победой импостера по 'wiped' в первом тике.
  let bad = 0;
  for (let bots = 1; bots <= 12; bots++) {
    for (let impostors = 1; impostors <= 3; impostors++) {
      const m = M.createMatch({ seed: bots * 7 + impostors, bots, impostors });
      const n = m.players.length;
      const imps = m.players.filter((p) => p.isImpostor).length;
      if (n >= 2 && (imps < 1 || imps >= n)) {
        bad++;
        assert.fail('bots=' + bots + ' impostors=' + impostors + ': ' + imps + ' импостеров из ' + n);
      }
      if (n < 2 && imps > 0) bad++;
    }
  }
  assert.strictEqual(bad, 0);

  // Отдельно тот самый случай: один игрок не может быть саботажником.
  const solo = M.createMatch({ seed: 3, bots: 1, impostors: 1 });
  assert.strictEqual(solo.players.length, 1);
  assert.strictEqual(solo.players.filter((p) => p.isImpostor).length, 0, 'единственный игрок — не импостер');
});

/* ============================================================
 *  Призрак: после смерти игрок не замирает на трупе.
 * ============================================================ */

test('матч: мёртвый игрок летает призраком сквозь мебель', () => {
  const m = makeMatch({ seed: 21, bots: 7, impostors: 1 });
  m.state = STATE_PLAY();
  const me = VP.match.getLocal(m);
  me.alive = false;
  const from = { x: me.body.x, y: me.body.y };
  // Толкаем призрака по всем четырём направлениям: коридор может кончиться
  // через 50 px, а сквозь мебель призрак проходит.
  // Считаем пройденный путь, а не смещение: четыре равных отрезка могут
  // вернуть призрака в стартовую точку, и тогда смещение ложно равно нулю.
  let moved = 0;
  for (const dir of [{ mx: 1, my: 0 }, { mx: 0, my: 1 }, { mx: -1, my: 0 }, { mx: 0, my: -1 }]) {
    for (let i = 0; i < 60; i++) {
      const px = me.body.x, py = me.body.y;
      VP.match.tick(m, VP.match.DT, { [me.id]: dir });
      moved += Math.hypot(me.body.x - px, me.body.y - py);
    }
  }
  assert.ok(moved > 20, 'призрак сдвинулся с места: ' + moved.toFixed(1) + ' px');
  // За 4 секунды призрак может пролететь не больше 4 * ghostSpeed.
  assert.ok(moved <= 4 * VP.data.BALANCE.ghostSpeed + 1, 'не быстрее своей скорости: ' + moved.toFixed(1));
});

test('матч: призрак остаётся на полу и внутри карты', () => {
  const m = makeMatch({ seed: 22, bots: 7, impostors: 1 });
  m.state = STATE_PLAY();
  const me = VP.match.getLocal(m);
  me.alive = false;
  // Летим в угол карты 3 секунды — за стены выйти нельзя.
  for (let i = 0; i < 180; i++) VP.match.tick(m, VP.match.DT, { [me.id]: { mx: -1, my: -1 } });
  assert.ok(VP.ship.onFloor(me.body.x, me.body.y), 'призрак на полу');
  assert.ok(me.body.x >= 0 && me.body.y >= 0, 'не вышел за границу карты');
  assert.ok(me.body.x <= VP.ship.data.width && me.body.y <= VP.ship.data.height, 'не вышел за границу карты');
});

test('матч: мёртвый не может убивать, выполнять задания и голосовать', () => {
  const m = makeMatch({ seed: 23, bots: 7, impostors: 1 });
  m.state = STATE_PLAY();
  const me = VP.match.getLocal(m);
  me.isImpostor = true; // даже саботажник после смерти — просто призрак
  me.alive = false;
  me.tasks = [{ uid: 'x-0', x: 0, y: 0, done: false, type: 'wires', room: 'x', name: 'x', progress: 0 }];
  const victim = m.players.find((p) => p.alive && p.id !== me.id);
  victim.body.x = me.body.x;
  victim.body.y = me.body.y;
  assert.strictEqual(VP.match.action(m, me.id, { type: 'kill' }).ok, false, 'призрак не убивает');
  assert.strictEqual(VP.match.tryKill(m, me), false, 'tryKill для мёртвого отклонён');
  assert.strictEqual(VP.match.action(m, me.id, { type: 'taskComplete', uid: 'x-0' }).ok, false, 'призрак не выполняет задания');
});

/* ============================================================
 *  Роль «Инженер»: быстрый ремонт систем.
 * ============================================================ */

test('матч: ровно один инженер в экипаже и он не саботажник', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const m = makeMatch({ seed, bots: 7, impostors: 1 });
    M.beginRound(m);
    const engs = m.players.filter((p) => p.role === VP.data.ROLE.ENGINEER);
    assert.strictEqual(engs.length, 1, 'seed ' + seed + ': один инженер');
    assert.strictEqual(engs[0].isImpostor, false, 'seed ' + seed + ': инженер не саботажник');
    assert.strictEqual(m.engineerIds.length, 1, 'seed ' + seed + ': id инженера в матче');
  }
});

test('матч: маленький экипаж играет без инженера', () => {
  const m = makeMatch({ seed: 4, bots: 2, impostors: 1 });
  M.beginRound(m);
  assert.strictEqual(m.players.filter((p) => p.role === VP.data.ROLE.ENGINEER).length, 0, 'инженер не появляется на 3 игроках');
});

test('матч: инженер чинит свет из любого места, обычный — только у щитка', () => {
  const m = makeMatch({ seed: 5, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const eng = m.players.find((p) => p.role === VP.data.ROLE.ENGINEER);
  const crew = m.players.find((p) => p.role === VP.data.ROLE.CREW && p.alive);
  const pt = VP.ship.sabotagePoints.lights;

  m.sabotage.active = 'lights'; m.sabotage.timer = 20;
  eng.body.x = 5; eng.body.y = 5;
  assert.strictEqual(M.fixLights(m, eng), true, 'инженер чинит издалека');
  assert.strictEqual(m.sabotage.active, null, 'свет восстановлен');

  m.sabotage.active = 'lights'; m.sabotage.timer = 20;
  crew.body.x = 5; crew.body.y = 5;
  assert.strictEqual(M.fixLights(m, crew), false, 'обычный издалека не чинит');
  crew.body.x = pt.x; crew.body.y = pt.y;
  assert.strictEqual(M.fixLights(m, crew), true, 'обычный чинит у щитка');
});

test('матч: инженер стабилизирует реактор в одиночку, обычный — нет', () => {
  const pad = VP.ship.reactorPads[0];
  const m = makeMatch({ seed: 6, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const eng = m.players.find((p) => p.role === VP.data.ROLE.ENGINEER);
  m.sabotage.active = 'reactor'; m.sabotage.timer = 40;
  eng.body.x = pad.x; eng.body.y = pad.y;
  assert.strictEqual(M.setReactorPad(m, eng, 0, true), true, 'инженер взялся за панель');
  for (let i = 0; i < Math.round(VP.data.BALANCE.engineerHoldTime * 60) + 6 && m.sabotage.active; i++) {
    M.tick(m, M.DT, {});
  }
  assert.strictEqual(m.sabotage.active, null, 'реактор стабилизирован одним инженером');

  // Обычный член экипажа с одной панелью реактор не спасёт. Ботов убираем
  // с корабля: иначе кто-то из них встанет на вторую панель и тест соврёт.
  const m2 = makeMatch({ seed: 6, bots: 7, impostors: 1 });
  M.beginRound(m2);
  m2.state = M.STATE.PLAY;
  for (const p of m2.players) if (p.bot) p.alive = false;
  const crew = m2.players.find((p) => p.role === VP.data.ROLE.CREW);
  m2.sabotage.active = 'reactor'; m2.sabotage.timer = 40;
  crew.body.x = pad.x; crew.body.y = pad.y;
  M.setReactorPad(m2, crew, 0, true);
  for (let i = 0; i < 120 && m2.sabotage.active === 'reactor'; i++) M.tick(m2, M.DT, {});
  assert.strictEqual(m2.sabotage.active, 'reactor', 'обычному нужен напарник');
});

test('матч: роль инженера видна в снапшоте, роль импостера — нет', () => {
  const m = makeMatch({ seed: 7, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const eng = m.players.find((p) => p.role === VP.data.ROLE.ENGINEER);
  const imp = m.players.find((p) => p.isImpostor);
  const viewer = m.players.find((p) => !p.isImpostor && p !== eng);
  const snap = M.serializeFor(m, viewer.id);
  assert.strictEqual(snap.players.find((p) => p.id === eng.id).role, 'engineer', 'инженер раскрыт всем');
  assert.strictEqual(snap.players.find((p) => p.id === imp.id).role, 'unknown', 'импостер скрыт');
});

/* ============================================================
 *  Саботаж «Гермодвери».
 * ============================================================ */

test('матч: саботаж дверей запирает ближайшие отсеки и отпускает по таймеру', () => {
  const m = makeMatch({ seed: 9, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 100;

  assert.strictEqual(M.action(m, imp.id, { type: 'sabotage', kind: 'doors' }).ok, true, 'саботаж запущен');
  assert.strictEqual(m.sabotage.active, 'doors');
  const closed = m.sabotage.doors;
  assert.strictEqual(closed.length, VP.data.BALANCE.doorsMaxClosed, 'заперто ровно столько дверей, сколько разрешено');
  for (const id of closed) {
    const door = VP.ship.doors.find((d) => d.id === id);
    assert.ok(VP.ship.isDoorBlocked(door.x + 5, door.y + 25, { [id]: true }),
      'дверь ' + id + ' действительно блокирует проём');
  }
  for (const p of m.players) p.bot = false;

  // Через doorsTime секунд проход освобождается сам.
  const steps = Math.round(VP.data.BALANCE.doorsTime * 60) + 30;
  for (let i = 0; i < steps && m.sabotage.active; i++) M.tick(m, M.DT, {});
  assert.strictEqual(m.sabotage.active, null, 'саботаж завершился');
  assert.strictEqual(m.sabotage.doors.length, 0, 'двери открыты');
});

test('матч: двери нельзя передать другому саботажу и они не текут в новый матч', () => {
  const m = makeMatch({ seed: 9, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 100;
  M.action(m, imp.id, { type: 'sabotage', kind: 'doors' });
  assert.ok(m.sabotage.doors.length > 0);

  // Новый матч обязан открыть всё, что осталось запертым.
  const m2 = makeMatch({ seed: 10, bots: 7, impostors: 1 });
  assert.strictEqual(m2.sabotage.doors.length, 0, 'новый матч стартует с открытыми дверями');
  M.beginRound(m2);
  assert.strictEqual(m2.sabotage.doors.length, 0, 'список дверей пуст');
});

test('матч: запертая дверь режет путь живому игроку', () => {
  const door = VP.ship.doors.find((d) => d.id === 'd-caf');
  const m = makeMatch({ seed: 9, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  // Все живы: если оставить одного — ядро засчитает победу по «нулю экипажа».
  // Ботов уводим в дальний угол, чтобы не мешали ходить.
  const me = M.getLocal(m);
  for (const p of m.players) {
    if (p === me) continue;
    if (p.bot) { p.body.x = 1250; p.body.y = 900; p.bot = false; }
  }
  // Встаём прямо перед проёмом внутри оранжереи.
  me.body.x = door.x - 12;
  me.body.y = door.y + door.h / 2;
  assert.strictEqual(VP.ship.isFree(me.body.x, me.body.y, VP.data.BALANCE.playerRadius), true, 'до закрытия проход свободен');

  m.sabotage.doors = [door.id];
  const before = me.body.x;
  for (let i = 0; i < 40; i++) M.tick(m, M.DT, { [me.id]: { mx: 1, my: 0 } });
  assert.ok(me.body.x - before < door.w + 4, 'живой не прошёл сквозь запертую дверь');
  m.sabotage.doors = [];
});

test('матч: призрак проходит сквозь запертую гермодверь', () => {
  const door = VP.ship.doors.find((d) => d.id === 'd-caf');
  const m = makeMatch({ seed: 9, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const me = M.getLocal(m);
  for (const p of m.players) {
    if (p === me) continue;
    if (p.bot) { p.body.x = 1250; p.body.y = 900; p.bot = false; }
  }
  me.alive = false;
  me.body.x = door.x - 12;
  me.body.y = door.y + door.h / 2;
  m.sabotage.doors = [door.id];
  const before = me.body.x;
  for (let i = 0; i < 40; i++) M.tick(m, M.DT, { [me.id]: { mx: 1, my: 0 } });
  assert.ok(me.body.x - before > door.w + 10, 'бесплотный проходит сквозь створку');
  m.sabotage.doors = [];
});

/* ============================================================
 *  Данные карты: задания должны быть достижимы.
 * ============================================================ */

test('все точки заданий стоят на проходимом полу', () => {
  const r = VP.data.BALANCE.playerRadius;
  for (const t of VP.ship.taskPoints) {
    assert.ok(VP.ship.isFree(t.x, t.y, r + 1),
      'точка ' + t.id + ' в преграде: ' + t.x + ',' + t.y);
  }
});

test('до каждой точки задания строится путь от спавна', () => {
  VP.nav.build();
  for (const t of VP.ship.taskPoints) {
    const path = VP.nav.findPath(VP.ship.spawn.x, VP.ship.spawn.y, t.x, t.y, 9000);
    assert.ok(path && path.length, 'нет пути к ' + t.id);
  }
});

test('путь не заканчивается внутри преграды, если цель недостижима', () => {
  VP.nav.build();
  // Точка внутри стола оранжереи: последняя точка маршрута обязана быть на полу.
  const path = VP.nav.findPath(VP.ship.spawn.x, VP.ship.spawn.y, 335, 230, 9000);
  assert.ok(path && path.length, 'путь найден до ближайшей свободной клетки');
  const last = path[path.length - 1];
  assert.ok(VP.ship.isFree(last.x, last.y, VP.data.BALANCE.playerRadius),
    'маршрут не ведёт в мебель: ' + last.x + ',' + last.y);
});

test('задания ботов не упираются в недостижимую цель', () => {
  const m = M.createMatch({ seed: 43, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const crew = m.players.filter((p) => !p.isImpostor);
  for (const p of crew) {
    for (const t of p.tasks) {
      assert.ok(VP.ship.isFree(t.x, t.y, VP.data.BALANCE.playerRadius),
        p.id + ': задание ' + t.uid + ' в стене');
    }
  }
});

test('бот-экипаж без пути меняет задание, а не стоит на месте', () => {
  const m = M.createMatch({ seed: 44, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const p = m.players.find((q) => !q.isImpostor);
  // Ставим заведомо недостижимую цель и истёкший таймер попытки.
  p.ai.task = { uid: 'ghost-0', x: 335, y: 230, type: 'wires', room: 'cafeteria', done: false };
  p.ai.taskSince = m.time - VP.data.BALANCE.taskRetryTime - 1;
  p.ai.taskDoneAt = 0;
  M.tick(m, M.DT, {});
  assert.notStrictEqual(p.ai.task && p.ai.task.uid, 'ghost-0', 'недостижимое задание отброшено');
  assert.ok((p.ai.skippedTasks || []).length >= 1, 'задание помечено пропущенным');
});

test('труп не подменяется живым игроком в точке (0,0)', () => {
  const m = M.createMatch({ seed: 45, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const p = m.players.find((q) => !q.isImpostor);
  // Все живы: бот не должен «увидеть» труп у живого соседа.
  m.time = 10;
  M.tick(m, M.DT, {});
  assert.ok(!p.ai.reportTargetId, 'живой игрок не считается трупом: ' + p.ai.reportTargetId);
});

test('мёртвый без трупа не показывается в (0,0)', () => {
  const m = M.createMatch({ seed: 46, bots: 4, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const p = m.players.find((q) => !q.isImpostor);
  p.alive = false;
  p.corpseX = null;
  p.corpseY = null;
  const snap = VP.serialize.buildSnapshot(m, m.players[0]);
  const row = snap.players.find((q) => q.id === p.id);
  assert.strictEqual(row.corpseX, null, 'труп не «телепортируется» в угол карты');
  assert.strictEqual(row.corpseY, null);
});

/* ============================================================
 *  Свидетели, подозрения и голосование ботов.
 * ============================================================ */

test('свидетель убийства помнит убийцу и голосует за него', () => {
  const m = M.createMatch({ seed: 47, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  const victim = m.players.find((p) => !p.isImpostor);
  const witness = m.players.find((p) => !p.isImpostor && p !== victim);
  // Сажаем всех рядом, чтобы свидетель точно видел убийство.
  const spot = { x: VP.ship.spawn.x, y: VP.ship.spawn.y };
  for (const p of [imp, victim, witness]) { p.body.x = spot.x; p.body.y = spot.y; }
  imp.killReadyAt = 0;
  assert.strictEqual(M.action(m, imp.id, { type: 'kill' }).ok, true, 'убийство прошло');
  assert.strictEqual(m.players.find((p) => p.id === victim.id).alive, false);
  const w = m.players.find((p) => p.id === witness.id);
  assert.ok(w.ai.witness, 'свидетель запомнил событие');
  assert.strictEqual(w.ai.witness.killerId, imp.id, 'свидетель знает убийцу');
  assert.strictEqual(w.ai.suspectId, imp.id, 'подозрение записано');

  M.startMeeting(m, { kind: 'report', starterId: witness.id, victimId: victim.id });
  // Боты голосуют на переходе «обсуждение → голосование».
  m.meeting.discussLeft = 0;
  M.tick(m, M.DT, {});
  assert.strictEqual(m.meeting.phase, 'vote', 'голосование началось');
  assert.strictEqual(m.meeting.votes[witness.id], imp.id, 'голос свидетеля — в убийцу');
});

test('без улик город не изгоняет случайного мирного', () => {
  const m = M.createMatch({ seed: 48, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  // Никто ничего не видел: улик нет.
  for (const p of m.players) { p.ai.witness = null; p.ai.suspectId = null; }
  M.startMeeting(m, { kind: 'emergency', starterId: null });
  m.meeting.discussLeft = 0;
  M.tick(m, M.DT, {});
  M.resolveVotes(m);
  const crewVotes = Object.entries(m.meeting.votes)
    .filter(([id]) => !m.players.find((p) => p.id === id).isImpostor)
    .map(([, target]) => target);
  for (const t of crewVotes) {
    assert.ok(t === 'skip' || m.players.find((p) => p.id === t).isImpostor,
      'без улик голос уходит только в пропуск или в известного саботажника');
  }
});

test('подозрение по трупу требует близости, а не «ближайшего за стеной»', () => {
  const m = M.createMatch({ seed: 49, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const victim = m.players[0];
  victim.alive = false;
  victim.corpseX = VP.ship.spawn.x;
  victim.corpseY = VP.ship.spawn.y;
  victim.reported = false;
  // Все остальные далеко — подозревать некого.
  for (const p of m.players) {
    if (p === victim) continue;
    p.body.x = 1400; p.body.y = 900;
    p.ai.suspectId = null;
  }
  M.startMeeting(m, { kind: 'report', starterId: m.players[1].id, victimId: victim.id });
  const suspects = m.players.filter((p) => p.ai.suspectAt != null);
  assert.strictEqual(suspects.length, 0, 'удалённый игрок не становится подозреваемым');
});

/* ============================================================
 *  Саботаж «Связь»: карта и задания недоступны до починки.
 * ============================================================ */

test('саботаж связи: запускается, виден в снапшоте и чинится у терминала', () => {
  const m = makeMatch({ seed: 51, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 50;
  imp.sabotageReadyAt = 0;
  assert.strictEqual(M.action(m, imp.id, { type: 'sabotage', kind: 'comms' }).ok, true, 'связь глушится');
  assert.strictEqual(m.sabotage.active, 'comms');
  const snap = VP.serialize.buildSnapshot(m, m.players[0]);
  assert.strictEqual(snap.sabotage.commsDown, true, 'клиент знает о сбое связи');

  const pt = VP.ship.sabotagePoints.comms;
  const fixer = m.players.find((p) => !p.isImpostor);
  // Издалека связь не чинится даже инженером.
  fixer.body.x = pt.x + 400; fixer.body.y = pt.y;
  fixer.role = VP.data.ROLE.ENGINEER;
  assert.strictEqual(M.action(m, fixer.id, { type: 'fixComms' }).ok, false, 'издалека нельзя');
  // У терминала — можно.
  fixer.body.x = pt.x + 10; fixer.body.y = pt.y + 10;
  assert.strictEqual(M.action(m, fixer.id, { type: 'fixComms' }).ok, true, 'починка у терминала');
  assert.strictEqual(m.sabotage.active, null, 'сбой снят');
  assert.strictEqual(VP.serialize.buildSnapshot(m, m.players[0]).sabotage.commsDown, false);
});

test('саботаж связи: сам гаснет по предохранителю, а не висит до конца матча', () => {
  const m = makeMatch({ seed: 52, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 50;
  imp.sabotageReadyAt = 0;
  M.action(m, imp.id, { type: 'sabotage', kind: 'comms' });
  for (const p of m.players) p.bot = false;
  const steps = Math.round((VP.data.BALANCE.commsTime + 30) * 60);
  for (let i = 0; i < steps && m.sabotage.active; i++) M.tick(m, M.DT, {});
  assert.strictEqual(m.sabotage.active, null, 'связь восстановилась сама');
});

test('саботаж связи: задания не закрываются, пока связь не восстановлена', () => {
  const m = makeMatch({ seed: 53, bots: 6, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 50;
  imp.sabotageReadyAt = 0;
  M.action(m, imp.id, { type: 'sabotage', kind: 'comms' });
  const crew = m.players.find((q) => !q.isImpostor);
  const task = crew.tasks[0];
  crew.body.x = task.x; crew.body.y = task.y;
  assert.strictEqual(M.action(m, crew.id, { type: 'taskComplete', uid: task.uid }).ok, false,
    'терминал задания не отвечает без связи');
  const before = M.countTasksDone(m);
  for (let i = 0; i < 60 * 3; i++) M.tick(m, M.DT, {});
  assert.strictEqual(M.countTasksDone(m), before, 'счётчик заданий не растёт во время сбоя');
});

test('саботаж связи: в списке саботажей есть описание и таймер', () => {
  const def = VP.data.SABOTAGES.find((s) => s.id === 'comms');
  assert.ok(def, 'тип comms объявлен');
  assert.strictEqual(def.requiresTwo, false);
  assert.ok(def.time >= 15 && def.time <= 40, 'таймер в разумных пределах: ' + def.time);
});

/**
 * Итоговый прогон прогрессии: полный матч ботов, итог игрока и профиль.
 * Ловит связку «матч → статистика → очки → уровень» на живом матче.
 */
test('ранги: матч ботов даёт игроку очки и уровень', () => {
  const m = makeMatch({ seed: 131, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  // Ускоряем конец: экипаж добивает задания.
  for (const p of m.players) {
    if (p.isImpostor) continue;
    for (const t of p.tasks) t.done = true;
  }
  M.tick(m, M.DT, {});
  assert.strictEqual(m.state, M.STATE.END, 'матч закончился');
  assert.strictEqual(m.result.winner, 'crew');

  const me = m.players.find((p) => p.id === 'me');
  const stats = VP.rank.statsFromMatch(m, me.id);
  assert.ok(stats, 'статистика игрока есть');
  const res = VP.rank.applyMatch(VP.rank.defaultProfile(), stats);
  assert.ok(res.score.total > 0, 'очки начислены: ' + res.score.total);
  assert.strictEqual(res.profile.games, 1);
  assert.strictEqual(res.profile.xp, res.score.total);
  assert.strictEqual(res.profile.wins, stats.won);
});

/* ============================================================
 *  Роль «Сторож»: камера наблюдения (issue #102).
 * ============================================================ */

test('сторож: роль одна, не саботажник и появляется только в большом экипаже', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const m = makeMatch({ seed, bots: 7, impostors: 1 });
    M.beginRound(m);
    const watches = m.players.filter((p) => p.role === VP.data.ROLE.WATCH);
    assert.strictEqual(watches.length, 1, 'seed ' + seed + ': ровно один сторож');
    assert.strictEqual(watches[0].isImpostor, false, 'seed ' + seed + ': сторож не саботажник');
    assert.deepStrictEqual(m.watchIds, [watches[0].id], 'seed ' + seed + ': id сторожа в матче');
    assert.strictEqual(watches[0].watchCharge, VP.data.BALANCE.watchChargeMax, 'заряд полный');
  }
  // Маленький экипаж играет без сторожа: двум «особым» ролям нужен запас.
  const small = makeMatch({ seed: 4, bots: 3, impostors: 1 });
  M.beginRound(small);
  assert.strictEqual(small.players.filter((p) => p.role === VP.data.ROLE.WATCH).length, 0,
    'на маленьком экипаже сторожа нет');
});

test('сторож: камера включается только у поста и только сторожем', () => {
  const m = makeMatch({ seed: 41, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);
  const crew = m.players.find((p) => p.role === VP.data.ROLE.CREW);

  assert.strictEqual(M.action(m, crew.id, { type: 'watch', on: true }).ok, false,
    'обычный член экипажа камеру не включает');
  assert.strictEqual(M.action(m, watch.id, { type: 'watch', on: true, room: 'medbay' }).ok, true,
    'сторож включает камеру');
  assert.strictEqual(watch.watching, true);
  assert.strictEqual(watch.watchRoom, 'medbay', 'выбранная комната сохранена');
  assert.strictEqual(M.action(m, watch.id, { type: 'watch', on: false }).ok, true, 'выключается');
  assert.strictEqual(watch.watching, false);
});

test('сторож: заряд тратится при наблюдении, камера гаснет на нуле и заряжается в покое', () => {
  const m = makeMatch({ seed: 42, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  for (const p of m.players) p.bot = false; // боты не мешают тикам камеры
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);

  M.action(m, watch.id, { type: 'watch', on: true, room: 'cafeteria' });
  const start = watch.watchCharge;
  for (let i = 0; i < 60 * 5; i++) M.tick(m, M.DT, {});
  assert.ok(watch.watchCharge < start, 'заряд тает: ' + watch.watchCharge + ' < ' + start);

  const steps = Math.round((VP.data.BALANCE.watchChargeMax + 2) * 60);
  for (let i = 0; i < steps && watch.watching; i++) M.tick(m, M.DT, {});
  assert.strictEqual(watch.watching, false, 'камера погасла на нуле');
  assert.ok(watch.watchCharge <= 0.001, 'заряд нулевой');

  for (let i = 0; i < 60 * 3; i++) M.tick(m, M.DT, {});
  assert.ok(watch.watchCharge > 5, 'заряд восстанавливается в покое: ' + watch.watchCharge);
});

test('сторож: за камерой задания не выполняются и не считаются', () => {
  const m = makeMatch({ seed: 43, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);
  const task = watch.tasks[0];
  watch.body.x = task.x; watch.body.y = task.y;

  M.action(m, watch.id, { type: 'watch', on: true });
  assert.strictEqual(M.action(m, watch.id, { type: 'taskComplete', uid: task.uid }).ok, false,
    'за камерой терминал не отвечает');
  assert.strictEqual(task.done, false);

  M.action(m, watch.id, { type: 'watch', on: false });
  assert.strictEqual(M.action(m, watch.id, { type: 'taskComplete', uid: task.uid }).ok, true,
    'после выключения задание выполняется');
});

test('сторож: камера показывает живых в комнате, но не выдаёт роль', () => {
  const m = makeMatch({ seed: 44, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);
  const others = m.players.filter((p) => p !== watch && p.alive);
  const room = VP.ship.roomById('medbay');
  // Половину ставим в медотсек, остальных уводим в трюм.
  watch.body.x = room.x + 40; watch.body.y = room.y + 40;
  others.forEach((p, i) => {
    if (i < 2) { p.body.x = room.x + 60 + i * 10; p.body.y = room.y + 60; }
    else { p.body.x = 640; p.body.y = 700; }
  });
  M.action(m, watch.id, { type: 'watch', on: true, room: 'medbay' });

  const seen = M.watchTargets(m, watch);
  assert.strictEqual(seen.length, 2, 'в камере только те, кто в комнате');
  for (const t of seen) {
    assert.ok('id' in t, 'есть id');
    assert.ok(!('role' in t) && !('isImpostor' in t), 'роль не утекает в обзор');
  }
  assert.deepStrictEqual(M.watchTargets(m, others[0]), [], 'не сторож видит пустоту');
});

test('сторож: снапшот отдаёт камеру только владельцу, роли скрыты', () => {
  const m = makeMatch({ seed: 45, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);
  const stranger = m.players.find((p) => !p.isImpostor && p !== watch);
  const imp = m.players.find((p) => p.isImpostor);
  M.action(m, watch.id, { type: 'watch', on: true, room: 'cafeteria' });

  const mine = M.serializeFor(m, watch.id);
  assert.ok(mine.watch, 'владелец видит обзор камеры');
  assert.strictEqual(mine.watch.room, 'cafeteria');
  assert.ok(Array.isArray(mine.watch.targets), 'список целей есть');
  assert.strictEqual(mine.players.find((p) => p.id === watch.id).role, 'watch', 'себя сторож знает');

  const other = M.serializeFor(m, stranger.id);
  assert.strictEqual(other.watch, null, 'чужим обзор камеры не уходит');
  assert.strictEqual(other.players.find((p) => p.id === watch.id).role, 'unknown',
    'сторож скрыт от остальных');
  assert.strictEqual(other.players.find((p) => p.id === watch.id).watchCharge, null,
    'заряд камеры не утекает');

  const impView = M.serializeFor(m, imp.id);
  assert.strictEqual(impView.players.find((p) => p.id === watch.id).role, 'unknown',
    'саботажник тоже не видит сторожа');
  // В конце матча роли раскрываются
  M.endGame(m, 'crew', 'tasks');
  const final = M.serializeFor(m, stranger.id);
  assert.strictEqual(final.players.find((p) => p.id === watch.id).role, 'watch',
    'после конца матча роль видна');
});

test('сторож: камера гаснет на собрании', () => {
  const m = makeMatch({ seed: 46, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const watch = m.players.find((p) => p.role === VP.data.ROLE.WATCH);
  M.action(m, watch.id, { type: 'watch', on: true });
  assert.strictEqual(watch.watching, true);
  M.startMeeting(m, { kind: 'emergency', starterId: watch.id });
  assert.strictEqual(watch.watching, false, 'на собрании камера выключена');
});
