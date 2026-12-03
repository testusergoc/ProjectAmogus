'use strict';
/* ============================================================
 *  Реплеи матчей (issue #103).
 *  Запись кадров детерминированного матча, воспроизведение и
 *  защита от мусора/подделок при чтении из localStorage.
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
require(path.join(SRC, 'game', 'replay.js'));
const VP = globalThis.VP;
const M = VP.match;
const R = VP.replay;
VP.nav.build();

function playMatch(seed, seconds) {
  const m = M.createMatch({ seed, bots: 7, impostors: 1, localId: 'me' });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const rec = R.createRecorder(m);
  const inputs = {};
  const steps = Math.round((seconds || 40) * 60);
  for (let i = 0; i < steps && m.state !== M.STATE.END; i++) {
    inputs.me = { mx: Math.sin(i / 45), my: Math.cos(i / 55) };
    M.tick(m, M.DT, inputs);
    R.record(rec, m);
    if (m.events.length) m.events.length = 0;
  }
  R.finish(rec, m);
  return { m, rec };
}

test('реплей: запись идёт с шагом 10 Гц и хранит всех игроков', () => {
  const { m, rec } = playMatch(7, 12);
  assert.strictEqual(rec.v, R.VERSION);
  assert.strictEqual(rec.seed, 7);
  assert.strictEqual(rec.players.length, m.players.length, 'в заголовке все игроки');
  assert.ok(rec.frames.length >= 12 * R.HZ - 2, 'кадров примерно 10 в секунду: ' + rec.frames.length);
  assert.ok(rec.frames.length <= 12 * R.HZ + 4, 'лишних кадров нет');
  for (const f of rec.frames) {
    assert.strictEqual(f.x.length, m.players.length, 'координаты по каждому игроку');
    assert.strictEqual(f.y.length, m.players.length);
  }
  const d = R.duration(rec);
  assert.ok(d > 10 && d < 14, 'длительность записи: ' + d);
});

test('реплей: кадры монотонны и воспроизведение находит нужный момент', () => {
  const { rec } = playMatch(8, 15);
  for (let i = 1; i < rec.frames.length; i++) {
    assert.ok(rec.frames[i].t >= rec.frames[i - 1].t, 'время не идёт назад');
  }
  const mid = rec.frames[Math.floor(rec.frames.length / 2)];
  const i = R.indexAt(rec.frames, mid.t);
  assert.strictEqual(rec.frames[i].t, mid.t, 'точное время → свой кадр');
  assert.strictEqual(R.indexAt(rec.frames, -5), 0, 'до начала — первый кадр');
  assert.strictEqual(R.indexAt(rec.frames, 1e9), rec.frames.length - 1, 'после конца — последний');
});

test('реплей: viewAt отдаёт позиции между кадрами и не раскрывает роли', () => {
  const { m, rec } = playMatch(9, 10);
  const f0 = rec.frames[10];
  const f1 = rec.frames[11];
  const v = R.viewAt(rec, (f0.t + f1.t) / 2);
  assert.strictEqual(v.players.length, m.players.length);
  assert.ok(v.tasksTotal > 0, 'счётчик заданий есть');

  const imp = m.players.find((p) => p.isImpostor);
  const row = v.players.find((p) => p.id === imp.id);
  assert.strictEqual(row.role, 'unknown', 'живой саботажник не раскрыт во время матча');

  // Позиции интерполируются: середина между кадрами лежит между крайними.
  const a = v.players[0];
  const pa = f0.x[0], pb = f1.x[0];
  assert.ok(a.x >= Math.min(pa, pb) - 0.001 && a.x <= Math.max(pa, pb) + 0.001,
    'x в пределах соседних кадров: ' + a.x + ' ∈ [' + pa + ', ' + pb + ']');
  if (Math.abs(pb - pa) > 1) {
    assert.ok(Math.abs(a.x - pa) > 0.05 && Math.abs(a.x - pb) > 0.05,
      'это действительно середина, а не крайний кадр');
  }
});

test('реплей: кнопка «РОЛИ» может открыть роли и до конца матча', () => {
  const { rec } = playMatch(21, 6);
  const mid = rec.frames[Math.floor(rec.frames.length / 2)].t;
  const imp = rec.players.find((p) => p.isImpostor);
  assert.strictEqual(R.viewAt(rec, mid).players.find((p) => p.id === imp.id).role, 'unknown',
    'по умолчанию роли скрыты');
  assert.strictEqual(R.viewAt(rec, mid, { reveal: true }).players.find((p) => p.id === imp.id).role, 'impostor',
    'с флагом reveal роль видна');
});

test('реплей: после конца матча роли раскрываются и итог совпадает с матчем', () => {
  const m = M.createMatch({ seed: 11, bots: 7, impostors: 1 });
  M.beginRound(m);
  m.state = M.STATE.PLAY;
  const rec = R.createRecorder(m);
  // Добиваем задания, чтобы матч честно закончился победой экипажа.
  for (const p of m.players) if (!p.isImpostor) for (const t of p.tasks) t.done = true;
  M.tick(m, M.DT, {});
  R.record(rec, m);
  R.finish(rec, m);

  assert.deepStrictEqual(rec.result, { winner: 'crew', reason: 'tasks' }, 'итог записан');
  const end = R.viewAt(rec, R.duration(rec));
  assert.strictEqual(end.state, 'end');
  const imp = m.players.find((p) => p.isImpostor);
  assert.strictEqual(end.players.find((p) => p.id === imp.id).role, 'impostor',
    'после конца матча роль видна');
});

test('реплей: мусор вместо реплея не проходит валидацию', () => {
  const { rec } = playMatch(12, 6);
  for (const bad of [null, undefined, 'строка', 42, [], {}, { v: 99 }, { v: 1, players: [] }]) {
    assert.strictEqual(R.sanitizeReplay(bad), null, 'отклонено: ' + JSON.stringify(bad));
  }
  const ok = R.sanitizeReplay(rec);
  assert.ok(ok, 'свой реплей проходит');
  assert.strictEqual(ok.frames.length, rec.frames.length);
});

test('реплей: подделанные кадры чистятся, а не ломают рендер', () => {
  const { rec } = playMatch(13, 8);
  const evil = JSON.parse(JSON.stringify(rec));
  evil.players[0].hex = 'javascript:alert(1)';
  evil.players[0].name = 'x'.repeat(200);
  evil.frames[2] = { t: 'много', x: ['a', NaN], y: [null, {}], al: -1, task: [Infinity, 'x'], sab: [42, -3] };
  evil.frames.push(null);
  evil.frames.push({ t: 5 });          // нет координат
  const clean = R.sanitizeReplay(evil);
  assert.ok(clean, 'запись осталась валидной');
  assert.ok(/^#[0-9a-f]{3,8}$/i.test(clean.players[0].hex), 'цвет причёсан');
  assert.ok(clean.players[0].name.length <= 20, 'имя обрезано');
  for (const f of clean.frames) {
    assert.ok(Number.isFinite(f.t), 'время числовое');
    for (const v of f.x.concat(f.y)) assert.ok(Number.isFinite(v), 'координаты конечны');
    assert.ok(f.al >= 0, 'маска живых неотрицательна');
    assert.ok(f.sab[1] >= 0, 'таймер саботажа неотрицательный');
  }
  // Кадры отсортированы по времени — мусорный порядок не ломает поиск.
  for (let i = 1; i < clean.frames.length; i++) assert.ok(clean.frames[i].t >= clean.frames[i - 1].t);
  const view = R.viewAt(clean, 3);
  assert.strictEqual(view.players.length, clean.players.length, 'вид собирается из чистых данных');
});

test('реплей: описание для экрана итогов', () => {
  const { rec } = playMatch(14, 65);
  const text = R.describe(rec);
  assert.match(text, /^1:0\d · 8 игроков$/, 'формат «м:сс · N игроков»: ' + text);
  assert.strictEqual(R.describe(null), '');
});

test('реплей: запись того же seed совпадает кадр в кадр', () => {
  const a = playMatch(555, 20).rec;
  const b = playMatch(555, 20).rec;
  assert.strictEqual(a.frames.length, b.frames.length, 'одинаковое число кадров');
  assert.deepStrictEqual(a.frames[a.frames.length - 1], b.frames[b.frames.length - 1],
    'последний кадр идентичен — реплей воспроизводим');
  assert.deepStrictEqual(a.players.map((p) => p.id), b.players.map((p) => p.id), 'состав тот же');
});
