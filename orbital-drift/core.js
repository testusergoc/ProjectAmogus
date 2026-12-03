/* ============================================================
 *  ORBITAL DRIFT · HELIOS RING
 *  Детерминированное ядро без DOM: гравитация, тяга, стыковка.
 *  Работает в браузере (window.OrbitalDrift) и в Node (require).
 *
 *  Почему фиксированный шаг: интеграция гравитации на переменном dt
 *  даёт разный результат на разных мониторах, и «одинаковый уровень»
 *  проходится по-разному. Здесь время копится, а физика всегда идёт
 *  шагами STEP — реплей и предпросмотр траектории совпадают с игрой.
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OrbitalDrift = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STEP = 1 / 120;            // секунд на шаг физики
  const PROBE_R = 5;               // радиус зонда
  const SURFACE_G = 480;           // ускорение у поверхности планеты, px/с²
  const G = SURFACE_G;             // совместимость: прежнее имя константы
  const MAX_THRUST = 420;          // ускорение двигателя, px/с²
  const FUEL = 120;                // полный бак
  const FUEL_RATE = 14;            // расход в секунду при полной тяге
  const LEVEL_TIME = 42;           // секунд на уровень
  const LEVELS = 5;
  const WORLD = { w: 900, h: 620 };
  const MARGIN = 260;              // за этой границей зонд считается улетевшим
  const START_LIVES = 3;
  const DOCK_SPEED = 190;          // слишком быстрое сближение — удар, а не стыковка

  function makeRng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function levelRng(seed, level) {
    return makeRng(((seed >>> 0) ^ Math.imul(level + 1, 0x9E3779B1)) >>> 0);
  }

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  /**
   * Уровень по seed и номеру. Гарантии, которые проверяют тесты:
   * старт и док не пересекаются с планетами, док в пределах мира,
   * планеты не накрывают старт и друг друга.
   */
  function generateLevel(seed, level) {
    const rng = levelRng(seed, level);
    const planets = [];
    const count = Math.min(5, 2 + Math.floor(level / 2)); // 2,2,3,3,4
    const start = { x: 110, y: WORLD.h - 120 };
    const goal = { x: WORLD.w - 140, y: 120 + Math.round(rng() * 60), r: 26 };

    // Коридор «старт → док» не должен быть перекрыт: игрок вправе пройти
    // уровень почти по прямой, а гравитация уже добавит дугу. Чем выше
    // уровень, тем ближе планеты подходят к линии — но не наезжают на неё.
    const corridorGap = Math.max(30, 90 - level * 12);
    const lineDist = (px, py) => {
      const ax = start.x, ay = start.y, bx = goal.x, by = goal.y;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1;
      const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };

    const freeSpot = (r, minFromStart, minFromGoal) => {
      for (let tries = 0; tries < 240; tries++) {
        const p = {
          x: 220 + Math.round(rng() * (WORLD.w - 400)),
          y: 90 + Math.round(rng() * (WORLD.h - 260)),
          r,
        };
        if (Math.hypot(p.x - start.x, p.y - start.y) < minFromStart + r) continue;
        if (Math.hypot(p.x - goal.x, p.y - goal.y) < minFromGoal + r) continue;
        if (lineDist(p.x, p.y) < r + corridorGap) continue;
        let ok = true;
        for (const q of planets) {
          if (Math.hypot(p.x - q.x, p.y - q.y) < (p.r + q.r) * 1.7) { ok = false; break; }
        }
        if (ok) return p;
      }
      return null;
    };

    for (let i = 0; i < count; i++) {
      const r = 26 + Math.round(rng() * (18 + level * 4));
      const spot = freeSpot(r, 70, 90);
      if (!spot) continue;
      // Первые доки — мягче: масса планет растёт к концу кольца,
      // чтобы новичок успел понять управление, а не сгорел на первом уровне.
      const ramp = Math.min(1, 0.62 + 0.1 * level);
      planets.push({
        x: spot.x, y: spot.y, r,
        mass: Math.round((0.7 + rng() * 0.6) * ramp * 100) / 100,
        hue: Math.round(rng() * 360),
      });
    }

    return {
      seed: (seed >>> 0),
      level,
      world: { w: WORLD.w, h: WORLD.h },
      start: { x: start.x, y: start.y, r: 16 },
      goal: { x: goal.x, y: goal.y, r: goal.r },
      planets,
      // Начальная скорость — «выстрел» в сторону дока, чтобы уровень был
      // проходим без идеальной траектории, но с гравитационной поправкой.
      launch: {
        vx: 150 + Math.round(rng() * 40),
        vy: -60 - Math.round(rng() * 30),
      },
    };
  }

  function createGame(opts) {
    const options = opts || {};
    const seed = options.seed == null ? (Date.now() >>> 0) : (options.seed >>> 0);
    const state = {
      seed,
      levels: Math.max(1, options.levels || LEVELS),
      level: 1,
      lives: START_LIVES,
      score: 0,
      bestRun: 0,
      status: 'flying',      // flying | docked | crashed | drifted | timeout | won | lost
      message: '',
      time: LEVEL_TIME,
      acc: 0,
      steps: 0,
      probe: { x: 0, y: 0, vx: 0, vy: 0 },
      thrust: { x: 0, y: 0 },
      fuel: FUEL,
      map: null,
      trail: [],
      history: [],
      lastEvent: null,
    };
    beginLevel(state, 1);
    return state;
  }

  function beginLevel(state, level) {
    state.level = clamp(Math.floor(level), 1, state.levels);
    state.map = generateLevel(state.seed, state.level);
    state.probe = {
      x: state.map.start.x,
      y: state.map.start.y,
      vx: state.map.launch.vx,
      vy: state.map.launch.vy,
    };
    state.fuel = FUEL;
    state.time = LEVEL_TIME;
    state.acc = 0;
    state.thrust = { x: 0, y: 0 };
    state.status = 'flying';
    state.message = 'Зонд на орбите. Стыковка — жёлтое кольцо.';
    state.trail = [{ x: state.probe.x, y: state.probe.y }];
    state.lastEvent = null;
    return state;
  }

  /**
   * Суммарное ускорение в точке: гравитация всех планет.
   *
   * Сила нормирована по поверхности планеты, а не по «сырому» GM:
   * у поверхности ускорение ≈ SURFACE_G * mass, дальше падает как 1/d².
   * Так планеты любого радиуса ведут себя одинаково предсказуемо, а
   * смягчение в центре не выстреливает зонд за карту за один шаг.
   */
  function gravityAt(map, x, y) {
    let ax = 0, ay = 0;
    for (const p of map.planets) {
      const dx = p.x - x, dy = p.y - y;
      const d = Math.max(Math.hypot(dx, dy), p.r * 0.55);
      const strength = (SURFACE_G * (p.mass == null ? 1 : p.mass)) * (p.r * p.r) / (d * d);
      ax += (dx / d) * strength;
      ay += (dy / d) * strength;
    }
    return { x: ax, y: ay };
  }

  /**
   * Управление: вектор тяги (нормируется по модулю 1) и доля газа.
   * Возвращает фактическую долю после расхода топлива.
   */
  function setThrust(state, x, y) {
    let tx = num(x), ty = num(y);
    const len = Math.hypot(tx, ty);
    if (len > 1) { tx /= len; ty /= len; }
    state.thrust.x = tx;
    state.thrust.y = ty;
    return { x: tx, y: ty, len: Math.min(1, len) };
  }

  function finishLevel(state, status, message) {
    state.status = status;
    state.message = message;
    state.lastEvent = { status, level: state.level, time: state.time, fuel: state.fuel };
    if (status === 'docked') {
      // Награда: база, остаток топлива, остаток времени и точность.
      const dist = Math.hypot(state.probe.x - state.map.goal.x, state.probe.y - state.map.goal.y);
      const precision = Math.max(0, Math.round((1 - dist / state.map.goal.r) * 150));
      const points = 500 + Math.round(state.fuel) * 3 + Math.round(state.time) * 8 + precision;
      state.score += points;
      state.history.push({ level: state.level, ok: true, points, fuel: Math.round(state.fuel), time: Math.round(state.time) });
      state.lastEvent.points = points;
    } else if (status === 'crashed' || status === 'drifted' || status === 'timeout') {
      state.lives -= 1;
      state.history.push({ level: state.level, ok: false, points: 0, fuel: Math.round(state.fuel), time: Math.round(state.time) });
      if (state.lives <= 0) {
        state.status = 'lost';
        state.message = 'Зонд потерян. Смена закрыта: ' + state.score + ' очков.';
        state.lastEvent = { status: 'lost', level: state.level, points: 0 };
      }
    }
    return state;
  }

  /** Один шаг физики фиксированной длины. */
  function stepOnce(state) {
    const p = state.probe;
    const g = gravityAt(state.map, p.x, p.y);
    const thrustLen = Math.hypot(state.thrust.x, state.thrust.y);
    let tx = 0, ty = 0;
    if (thrustLen > 1e-6 && state.fuel > 0) {
      const str = Math.min(1, thrustLen);
      tx = (state.thrust.x / Math.max(thrustLen, 1e-6)) * MAX_THRUST * str;
      ty = (state.thrust.y / Math.max(thrustLen, 1e-6)) * MAX_THRUST * str;
      state.fuel = Math.max(0, state.fuel - FUEL_RATE * str * STEP);
    }
    // Полунеявный Эйлер: сначала скорость, потом позиция — устойчивее
    // явного и не «разгоняет» орбиту, как это делает простой Эйлер.
    p.vx += (g.x + tx) * STEP;
    p.vy += (g.y + ty) * STEP;
    p.x += p.vx * STEP;
    p.y += p.vy * STEP;
    state.time = Math.max(0, state.time - STEP);
    state.steps += 1;

    // След: точка не чаще, чем каждый пятый шаг (иначе массив растёт).
    if (state.steps % 5 === 0) {
      state.trail.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
      if (state.trail.length > 420) state.trail.shift();
    }

    // Столкновение с планетой.
    for (const pl of state.map.planets) {
      const d = Math.hypot(p.x - pl.x, p.y - pl.y);
      if (d <= pl.r + PROBE_R) {
        return finishLevel(state, 'crashed', 'Зонд разбился о планету.');
      }
    }
    // Стыковка: важно погасить скорость, иначе это удар, а не стыковка.
    const goal = state.map.goal;
    const dg = Math.hypot(p.x - goal.x, p.y - goal.y);
    if (dg <= goal.r) {
      const speed = Math.hypot(p.vx, p.vy);
      if (speed > DOCK_SPEED) {
        return finishLevel(state, 'crashed', 'Слишком быстро для стыковки: ' + Math.round(speed) + ' м/с.');
      }
      return finishLevel(state, 'docked', 'Стыковка! Топливо ' + Math.round(state.fuel) + '%.');
    }
    // Улетел за пределы карты.
    const m = MARGIN;
    if (p.x < -m || p.y < -m || p.x > state.map.world.w + m || p.y > state.map.world.h + m) {
      return finishLevel(state, 'drifted', 'Зонд ушёл в открытый космос.');
    }
    if (state.time <= 0) {
      return finishLevel(state, 'timeout', 'Время вышло: топливо догорело, цель далеко.');
    }
    return state;
  }

  /** Продвигает физику на dt (копится и режется на шаги STEP). */
  function tick(state, dt) {
    if (state.status !== 'flying') return state;
    state.acc += clamp(num(dt), 0, 0.25);
    let guard = 0;
    while (state.acc >= STEP && state.status === 'flying' && guard < 64) {
      stepOnce(state);
      state.acc -= STEP;
      guard++;
    }
    return state;
  }

  /** Следующий уровень (или итог смены) после стыковки/провала. */
  function advance(state) {
    if (state.status === 'docked') {
      if (state.level >= state.levels) {
        state.status = 'won';
        state.bestRun = Math.max(state.bestRun, state.score);
        state.message = 'Все доки пройдены. ' + state.score + ' очков.';
        return state;
      }
      beginLevel(state, state.level + 1);
      return state;
    }
    if (state.status === 'crashed' || state.status === 'drifted' || state.status === 'timeout') {
      // Попытка повторяется: жизни уже списаны в finishLevel.
      beginLevel(state, state.level);
      return state;
    }
    return state;
  }

  /**
   * Предпросмотр траектории: та же физика, но на копии состояния.
   * Нужен для «прицела» на клиенте и для теста совпадения с реальным ходом.
   */
  function predict(state, steps, opts) {
    const options = opts || {};
    const copy = {
      probe: { x: state.probe.x, y: state.probe.y, vx: state.probe.vx, vy: state.probe.vy },
      thrust: { x: options.thrustX == null ? state.thrust.x : num(options.thrustX),
        y: options.thrustY == null ? state.thrust.y : num(options.thrustY) },
      fuel: options.fuel == null ? state.fuel : num(options.fuel),
      time: state.time,
      acc: 0,
      steps: 0,
      trail: [],
      map: state.map,
      level: state.level,
      lives: state.lives,
      score: state.score,
      levels: state.levels,
      history: [],
      status: 'flying',
      message: '',
      lastEvent: null,
      seed: state.seed,
    };
    const out = [{ x: copy.probe.x, y: copy.probe.y }];
    const n = Math.max(0, Math.min(4000, Math.floor(steps || 0)));
    for (let i = 0; i < n && copy.status === 'flying'; i++) {
      stepOnce(copy);
      if (i % 6 === 0) out.push({ x: copy.probe.x, y: copy.probe.y });
      if (copy.status !== 'flying') break;
    }
    return { points: out, status: copy.status };
  }

  /** Есть ли впереди столкновение (для подсветки опасности в HUD). */
  function threatAhead(state, steps) {
    const p = predict(state, steps || 90);
    return p.status === 'crashed' ? p : null;
  }

  function speedOf(state) {
    return Math.hypot(state.probe.vx, state.probe.vy);
  }

  function fuelPct(state) {
    return Math.round((state.fuel / FUEL) * 100);
  }

  return {
    STEP, PROBE_R, G, MAX_THRUST, FUEL, FUEL_RATE, LEVEL_TIME, LEVELS,
    WORLD, START_LIVES, DOCK_SPEED,
    makeRng, generateLevel, createGame, beginLevel, gravityAt, setThrust,
    stepOnce, tick, advance, predict, threatAhead, speedOf, fuelPct,
  };
});
