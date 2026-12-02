'use strict';
/* ============================================================
 *  Ранги и прогрессия (issue #99).
 *  Логика живёт в src/game/rank.js и не знает ни про DOM, ни про сеть.
 * ============================================================ */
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
const R = VP.rank;
const M = VP.match;
VP.nav.build();

function makeMatch(opts) {
  const m = M.createMatch(Object.assign({ seed: 31, bots: 7, impostors: 1 }, opts));
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  return m;
}

/* ---------- уровни ---------- */

test('ранги: пороги уровней монотонны и обратимы', () => {
  assert.strictEqual(R.xpForLevel(1), 120);
  assert.strictEqual(R.xpForLevel(2), 200, 'каждый уровень дороже на 80');
  assert.strictEqual(R.xpToReach(1), 0);
  assert.strictEqual(R.xpToReach(2), 120);
  assert.strictEqual(R.xpToReach(3), 320);
  for (let lvl = 1; lvl < 40; lvl++) {
    const need = R.xpToReach(lvl);
    assert.strictEqual(R.levelForXp(need), lvl, 'ровно на пороге — уже этот уровень');
    if (lvl > 1) assert.strictEqual(R.levelForXp(need - 1), lvl - 1, 'на очко меньше — предыдущий');
    assert.ok(R.xpForLevel(lvl) > 0);
  }
});

test('ранги: мусорные очки не ломают уровень', () => {
  for (const bad of [null, undefined, NaN, -50, 'abc', {}, Infinity, -Infinity]) {
    const lvl = R.levelForXp(bad);
    assert.ok(Number.isInteger(lvl) && lvl >= 1 && lvl <= R.MAX_LEVEL, 'уровень для ' + String(bad) + ': ' + lvl);
  }
  assert.strictEqual(R.levelForXp(1e9), R.MAX_LEVEL, 'потолок уровня');
});

test('ранги: прогресс внутри уровня считается в процентах', () => {
  const p = R.levelProgress(120 + 50);
  assert.deepStrictEqual({ level: p.level, into: p.into, need: p.need }, { level: 2, into: 50, need: 200 });
  assert.ok(p.pct > 0.24 && p.pct < 0.26, 'pct ≈ 0.25: ' + p.pct);
  const maxed = R.levelProgress(R.xpToReach(R.MAX_LEVEL) + 100);
  assert.strictEqual(maxed.pct, 1, 'на максимуме прогресс закрашен');
});

/* ---------- очки за действия ---------- */

test('ранги: очки за задание, голос и победу', () => {
  const s = R.scoreMatch({ tasks: 6, votes: 1, rightVotes: 1, won: 1, survived: 1 });
  // 6*8 + 5 + 15 + 40 + 15
  assert.strictEqual(s.total, 48 + 5 + 15 + 40 + 15);
  const labels = s.parts.map((p) => p.key);
  assert.ok(labels.indexOf('task') !== -1 && labels.indexOf('win') !== -1, 'разбивка по действиям');
  assert.ok(!labels.includes('lose'), 'победа не даёт «участие»');
});

test('ранги: поражение всё равно приносит очки, но меньше победы', () => {
  const win = R.scoreMatch({ tasks: 4, won: 1 });
  const lose = R.scoreMatch({ tasks: 4, won: 0 });
  assert.ok(lose.total > 0, 'за поражение тоже дают очки');
  assert.ok(win.total > lose.total, 'победа выгоднее');
  assert.strictEqual(lose.total - R.POINTS.lose, win.total - R.POINTS.win);
});

test('ранги: очки не уходят в минус от штрафов', () => {
  const s = R.scoreMatch({ wrongVotes: 50 });
  assert.strictEqual(s.total, 0, 'сумма ограничена нулём');
});

test('ранги: мусорные факты матча дают ноль очков, а не NaN', () => {
  for (const bad of [null, undefined, 'x', [], { tasks: NaN, kills: -3, won: 'yes' }]) {
    const s = R.scoreMatch(bad);
    assert.ok(Number.isFinite(s.total) && s.total >= 0, 'total для ' + JSON.stringify(bad) + ': ' + s.total);
  }
});

/* ---------- профиль ---------- */

test('ранги: профиль из мусора приводится к валидному', () => {
  const bad = [
    null, undefined, 'строка', 42, [],
    { xp: NaN, name: '', skin: 'не-существует', games: -7 },
    { v: 99, name: '<script>', xp: 'много', colorId: 5 },
  ];
  for (const raw of bad) {
    const p = R.sanitizeProfile(raw);
    assert.ok(Number.isInteger(p.xp) && p.xp >= 0, 'xp целый и неотрицательный');
    assert.ok(p.name.length > 0 && p.name.length <= 14, 'имя непустое и короткое');
    assert.ok(R.findSkin(p.skin), 'скин существует');
    assert.ok(R.skinsForLevel(R.levelForXp(p.xp)).some((s) => s.id === p.skin), 'скин открыт на этом уровне');
  }
});

test('ранги: закрытый скин снимается, открытый — сохраняется', () => {
  const low = R.sanitizeProfile({ xp: 0, skin: 'crest' });
  assert.strictEqual(low.skin, 'plain', 'на первом уровне доступен только базовый');
  const high = R.sanitizeProfile({ xp: R.xpToReach(9), skin: 'crest' });
  assert.strictEqual(high.skin, 'crest', 'гребень открыт с 9 уровня');
});

test('ранги: матч добавляет очки, игру и победу в профиль', () => {
  const start = R.defaultProfile();
  const res = R.applyMatch(start, { tasks: 6, won: 1, survived: 1 });
  assert.strictEqual(res.score.total, 48 + 40 + 15);
  assert.strictEqual(res.profile.xp, res.score.total);
  assert.strictEqual(res.profile.games, 1);
  assert.strictEqual(res.profile.wins, 1);
  assert.strictEqual(res.profile.lastGain, res.score.total);
  assert.strictEqual(start.xp, 0, 'исходный профиль не мутирован');
  assert.strictEqual(res.levelAfter, R.levelForXp(res.profile.xp));
});

test('ранги: очки накапливаются, уровень растёт', () => {
  let p = R.defaultProfile();
  let level = 1;
  for (let i = 0; i < 10; i++) {
    const res = R.applyMatch(p, { tasks: 6, won: 1, survived: 1 });
    p = res.profile;
    assert.ok(res.levelAfter >= level, 'уровень не падает');
    level = res.levelAfter;
  }
  assert.strictEqual(p.games, 10);
  assert.ok(p.xp >= 10 * 60, 'очки копятся: ' + p.xp);
  assert.ok(level >= 3, 'за десять побед уровень вырос: ' + level);
});

test('ранги: скин, который перестал быть доступен, снимается при применении', () => {
  // Патологический случай: очки урезали, а скин остался косметическим.
  const res = R.applyMatch({ xp: 0, skin: 'crest' }, { tasks: 1 });
  assert.strictEqual(res.profile.skin, 'plain', 'недоступный скин не остаётся надетым');
});

/* ---------- итог матча ядра ---------- */

test('ранги: итог игрока берётся из матча и совпадает со статистикой ядра', () => {
  const m = makeMatch({ seed: 77 });
  const crew = m.players.find((p) => !p.isImpostor);
  const other = m.players.find((p) => p !== crew && !p.isImpostor);
  const imp = m.players.find((p) => p.isImpostor);
  crew.stats.tasksDone = 4;
  crew.stats.reports = 1;
  crew.alive = true;
  m.result = { winner: 'crew', reason: 'tasks' };

  const st = R.statsFromMatch(m, crew.id);
  assert.strictEqual(st.tasks, 4);
  assert.strictEqual(st.reports, 1);
  assert.strictEqual(st.won, 1, 'экипаж победил');
  assert.strictEqual(st.survived, 1);
  assert.strictEqual(st.teamTasks, 1, 'победа по заданиям даёт командный бонус');

  const impStats = R.statsFromMatch(m, imp.id);
  assert.strictEqual(impStats.won, 0, 'саботажник проиграл');
  assert.strictEqual(R.statsFromMatch(m, 'нет-такого'), null);
  assert.ok(other, 'второй член экипажа есть');
});

test('ранги: голоса считаются верными/неверными в ядре, а не после матча', () => {
  const m = makeMatch({ seed: 78 });
  const imp = m.players.find((p) => p.isImpostor);
  const crewA = m.players.find((p) => !p.isImpostor);
  const crewB = m.players.find((p) => !p.isImpostor && p !== crewA);
  m.meeting = { phase: 'vote', votes: {}, votedCount: 0, chat: [] };
  M.castVote(m, crewA.id, imp.id);
  M.castVote(m, crewB.id, crewA.id);
  assert.strictEqual(crewA.stats.rightVotes, 1, 'голос в саботажника учтён');
  assert.strictEqual(crewB.stats.wrongVotes, 1, 'голос в своего учтён');
  const st = R.statsFromMatch(m, crewA.id);
  assert.strictEqual(st.rightVotes, 1);
  assert.strictEqual(st.votes, 1);
});

test('ранги: саботажи саботажника попадают в статистику', () => {
  const m = makeMatch({ seed: 79 });
  const imp = m.players.find((p) => p.isImpostor);
  m.time = 60;
  imp.sabotageReadyAt = 0;
  assert.strictEqual(M.action(m, imp.id, { type: 'sabotage', kind: 'lights' }).ok, true);
  assert.strictEqual(imp.stats.sabotages, 1, 'саботаж учтён в ядре');
  assert.strictEqual(R.statsFromMatch(m, imp.id).sabotages, 1);
});
