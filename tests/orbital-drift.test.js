'use strict';
/* Тесты ядра ORBITAL DRIFT: детерминизм, геометрия уровня, физика,
 * стыковка, провалы, прогноз и шаг фиксированной длины. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const OD = require(path.join(__dirname, '..', 'orbital-drift', 'core.js'));

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

/** Автопилот «опытного пилота»: тормозит у дока и обходит планеты. */
function pilot(state) {
  const p = state.probe;
  const goal = state.map.goal;
  const dx = goal.x - p.x, dy = goal.y - p.y;
  const d = Math.hypot(dx, dy) || 1;
  const want = Math.min(170, Math.max(50, d * 0.9));
  let ax = (dx / d) * want - p.vx;
  let ay = (dy / d) * want - p.vy;
  for (const pl of state.map.planets) {
    const qx = p.x - pl.x, qy = p.y - pl.y;
    const qd = Math.hypot(qx, qy) || 1;
    if (qd < pl.r + 90) {
      const w = ((pl.r + 90 - qd) / 90) * 260;
      ax += (qx / qd) * w;
      ay += (qy / qd) * w;
    }
  }
  return { x: ax, y: ay };
}

function flyUntilStop(state, limitSteps) {
  const limit = limitSteps || 120 * 60;
  for (let i = 0; i < limit && state.status === 'flying'; i++) {
    const t = pilot(state);
    OD.setThrust(state, t.x, t.y);
    OD.tick(state, 1 / 60);
  }
  return state;
}

test('Orbital: генерация уровня детерминирована seed и номером', () => {
  const a = OD.generateLevel(777, 2);
  const b = OD.generateLevel(777, 2);
  const c = OD.generateLevel(777, 3);
  assert.deepStrictEqual(a.planets, b.planets);
  assert.strictEqual(a.goal.x, b.goal.x);
  assert.notStrictEqual(JSON.stringify(a.planets), JSON.stringify(c.planets));
});

test('Orbital: на уровне коридор старт→док свободен, планеты не наезжают друг на друга', () => {
  for (const seed of [1, 42, 900, 31337]) {
    for (let level = 1; level <= OD.LEVELS; level++) {
      const map = OD.generateLevel(seed, level);
      const { start, goal, planets } = map;
      assert.ok(goal.x > 0 && goal.x < map.world.w && goal.y > 0 && goal.y < map.world.h, 'док в мире');
      // Планеты не перекрывают старт и док.
      for (const p of planets) {
        assert.ok(dist(p, start) > p.r + OD.PROBE_R, 'seed ' + seed + ': планета не на старте');
        assert.ok(dist(p, goal) > p.r + goal.r, 'seed ' + seed + ': планета не на доке');
      }
      // Планеты не слипаются.
      for (let i = 0; i < planets.length; i++) {
        for (let j = i + 1; j < planets.length; j++) {
          assert.ok(dist(planets[i], planets[j]) > planets[i].r + planets[j].r, 'планеты раздельны');
        }
      }
      // Коридор: ни одна планета не пересекает отрезок старт→док.
      const ax = start.x, ay = start.y, bx = goal.x, by = goal.y;
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      for (const p of planets) {
        const t = Math.max(0, Math.min(1, ((p.x - ax) * (bx - ax) + (p.y - ay) * (by - ay)) / len2));
        const cx = ax + t * (bx - ax), cy = ay + t * (by - ay);
        assert.ok(Math.hypot(p.x - cx, p.y - cy) > p.r, 'seed ' + seed + '/ур.' + level + ': коридор свободен');
      }
    }
  }
});

test('Orbital: гравитация направлена к планете и убывает с расстоянием', () => {
  const map = { planets: [{ x: 0, y: 0, r: 40, mass: 1, hue: 0 }] };
  const near = OD.gravityAt(map, 100, 0);
  const far = OD.gravityAt(map, 400, 0);
  assert.ok(near.x < 0, 'тянет к планете (влево)');
  assert.ok(Math.abs(near.x) > Math.abs(far.x), 'вблизи сильнее');
  const side = OD.gravityAt(map, 0, 100);
  assert.ok(Math.abs(side.x) < 1e-9 && side.y < 0, 'по оси — без боковой компоненты');
});

test('Orbital: гравитация у поверхности сопоставима с тягой, а не декоративна', () => {
  // Защита от регрессии: при слабой гравитации уровень проходится по прямой
  // за секунды и вся механика дока становится бессмысленной.
  const map = { planets: [{ x: 0, y: 0, r: 40, mass: 1, hue: 0 }] };
  const near = OD.gravityAt(map, 42, 0);
  const g = Math.hypot(near.x, near.y);
  assert.ok(g > OD.MAX_THRUST * 0.2, 'у поверхности тянет заметно: ' + g.toFixed(0));
  assert.ok(g < OD.MAX_THRUST * 6, 'но не срывает зонд мгновенно: ' + g.toFixed(0));
  // Зонд, отпущенный у планеты, должен набирать скорость к ней.
  const game = OD.createGame({ seed: 5 });
  game.map.planets = [{ x: game.probe.x + 120, y: game.probe.y, r: 30, mass: 1, hue: 0 }];
  game.probe.vx = 0; game.probe.vy = 0; game.fuel = 0;
  OD.setThrust(game, 0, 0);
  const v0 = OD.speedOf(game);
  for (let i = 0; i < 30; i++) OD.stepOnce(game);
  assert.ok(OD.speedOf(game) > v0, 'гравитация разгоняет зонд');
});

test('Orbital: тяга нормируется и жжёт топливо, без топлива не работает', () => {
  const g = OD.createGame({ seed: 5 });
  const before = g.fuel;
  const t = OD.setThrust(g, 100, 0);
  assert.ok(Math.abs(t.x - 1) < 1e-9, 'вектор нормирован');
  OD.tick(g, 0.5);
  assert.ok(g.fuel < before, 'топливо израсходовано');
  g.fuel = 0;
  const vx = g.probe.vx;
  OD.setThrust(g, 1, 0);
  OD.stepOnce(g);
  assert.ok(g.probe.vx !== vx, 'скорость всё равно меняется гравитацией, но не тягой');
  assert.strictEqual(g.fuel, 0, 'топливо не уходит в минус');
});

test('Orbital: опытный пилот проходит уровень 1 стыковкой', () => {
  const g = OD.createGame({ seed: 8 });
  flyUntilStop(g);
  assert.strictEqual(g.status, 'docked', 'статус ' + g.status + ': ' + g.message);
  assert.ok(g.score > 0, 'очки начислены');
  assert.ok(OD.speedOf(g) <= OD.DOCK_SPEED, 'скорость на стыковке в допуске');
});

test('Orbital: наивная тяга строго к доку разбивает зонд', () => {
  const g = OD.createGame({ seed: 8 });
  for (let i = 0; i < 120 * 60 && g.status === 'flying'; i++) {
    OD.setThrust(g, g.map.goal.x - g.probe.x, g.map.goal.y - g.probe.y);
    OD.tick(g, 1 / 60);
  }
  assert.notStrictEqual(g.status, 'docked', 'без торможения стыковка не должна удаваться');
  assert.ok(['crashed', 'drifted', 'timeout'].includes(g.status), 'провал физический: ' + g.status);
});

test('Orbital: быстрое сближение — удар, медленное — стыковка', () => {
  const fast = OD.createGame({ seed: 3 });
  fast.map.planets = [];           // убираем гравитацию, проверяем только порог
  fast.fuel = 0;
  const goal = fast.map.goal;
  fast.probe.x = goal.x - 10;
  fast.probe.y = goal.y;
  fast.probe.vx = OD.DOCK_SPEED + 90;
  fast.probe.vy = 0;
  OD.stepOnce(fast);
  assert.strictEqual(fast.status, 'crashed');
  assert.strictEqual(fast.lives, OD.START_LIVES - 1, 'жизнь списана');

  const slow = OD.createGame({ seed: 3 });
  slow.map.planets = [];
  slow.fuel = 0;
  slow.probe.x = goal.x - 10;
  slow.probe.y = goal.y;
  slow.probe.vx = 60;
  slow.probe.vy = 0;
  OD.stepOnce(slow);
  assert.strictEqual(slow.status, 'docked');
  assert.ok(slow.score > 0);
});

test('Orbital: улёт за границу и таймаут закрывают попытку, три провала — смена', () => {
  const g = OD.createGame({ seed: 11 });
  g.map.planets = [];
  g.probe.x = g.map.world.w + 400;
  g.probe.vx = 500;
  OD.stepOnce(g);
  assert.strictEqual(g.status, 'drifted');
  assert.strictEqual(g.lives, 2);

  OD.advance(g);
  assert.strictEqual(g.status, 'flying', 'после провала — новый заход');
  assert.strictEqual(g.level, 1, 'тот же уровень');

  g.time = 0.001;
  OD.tick(g, 0.1);
  assert.strictEqual(g.status, 'timeout');
  OD.advance(g);
  g.time = 0.001;
  OD.tick(g, 0.1);
  assert.strictEqual(g.status, 'lost', 'три жизни кончились');
  assert.ok(g.lives <= 0);
});

test('Orbital: стыковка на последнем уровне даёт победу и рекорд', () => {
  const g = OD.createGame({ seed: 21, levels: 1 });
  g.map.planets = [];
  g.probe.x = g.map.goal.x - 8;
  g.probe.y = g.map.goal.y;
  g.probe.vx = 40; g.probe.vy = 0;
  OD.stepOnce(g);
  assert.strictEqual(g.status, 'docked');
  OD.advance(g);
  assert.strictEqual(g.status, 'won');
  assert.strictEqual(g.bestRun, g.score);
});

test('Orbital: физика идёт фиксированным шагом и не зависит от частоты кадров', () => {
  const a = OD.createGame({ seed: 99 });
  const b = OD.createGame({ seed: 99 });
  for (let i = 0; i < 120; i++) OD.tick(a, 1 / 60);   // ровно 2 секунды мелкими кадрами
  for (let i = 0; i < 30; i++) OD.tick(b, 1 / 15);    // те же 2 секунды крупными
  assert.strictEqual(a.steps, b.steps, 'одинаковое число шагов физики');
  assert.ok(Math.abs(a.probe.x - b.probe.x) < 1e-6, 'позиция совпадает');
  assert.ok(Math.abs(a.probe.y - b.probe.y) < 1e-6, 'позиция совпадает по y');
});

test('Orbital: прогноз траектории совпадает с реальным полётом на копии состояния', () => {
  const g = OD.createGame({ seed: 64 });
  OD.setThrust(g, 0.4, -0.6);
  const predicted = OD.predict(g, 240);
  const real = OD.createGame({ seed: 64 });
  OD.setThrust(real, 0.4, -0.6);
  for (let i = 0; i < 240; i++) OD.stepOnce(real);
  assert.strictEqual(predicted.status, real.status);
  assert.ok(Math.abs(predicted.points[predicted.points.length - 1].x - real.probe.x) < 40,
    'конец прогноза близок к реальной точке');
  assert.strictEqual(g.steps, 0, 'исходное состояние не изменилось');
});

test('Orbital: threatAhead видит планету по курсу и молчит на чистом пути', () => {
  const g = OD.createGame({ seed: 5 });
  g.map.planets = [{ x: g.probe.x + 60, y: g.probe.y, r: 30, mass: 1, hue: 0 }];
  g.fuel = 0;
  assert.ok(OD.threatAhead(g, 90), 'столкновение предсказано');
  g.map.planets = [];
  assert.strictEqual(OD.threatAhead(g, 90), null, 'чистый путь');
});
