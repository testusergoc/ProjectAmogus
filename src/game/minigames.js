/* ============================================================
 *  VOID PROTOCOL — minigames.js
 *  Пять мини-игр заданий + сброс освещения.
 *  Чистая логика без DOM: renderer читает состояние, UI шлёт input.
 *  Каждая фабрика: create(rng) -> {type, title, hint, solved, t, update(dt), input(ev), render(ctx, rect), ...}
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const U = VP.util;

  const WIRES = ['#ff4d6d', '#4dc9ff', '#ffd166', '#7ee081', '#c77dff'];

  /* ---------- Проводка ---------- */
  function createWires(rng) {
    const count = 4;
    const palette = rng.shuffle(WIRES.slice()).slice(0, count);
    const left = palette.map((color, i) => ({ color, y: 0.14 + i * (0.72 / (count - 1)) }));
    const right = rng.shuffle(palette.map((color, i) => ({ color, y: 0.14 + i * (0.72 / (count - 1)) })));
    const connected = {}; // color -> true
    return {
      type: 'wires',
      title: 'Проводка',
      hint: 'Потяните провод от контакта к контакту того же цвета',
      solved: false, t: 0,
      left, right, connected,
      drag: null,      // {color, x, y}
      sparks: [],
      update(dt) {
        this.t += dt;
        for (const s of this.sparks) s.life -= dt;
        this.sparks = this.sparks.filter((s) => s.life > 0);
      },
      /** Координаты терминалов в нормированном пространстве [0..1]x[0..1]. */
      leftPort(i) { return { x: 0.13, y: this.left[i].y }; },
      rightPort(i) { return { x: 0.87, y: this.right[i].y }; },
      startDrag(px, py) {
        for (let i = 0; i < this.left.length; i++) {
          const p = this.leftPort(i);
          if (U.dist(px, py, p.x, p.y) < 0.09 && !this.connected[this.left[i].color]) {
            this.drag = { color: this.left[i].color, x: px, y: py };
            return true;
          }
        }
        return false;
      },
      moveDrag(px, py) {
        if (!this.drag) return;
        this.drag.x = px; this.drag.y = py;
        for (let i = 0; i < this.right.length; i++) {
          const p = this.rightPort(i);
          if (this.right[i].color === this.drag.color && U.dist(px, py, p.x, p.y) < 0.1) {
            this.connected[this.drag.color] = true;
            this.spark(p.x, p.y, this.drag.color);
            this.drag = null;
            if (Object.keys(this.connected).length === this.left.length) this.solved = true;
            return;
          }
        }
      },
      endDrag() {
        if (this.drag) {
          this.spark(this.drag.x, this.drag.y, '#ff6b6b', 0.35);
          this.drag = null;
        }
      },
      spark(x, y, color, life) { this.sparks.push({ x, y, color, life: life || 0.6, max: life || 0.6 }); },
    };
  }

  /* ---------- Сканирование (провести по контуру) ---------- */
  function createSwipe(rng) {
    // Ломаная из 5 узлов, слева направо.
    const nodes = [];
    let x = 0.12, y = rng.range(0.35, 0.65);
    for (let i = 0; i < 5; i++) {
      nodes.push({ x, y });
      x += 0.19;
      y = U.clamp(y + rng.range(-0.28, 0.28), 0.2, 0.8);
    }
    // Узлы не меняются: длины сегментов считаем один раз, а не на каждый
    // указатель pointermove (их десятки в секунду) и не на каждый кадр.
    const segLens = [];
    let totalLen = 0;
    for (let i = 0; i < nodes.length - 1; i++) {
      const len = U.dist(nodes[i].x, nodes[i].y, nodes[i + 1].x, nodes[i + 1].y);
      segLens.push(len);
      totalLen += len;
    }
    return {
      type: 'swipe',
      title: 'Сканирование',
      hint: 'Проведите по всей линии, не сходя с неё',
      solved: false, t: 0,
      nodes,
      segLens,
      totalLen,
      progress: 0, // 0..1 вдоль ломаной
      active: false,
      failed: 0,
      update(dt) { this.t += dt; if (this.failed > 0) this.failed -= dt; },
      /** Ближайшая точка на ломаной: {t (0..1), dist} */
      project(px, py) {
        let acc = 0, best = { t: 0, dist: Infinity, x: 0, y: 0 };
        for (let i = 0; i < this.nodes.length - 1; i++) {
          const a = this.nodes[i], b = this.nodes[i + 1];
          const len = this.segLens[i];
          const dx = b.x - a.x, dy = b.y - a.y;
          const u = U.clamp(((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
          const qx = a.x + dx * u, qy = a.y + dy * u;
          const d = U.dist(px, py, qx, qy);
          if (d < best.dist) best = { t: (acc + len * u) / (this.totalLen || 1), dist: d, x: qx, y: qy };
          acc += len;
        }
        return best;
      },
      start(px, py) {
        const p = this.project(px, py);
        if (p.dist < 0.05 && p.t < 0.12) { this.active = true; this.progress = p.t; return true; }
        this.failed = 0.5;
        return false;
      },
      move(px, py) {
        if (!this.active) return;
        const p = this.project(px, py);
        if (p.dist > 0.075) { this.active = false; this.progress = 0; this.failed = 0.6; return; }
        this.progress = Math.max(this.progress, p.t);
        if (this.progress >= 0.995) { this.solved = true; this.active = false; }
      },
      end() { this.active = false; },
    };
  }

  /* ---------- Удержание кнопки ---------- */
  function createHold(rng, seconds) {
    const need = seconds || rng.range(1.6, 2.6);
    return {
      type: 'hold',
      title: 'Калибровка',
      hint: 'Удерживайте кнопку, пока шкала не заполнится',
      solved: false, t: 0,
      need, progress: 0, holding: false,
      update(dt) {
        this.t += dt;
        if (this.holding && !this.solved) {
          this.progress = Math.min(1, this.progress + dt / this.need);
          if (this.progress >= 1) this.solved = true;
        } else if (!this.holding && !this.solved) {
          this.progress = Math.max(0, this.progress - dt * 0.55);
        }
      },
      press() { this.holding = true; },
      release() { this.holding = false; },
    };
  }

  /* ---------- Астероиды ---------- */
  function createAsteroids(rng) {
    const count = 6;
    const targets = [];
    for (let i = 0; i < count; i++) {
      let x, y, ok = false, tries = 0;
      while (!ok && tries++ < 40) {
        x = rng.range(0.14, 0.86); y = rng.range(0.16, 0.84);
        ok = targets.every((t) => U.dist(x, y, t.x, t.y) > 0.2);
      }
      targets.push({ x, y, r: rng.range(0.045, 0.075), dead: false, born: i * 0.12, wob: rng() * 6.28 });
    }
    return {
      type: 'asteroids',
      title: 'Турель',
      hint: 'Наведитесь и уничтожьте все астероиды',
      solved: false, t: 0,
      targets, shots: [], aimX: 0.5, aimY: 0.5,
      remaining() { return this.targets.filter((t) => !t.dead).length; },
      update(dt) {
        this.t += dt;
        for (const s of this.shots) s.life -= dt;
        this.shots = this.shots.filter((s) => s.life > 0);
      },
      aim(px, py) { this.aimX = px; this.aimY = py; },
      shoot(px, py) {
        this.aimX = px; this.aimY = py;
        let hit = false;
        for (const t of this.targets) {
          if (t.dead || this.t < t.born) continue;
          if (U.dist(px, py, t.x, t.y) < t.r * 1.15) {
            t.dead = true; hit = true;
            this.shots.push({ x: t.x, y: t.y, life: 0.5, max: 0.5 });
            break;
          }
        }
        if (!hit) this.shots.push({ x: px, y: py, life: 0.25, max: 0.25, miss: true });
        if (this.remaining() === 0) this.solved = true;
        return hit;
      },
    };
  }

  /* ---------- «Саймон»: повторить мигание ---------- */
  function createSimon(rng, length) {
    const buttons = [
      { color: '#ff4d6d', label: 'А' },
      { color: '#4dc9ff', label: 'Б' },
      { color: '#ffd166', label: 'В' },
      { color: '#7ee081', label: 'Г' },
    ];
    const len = length || 5;
    const seq = [];
    for (let i = 0; i < len; i++) seq.push(rng.int(0, 3));
    return {
      type: 'simon',
      title: 'Коды',
      hint: 'Запомните и повторите последовательность',
      solved: false, t: 0,
      buttons, seq, input: [],
      state: 'watch',  // watch | input
      flashIndex: -1, flashTimer: 0, playIndex: 0, playDelay: 0.7,
      // Сколько ещё гореть кнопке, нажатой игроком (input-фаза).
      flashHold: 0,
      errorFlash: 0,
      update(dt) {
        this.t += dt;
        if (this.errorFlash > 0) this.errorFlash -= dt;
        if (this.state === 'input' && this.flashHold > 0) {
          this.flashHold -= dt;
          if (this.flashHold <= 0) this.flashIndex = -1;
        }
        if (this.state === 'watch') {
          this.playDelay -= dt;
          if (this.playDelay <= 0) {
            if (this.playIndex >= this.seq.length) {
              this.state = 'input';
              this.flashIndex = -1;
            } else {
              this.flashIndex = this.seq[this.playIndex];
              this.flashTimer += dt;
              if (this.flashTimer > 0.42) {
                this.flashTimer = 0;
                this.flashIndex = -1;
                this.playIndex++;
                this.playDelay = 0.22;
              }
            }
          }
        }
      },
      press(i) {
        if (this.state !== 'input' || this.solved) return false;
        this.flashIndex = i;
        this.flashHold = 0.18;
        if (this.seq[this.input.length] === i) {
          this.input.push(i);
          if (this.input.length === this.seq.length) { this.solved = true; this.state = 'done'; }
          return true;
        }
        // Ошибка — начинаем заново.
        this.input = [];
        this.errorFlash = 0.6;
        this.flashHold = 0;
        this.state = 'watch';
        this.playIndex = 0;
        this.playDelay = 0.8;
        this.flashTimer = 0;
        return false;
      },
    };
  }

  /* ---------- Уборка вентиляции ---------- */
  function createCleaning(rng) {
    const spots = [];
    for (let i = 0; i < 5; i++) {
      let x, y, ok = false, tries = 0;
      while (!ok && tries++ < 40) {
        x = rng.range(0.15, 0.85); y = rng.range(0.2, 0.8);
        ok = spots.every((s) => U.dist(x, y, s.x, s.y) > 0.18);
      }
      spots.push({ x, y, r: rng.range(0.04, 0.07), cleaned: false, born: i * 0.1 });
    }
    return {
      type: 'cleaning',
      title: 'Уборка вентиляции',
      hint: 'Кликните на все пятна грязи в вентиляции',
      solved: false, t: 0,
      spots, cleaned: 0,
      update(dt) { this.t += dt; },
      click(px, py) {
        for (const s of this.spots) {
          if (!s.cleaned && U.dist(px, py, s.x, s.y) < s.r + 0.06) {
            s.cleaned = true;
            this.cleaned++;
            if (this.cleaned >= this.spots.length) this.solved = true;
            return true;
          }
        }
        return false;
      },
    };
  }

  /* ---------- Освещение: реле 1-2-3-4 ---------- */
  function createLights(rng) {
    const order = rng.shuffle([0, 1, 2, 3]);
    return {
      type: 'lights',
      title: 'Электрощит',
      hint: 'Щёлкните реле в порядке 1 → 2 → 3 → 4',
      solved: false, t: 0,
      relays: [0, 1, 2, 3].map((i) => ({ on: false, pulse: 0 })),
      order, next: 0, wrong: 0,
      update(dt) {
        this.t += dt;
        for (const r of this.relays) if (r.pulse > 0) r.pulse -= dt;
        if (this.wrong > 0) this.wrong -= dt;
      },
      toggle(i) {
        const expected = this.order[this.next];
        if (i === expected) {
          this.relays[i].on = true;
          this.relays[i].pulse = 0.4;
          this.next++;
          if (this.next >= 4) this.solved = true;
          return true;
        }
        this.wrong = 0.5;
        this.next = 0;
        for (const r of this.relays) r.on = false;
        return false;
      },
    };
  }

  const FACTORY = {
    wires: createWires,
    swipe: createSwipe,
    hold: createHold,
    asteroids: createAsteroids,
    simon: createSimon,
    cleaning: createCleaning,
    lights: createLights,
  };

  function create(type, rng) {
    const f = FACTORY[type] || createWires;
    return f(rng || U.makeRng(Date.now() & 0xffff));
  }

  /* Бот-«решение» задания: сколько секунд ему потребуется «у экрана». */
  function botSolveTime(type, rng) {
    switch (type) {
      case 'wires': return rng.range(4.5, 7);
      case 'swipe': return rng.range(3.5, 5.5);
      case 'hold': return rng.range(3, 4.5);
      case 'asteroids': return rng.range(4, 6);
      case 'simon': return rng.range(5, 7.5);
      case 'cleaning': return rng.range(2, 4);
      case 'lights': return rng.range(4, 6);
      default: return 5;
    }
  }

  VP.minigames = { create, botSolveTime, createWires, createSwipe, createHold, createAsteroids, createSimon, createLights, createCleaning };
})(typeof window !== 'undefined' ? window : globalThis);
