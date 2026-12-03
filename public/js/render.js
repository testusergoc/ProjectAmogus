/* ============================================================
 *  render.js — рендер мира на Canvas 2D.
 *  Слои: звёздный фон → статичный пол корабля (кэш) → тени →
 *  персонажи и трупы → свет/туман → эффекты → постобработка.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const U = VP.util;
  const ship = VP.ship;

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* --- «Пришелец»: тело, визор, ноги, рюкзак --- */
  /**
   * Призрак: полупрозрачный силуэт с волной снизу. Свой призрак рисуется
   * ярче, чтобы не терялся среди декора.
   */
  /**
   * Гермодверь. Запертая перекрывает проём: яркая створка с поперечными
   * рёбрами и красной подсветкой, открытая — едва заметный контур.
   */
  function drawDoor(ctx, door, closed, time) {
    const t = time || 0;
    ctx.save();
    if (!closed) {
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = '#8fb6d0';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 6]);
      ctx.strokeRect(door.x, door.y, door.w, door.h);
      ctx.restore();
      return;
    }
    // Створка: металл с рёбрами и пульсирующей красной кромкой.
    ctx.globalAlpha = 0.95;
    const g = ctx.createLinearGradient(door.x, door.y, door.x + door.w, door.y);
    g.addColorStop(0, '#5a6472');
    g.addColorStop(0.5, '#8b97a8');
    g.addColorStop(1, '#5a6472');
    ctx.fillStyle = g;
    ctx.fillRect(door.x, door.y, door.w, door.h);
    ctx.strokeStyle = 'rgba(255,90,110,' + (0.55 + Math.sin(t * 5) * 0.25).toFixed(3) + ')';
    ctx.lineWidth = 2;
    ctx.strokeRect(door.x - 1, door.y - 1, door.w + 2, door.h + 2);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = '#1b222c';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const yy = door.y + (door.h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(door.x, yy);
      ctx.lineTo(door.x + door.w, yy);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawGhost(ctx, x, y, hex, time, faceX) {
    const t = time || 0;
    ctx.save();
    ctx.translate(x, y + Math.sin(t * 2.4) * 2.5);
    ctx.scale(faceX < 0 ? -1 : 1, 1);
    ctx.globalAlpha = 0.55;
    // тело
    ctx.fillStyle = hex;
    ctx.beginPath();
    ctx.ellipse(0, -2, 12, 14, 0, Math.PI, Math.PI * 2);
    ctx.lineTo(12, 10);
    // волнистый низ
    for (let i = 0; i < 4; i++) {
      const px = 12 - i * 6;
      const py = 10 + (i % 2 === 0 ? -3 : 3) + Math.sin(t * 3 + i) * 1.5;
      ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    // визор
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = '#0b1220';
    ctx.beginPath();
    ctx.ellipse(3, -6, 6, 4.5, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = '#bfe9ff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(0, -2, 14, 16, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawCrewmate(ctx, opts) {
    const {
      x, y, scale, hex, hexDark, hexLight, faceX, faceY, walkPhase,
      moving, alpha, glowing, hat, dead,
    } = opts;
    const s = scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s * (faceX < 0 ? -1 : 1), s);
    ctx.globalAlpha = alpha == null ? 1 : alpha;

    // Тень
    ctx.save();
    ctx.globalAlpha *= 0.32;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(0, 17, 15, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const legSwing = moving ? Math.sin(walkPhase) * 3.2 : 0;
    // Рюкзак
    ctx.fillStyle = hexDark;
    roundRect(ctx, -16.5, -6, 7, 20, 3.5);
    ctx.fill();
    // Ноги
    ctx.fillStyle = hexDark;
    roundRect(ctx, -8, 9 + legSwing, 8, 9, 3);
    ctx.fill();
    roundRect(ctx, 1, 9 - legSwing, 8, 9, 3);
    ctx.fill();
    // Тело
    const grad = ctx.createLinearGradient(-12, -18, 10, 18);
    grad.addColorStop(0, hexLight || hex);
    grad.addColorStop(0.45, hex);
    grad.addColorStop(1, hexDark);
    ctx.fillStyle = grad;
    roundRect(ctx, -12, -18, 24, 32, 11);
    ctx.fill();
    // Блик на теле
    ctx.save();
    ctx.globalAlpha *= 0.35;
    ctx.fillStyle = '#fff';
    roundRect(ctx, -8, -15, 5, 16, 2.5);
    ctx.fill();
    ctx.restore();
    // Визор
    const visorShift = faceX === 0 ? 0 : Math.sign(faceX) * 1.5;
    ctx.save();
    const vg = ctx.createLinearGradient(0, -12, 8, 2);
    vg.addColorStop(0, '#dff6ff');
    vg.addColorStop(0.35, '#7cc7e8');
    vg.addColorStop(1, '#28536b');
    ctx.fillStyle = vg;
    ctx.beginPath();
    ctx.ellipse(2.5 + visorShift, -6, 8.2, 6.6, -0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(10,20,30,0.55)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.beginPath();
    ctx.ellipse(0.5 + visorShift, -8.4, 2.6, 1.7, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Шапка/антенна (по индексу цвета)
    if (hat) {
      ctx.fillStyle = '#0b1622';
      if (hat === 1) {
        ctx.fillRect(-1.5, -30, 3, 12);
        ctx.beginPath(); ctx.arc(0, -31, 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ff6b6b';
        ctx.beginPath(); ctx.arc(0, -31, 1.4, 0, Math.PI * 2); ctx.fill();
      } else if (hat === 2) {
        ctx.fillStyle = '#e8433f';
        roundRect(ctx, -13, -22, 26, 7, 3); ctx.fill();
        ctx.fillStyle = '#8f1f1c';
        roundRect(ctx, -3, -27, 6, 6, 2); ctx.fill();
      } else if (hat === 3) {
        ctx.fillStyle = '#2f8fe8';
        ctx.beginPath();
        ctx.moveTo(-12, -18); ctx.lineTo(0, -27); ctx.lineTo(12, -18); ctx.closePath();
        ctx.fill();
      }
    }

    if (glowing) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g2 = ctx.createRadialGradient(0, -2, 4, 0, -2, 34);
      g2.addColorStop(0, 'rgba(255,70,90,0.35)');
      g2.addColorStop(1, 'rgba(255,70,90,0)');
      ctx.fillStyle = g2;
      ctx.beginPath(); ctx.arc(0, -2, 34, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawCorpse(ctx, x, y, scale, hex, hexDark, killedAt, time) {
    const s = scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    // Тень
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(0, 8, 20, 7, 0, 0, Math.PI * 2); ctx.fill();
    // Полутуловище
    ctx.fillStyle = hex;
    roundRect(ctx, -18, -6, 30, 15, 7.5);
    ctx.fill();
    ctx.fillStyle = hexDark;
    roundRect(ctx, 8, -4, 10, 11, 4);
    ctx.fill();
    // Кость
    ctx.fillStyle = '#f2f6f8';
    ctx.beginPath(); ctx.arc(-14, -1, 7.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0b1622';
    ctx.beginPath(); ctx.arc(-16.5, -3, 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(-11, -3, 2.1, 0, Math.PI * 2); ctx.fill();
    // Кровь-«мазут»
    const age = Math.min(1, (time - (killedAt || 0)) / 3);
    ctx.globalAlpha = 0.45 * age;
    ctx.fillStyle = '#7a1024';
    ctx.beginPath(); ctx.ellipse(0, 4, 26 * age, 9 * age, 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /* =========================================================
   *  Renderer
   * ========================================================= */
  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = Math.min(root.devicePixelRatio || 1, 2);
      this.w = 0; this.h = 0;
      this.cam = { x: ship.spawn.x, y: ship.spawn.y, zoom: 1, targetX: ship.spawn.x, targetY: ship.spawn.y };
      this.shake = { t: 0, mag: 0 };
      this.particles = [];
      this.floaters = [];
      this.flash = { t: 0, color: '255,255,255', max: 1 };
      this.time = 0;
      this.noise = U.makeNoise2D(7);
      this._floor = null;
      this._stars = null;
      this._nebula = null;
      this.interp = {};
      this.lastSpawnStep = 0;
      this.quality = root.innerWidth < 700 ? 0.85 : 1;
      this.resize();
    }

    resize() {
      const w = root.innerWidth, h = root.innerHeight;
      this.w = w; this.h = h;
      // quality задавался только в конструкторе: после поворота телефона
      // или растягивания окна он оставался от стартового размера.
      this.quality = w < 700 ? 0.85 : 1;
      this.canvas.width = Math.floor(w * this.dpr);
      this.canvas.height = Math.floor(h * this.dpr);
      this.canvas.style.width = w + 'px';
      this.canvas.style.height = h + 'px';
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.cam.zoom = this.fitZoom();
      this._stars = null;
      this._nebula = null;
      // Кэш пола пересобирать не нужно (мировые координаты).
    }

    fitZoom() {
      const pad = 260;
      const zx = this.w / (ship.data.width * 0.42 + pad);
      const zy = this.h / (ship.data.height * 0.42 + pad);
      return U.clamp(Math.min(zx, zy) * 1.05, 0.55, 1.5);
    }

    /* ---------- камера ---------- */
    follow(x, y, dt, snap) {
      const cam = this.cam;
      // цель с опережением по направлению взгляда
      cam.targetX = x; cam.targetY = y;
      const k = snap ? 1 : 1 - Math.pow(0.0016, dt);
      cam.x += (cam.targetX - cam.x) * k;
      cam.y += (cam.targetY - cam.y) * k;
      // Ограничение камеры границами корабля + запас
      const halfW = this.w / (2 * cam.zoom), halfH = this.h / (2 * cam.zoom);
      const margin = 120;
      const minX = Math.min(halfW - margin, ship.data.width / 2);
      const maxX = Math.max(ship.data.width - halfW + margin, ship.data.width / 2);
      const minY = Math.min(halfH - margin, ship.data.height / 2);
      const maxY = Math.max(ship.data.height - halfH + margin, ship.data.height / 2);
      cam.x = U.clamp(cam.x, minX, maxX);
      cam.y = U.clamp(cam.y, minY, maxY);
    }

    worldToScreen(x, y) {
      return {
        x: (x - this.cam.x) * this.cam.zoom + this.w / 2,
        y: (y - this.cam.y) * this.cam.zoom + this.h / 2,
      };
    }
    screenToWorld(x, y) {
      return {
        x: (x - this.w / 2) / this.cam.zoom + this.cam.x,
        y: (y - this.h / 2) / this.cam.zoom + this.cam.y,
      };
    }

    /* ---------- эффекты ---------- */
    addShake(mag, time) {
      this.shake.mag = Math.max(this.shake.mag, mag);
      this.shake.t = Math.max(this.shake.t, time || 0.5);
    }
    addFlash(color, t) {
      this.flash.color = color;
      this.flash.t = t || 0.5;
      this.flash.max = t || 0.5;
    }
    burst(x, y, color, count, opts) {
      opts = opts || {};
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = (opts.speed || 90) * (0.35 + Math.random());
        this.particles.push({
          x, y,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          life: (opts.life || 0.7) * (0.6 + Math.random() * 0.7),
          max: opts.life || 0.7,
          size: (opts.size || 3) * (0.5 + Math.random()),
          color,
          drag: opts.drag == null ? 2.6 : opts.drag,
          gravity: opts.gravity || 0,
        });
      }
    }
    floater(x, y, text, color) {
      this.floaters.push({ x, y, text, color, life: 1.6, max: 1.6 });
    }

    updateEffects(dt) {
      this.time += dt;
      if (this.shake.t > 0) { this.shake.t -= dt; if (this.shake.t <= 0) this.shake.mag = 0; }
      if (this.flash.t > 0) this.flash.t -= dt;
      const parts = this.particles;
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.life -= dt;
        if (p.life <= 0) { parts.splice(i, 1); continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += p.gravity * dt;
        const d = 1 - p.drag * dt;
        p.vx *= d; p.vy *= d;
      }
      for (let i = this.floaters.length - 1; i >= 0; i--) {
        const f = this.floaters[i];
        f.life -= dt;
        f.y -= dt * 22;
        if (f.life <= 0) this.floaters.splice(i, 1);
      }
      if (this.particles.length > (root.innerWidth < 700 ? 220 : 420)) this.particles.splice(0, this.particles.length - 300);
    }

    /* ---------- статичное окружение ---------- */
    buildStars() {
      const w = this.w, h = this.h;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.floor(w * 0.75));
      c.height = Math.max(1, Math.floor(h * 0.75));
      const ctx = c.getContext('2d');
      const rng = U.makeRng(1234);
      // туманность
      const g = ctx.createRadialGradient(c.width * 0.72, c.height * 0.28, 0, c.width * 0.72, c.height * 0.28, c.width * 0.6);
      g.addColorStop(0, 'rgba(70,40,120,0.28)');
      g.addColorStop(0.45, 'rgba(30,60,110,0.18)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, c.width, c.height);
      const g2 = ctx.createRadialGradient(c.width * 0.18, c.height * 0.8, 0, c.width * 0.18, c.height * 0.8, c.width * 0.55);
      g2.addColorStop(0, 'rgba(20,90,110,0.16)');
      g2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, c.width, c.height);
      // звёзды
      for (let i = 0; i < 340; i++) {
        const x = rng() * c.width, y = rng() * c.height;
        const r = rng() < 0.9 ? rng() * 1.1 + 0.3 : rng() * 1.8 + 0.7;
        ctx.globalAlpha = 0.25 + rng() * 0.75;
        ctx.fillStyle = rng() < 0.15 ? '#a9d8ff' : rng() < 0.1 ? '#ffd9a9' : '#ffffff';
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      this._stars = c;
    }

    /** Пол корабля рисуется один раз в offscreen-канвас. */
    buildFloor() {
      const W = ship.data.width, H = ship.data.height;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');

      // Корпус — «толстая» обводка вокруг всех проходимых зон.
      const all = ship.data.walkRects;
      for (const r of all) {
        ctx.fillStyle = '#0a121b';
        roundRect(ctx, r.x - 16, r.y - 16, r.w + 32, r.h + 32, 16);
        ctx.fill();
      }
      for (const r of all) {
        ctx.fillStyle = '#131c26';
        roundRect(ctx, r.x - 7, r.y - 7, r.w + 14, r.h + 14, 8);
        ctx.fill();
      }

      // Комнаты: пол с цветовым оттенком.
      for (const r of ship.rooms) {
        const g = ctx.createLinearGradient(r.x, r.y, r.x + r.w, r.y + r.h);
        g.addColorStop(0, r.color);
        g.addColorStop(1, shade(r.color, -0.25));
        ctx.fillStyle = g;
        roundRect(ctx, r.x, r.y, r.w, r.h, 10);
        ctx.fill();
        // Панели пола
        ctx.save();
        roundRect(ctx, r.x, r.y, r.w, r.h, 10);
        ctx.clip();
        ctx.strokeStyle = 'rgba(255,255,255,0.045)';
        ctx.lineWidth = 1;
        for (let x = r.x; x < r.x + r.w; x += 42) {
          ctx.beginPath(); ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); ctx.stroke();
        }
        for (let y = r.y; y < r.y + r.h; y += 42) {
          ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
        }
        // Цветной акцент по краю
        ctx.strokeStyle = hexA(r.accent, 0.22);
        ctx.lineWidth = 3;
        roundRect(ctx, r.x + 3, r.y + 3, r.w - 6, r.h - 6, 8);
        ctx.stroke();
        ctx.restore();
      }

      // Коридоры
      for (const r of ship.corridors) {
        const g = ctx.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
        g.addColorStop(0, '#1a2530');
        g.addColorStop(1, '#141d26');
        ctx.fillStyle = g;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeStyle = 'rgba(255,255,255,0.04)';
        ctx.lineWidth = 1;
        for (let y = r.y; y < r.y + r.h; y += 24) {
          ctx.beginPath(); ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); ctx.stroke();
        }
      }

      // «Решётка» пола: разводы и потёртости
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      const rng = U.makeRng(99);
      for (let i = 0; i < 900; i++) {
        const x = rng() * W, y = rng() * H;
        if (!ship.onFloor(x, y)) continue;
        ctx.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)';
        ctx.beginPath();
        ctx.ellipse(x, y, rng() * 12 + 2, rng() * 4 + 1, rng() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Двери/шлюзы: поперечные полосы на стыках коридоров и комнат
      this.drawDoors(ctx);

      // Мебель
      for (const b of ship.blockers) drawBlocker(ctx, b);

      // Вентиляционные решётки
      for (const v of ship.vents) drawVent(ctx, v.x, v.y);

      // Названия комнат
      for (const r of ship.rooms) {
        ctx.save();
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = r.accent;
        ctx.font = '600 15px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.letterSpacing = '2px';
        ctx.fillText(r.name.toUpperCase(), r.x + r.w / 2, r.y + 26);
        ctx.restore();
      }

      this._floor = c;
    }

    drawDoors(ctx) {
      const overlaps = [];
      for (const a of ship.rooms) for (const c of ship.corridors) {
        const x1 = Math.max(a.x, c.x), y1 = Math.max(a.y, c.y);
        const x2 = Math.min(a.x + a.w, c.x + c.w), y2 = Math.min(a.y + a.h, c.y + c.h);
        if (x2 <= x1 || y2 <= y1) continue;
        overlaps.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      }
      for (const o of overlaps) {
        ctx.save();
        ctx.globalAlpha = 0.5;
        const horizontal = o.w >= o.h;
        if (horizontal) {
          for (let i = 0; i < o.w; i += 10) {
            ctx.fillStyle = i % 20 === 0 ? '#f2c94c' : '#1a1a1a';
            ctx.fillRect(o.x + i, o.y, 10, Math.min(o.h, 6));
            ctx.fillRect(o.x + i, o.y + o.h - Math.min(o.h, 6), 10, Math.min(o.h, 6));
          }
        } else {
          for (let i = 0; i < o.h; i += 10) {
            ctx.fillStyle = i % 20 === 0 ? '#f2c94c' : '#1a1a1a';
            ctx.fillRect(o.x, o.y + i, Math.min(o.w, 6), 10);
            ctx.fillRect(o.x + o.w - Math.min(o.w, 6), o.y + i, Math.min(o.w, 6), 10);
          }
        }
        ctx.restore();
      }
    }

    /* ---------- отрисовка ---------- */
    render(view) {
      // Канвас бывает не инициализирован (до загрузки страницы, на скрытой
      // вкладке w/h = 0) — раньше кадр падал на ctx.save() с null.
      if (!this.ctx || !this.canvas || this.w <= 0 || this.h <= 0) return;
      const ctx = this.ctx;
      const { w, h } = this;
      this.renderBackground();
      const shakeX = this.shake.mag ? (Math.random() - 0.5) * this.shake.mag : 0;
      const shakeY = this.shake.mag ? (Math.random() - 0.5) * this.shake.mag : 0;

      ctx.save();
      ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
      ctx.scale(this.cam.zoom, this.cam.zoom);
      ctx.translate(-this.cam.x, -this.cam.y);

      // Пол
      if (this._floor) {
        const viewL = this.cam.x - w / (2 * this.cam.zoom) - 20;
        const viewT = this.cam.y - h / (2 * this.cam.zoom) - 20;
        const viewW = w / this.cam.zoom + 40;
        const viewH = h / this.cam.zoom + 40;
        const sx = U.clamp(viewL, 0, ship.data.width);
        const sy = U.clamp(viewT, 0, ship.data.height);
        const sw = U.clamp(viewW + (viewL - sx), 1, ship.data.width - sx);
        const sh = U.clamp(viewH + (viewT - sy), 1, ship.data.height - sy);
        ctx.drawImage(this._floor, sx, sy, sw, sh, sx, sy, sw, sh);
      } else {
        this.buildFloor();
      }

      // Точки заданий (только свои)
      if (view.showTasks && view.tasks) {
        for (const t of view.tasks) drawTaskPoint(ctx, t, this.time);
      }

      // Гермодвери: открытые — пунктир в проёме, запертые — стальная створка.
      const closedDoors = (view.sabotage && view.sabotage.doors) || [];
      for (const d of ship.doors) {
        drawDoor(ctx, d, closedDoors.indexOf(d.id) !== -1, this.time);
      }

      // Вентиляционные вылеты
      for (const v of ship.vents) drawVentGlow(ctx, v, this.time);

      // Трупы
      for (const p of view.players) {
        if (p.alive || p.corpseX == null) continue;
        drawCorpse(ctx, p.corpseX, p.corpseY, 1, p.hex || '#888', '#333', p.killedAt, this.time);
      }

      // Призраки видны только призраку: свой и чужие мёртвые.
      // Живые по-прежнему видят лишь трупы.
      const ghosts = (view.me && view.me.ghost)
        ? view.players.filter((p) => !p.alive)
        : [];
      for (const g of ghosts) {
        drawGhost(ctx, g.x, g.y, g.hex || '#8ad', this.time, g.faceX || 0);
      }

      // Персонажи (сортируем по y — «глубина»)
      const sorted = view.players.filter((p) => p.alive).slice().sort((a, b) => a.y - b.y);
      for (const p of sorted) {
        const isMe = view.youId && p.id === view.youId;
        if (p.venting && !isMe) continue;
        const alpha = p.venting ? 0.3 : 1;
        drawCrewmate(ctx, {
          x: p.x, y: p.y, scale: 1,
          hex: p.hex || '#888',
          hexDark: shade(p.hex || '#888', -0.45),
          hexLight: shade(p.hex || '#888', 0.28),
          faceX: p.faceX || 0, faceY: p.faceY || 1,
          walkPhase: p.walkPhase || 0, moving: p.moving,
          // Шапка — косметика профиля (p.hat из снапшота). Старый хеш
          // цвета оставлен запасным вариантом для ботов без скина.
          hat: p.hat != null ? p.hat : (U.hashString(p.colorId || 'x') % 4),
          alpha,
          glowing: view.youAreImpostor && p.role === 'impostor' && !isMe && view.state === 'end',
        });
        // Ник
        ctx.save();
        ctx.font = '600 11px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        const label = p.name;
        const tw = ctx.measureText(label).width;
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = '#000';
        roundRect(ctx, p.x - tw / 2 - 5, p.y - 38, tw + 10, 15, 7);
        ctx.fill();
        ctx.globalAlpha = isMe ? 0.95 : 0.8;
        ctx.fillStyle = isMe ? '#d9ffe8' : '#cfe3f2';
        ctx.fillText(label, p.x, p.y - 27);
        ctx.restore();
      }

      // Частицы
      this.drawParticles(ctx);
      this.drawFloaters(ctx);
      ctx.restore();

      // Свет и туман
      this.drawLighting(view);

      // Постобработка: виньетка, вспышки
      this.drawPost(view);
    }

    renderBackground() {
      const ctx = this.ctx;
      const { w, h } = this;
      if (!this._stars) this.buildStars();
      ctx.fillStyle = '#04070c';
      ctx.fillRect(0, 0, w, h);
      if (this._stars) {
        // Легкий параллакс от камеры
        const ox = -this.cam.x * 0.03, oy = -this.cam.y * 0.03;
        const tw = Math.sin(this.time * 0.6) * 0.02 + 1;
        ctx.save();
        ctx.globalAlpha = 0.9;
        ctx.drawImage(this._stars, ox % this._stars.width, oy % this._stars.height, this._stars.width * tw, this._stars.height * tw);
        ctx.restore();
      }
    }

    drawParticles(ctx) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const p of this.particles) {
        const a = U.clamp(p.life / p.max, 0, 1);
        ctx.globalAlpha = a * 0.9;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + a * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    drawFloaters(ctx) {
      ctx.save();
      ctx.textAlign = 'center';
      for (const f of this.floaters) {
        const a = U.clamp(f.life / f.max, 0, 1);
        ctx.globalAlpha = a;
        ctx.font = '700 13px "Inter", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillText(f.text, f.x + 1, f.y + 1);
        ctx.fillStyle = f.color || '#fff';
        ctx.fillText(f.text, f.x, f.y);
      }
      ctx.restore();
    }

    /** Маска освещения: свет комнат + конус/круг игрока, тьма при саботаже. */
    drawLighting(view) {
      const ctx = this.ctx;
      const { w, h } = this;
      const lightsOut = !!view.lightsOut;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';

      if (lightsOut) {
        // Почти полная тьма + слабый свет вокруг игрока и «аварийные» огни.
        const cam = this.cam;
        const rad = 130 * cam.zoom;
        const me = view.me;
        let sx = w / 2, sy = h / 2;
        if (me) { const s = this.worldToScreen(me.x, me.y); sx = s.x; sy = s.y; }
        const g = ctx.createRadialGradient(sx, sy, rad * 0.15, sx, sy, rad);
        g.addColorStop(0, 'rgba(2,4,8,0.0)');
        g.addColorStop(0.55, 'rgba(2,4,8,0.72)');
        g.addColorStop(1, 'rgba(2,4,8,0.96)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Аварийные лампы в комнатах
        ctx.globalCompositeOperation = 'lighter';
        for (const r of ship.rooms) {
          const s = this.worldToScreen(r.x + r.w / 2, r.y + r.h / 2);
          if (s.x < -200 || s.y < -200 || s.x > w + 200 || s.y > h + 200) continue;
          const flick = 0.35 + Math.abs(Math.sin(this.time * 2 + r.x)) * 0.3;
          const rr = Math.max(r.w, r.h) * 0.6 * cam.zoom;
          const rg = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr);
          rg.addColorStop(0, 'rgba(255,60,60,' + (0.10 * flick) + ')');
          rg.addColorStop(1, 'rgba(255,60,60,0)');
          ctx.fillStyle = rg;
          ctx.beginPath(); ctx.arc(s.x, s.y, rr, 0, Math.PI * 2); ctx.fill();
        }
      } else {
        // Мягкий «фонарик» вокруг игрока для атмосферы.
        const me = view.me;
        if (me) {
          const s = this.worldToScreen(me.x, me.y);
          const rad = 300 * this.cam.zoom;
          const g = ctx.createRadialGradient(s.x, s.y, rad * 0.25, s.x, s.y, rad);
          g.addColorStop(0, 'rgba(0,0,0,0)');
          g.addColorStop(1, 'rgba(0,0,0,0.30)');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, w, h);
        }
        // Красная пульсация при критическом саботаже
        const sab = view.sabotage && view.sabotage.active;
        if (sab) {
          const t = (view.sabotage.timer || 0);
          const pulse = 0.5 + Math.sin(this.time * 5) * 0.5;
          const intensity = sab === 'lights' ? 0 : U.clamp(0.10 + (1 - U.clamp(t / 20, 0, 1)) * 0.22, 0, 0.34);
          if (intensity > 0) {
            const color = sab === 'reactor' ? '255,60,80' : sab === 'o2' ? '90,200,255' : '255,190,60';
            const g2 = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.75);
            g2.addColorStop(0, 'rgba(' + color + ',0)');
            g2.addColorStop(1, 'rgba(' + color + ',' + (intensity * pulse) + ')');
            ctx.fillStyle = g2;
            ctx.fillRect(0, 0, w, h);
          }
        }
      }
      ctx.restore();
    }

    drawPost(view) {
      const ctx = this.ctx;
      const { w, h } = this;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      // Виньетка
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.42, w / 2, h / 2, Math.max(w, h) * 0.78);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // Сканлайны
      ctx.globalAlpha = 0.05;
      ctx.fillStyle = '#9fe8ff';
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1);
      ctx.globalAlpha = 1;
      // Вспышка
      if (this.flash.t > 0) {
        const a = U.clamp(this.flash.t / this.flash.max, 0, 1) * 0.45;
        ctx.fillStyle = 'rgba(' + this.flash.color + ',' + a + ')';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
    }
  }

  /* ---------- вспомогательные рисовалки ---------- */
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (amt >= 0) { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
    else { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
    return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')';
  }

  function drawBlocker(ctx, b) {
    ctx.save();
    // Тень
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    roundRect(ctx, b.x + 3, b.y + 4, b.w, b.h, 5);
    ctx.fill();
    switch (b.kind) {
      case 'table': {
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
        ctx.fillStyle = '#2b3a44';
        ctx.beginPath(); ctx.ellipse(cx, cy, b.w / 2, b.h / 2, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#5fd6c6'; ctx.globalAlpha = 0.5; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(cx, cy, b.w / 2 - 10, b.h / 2 - 8, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
        break;
      }
      case 'plant': {
        ctx.fillStyle = '#242a30';
        roundRect(ctx, b.x, b.y, b.w, b.h, 4); ctx.fill();
        ctx.fillStyle = '#3f7a52';
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.ellipse(b.x + b.w / 2 + Math.cos(i * 1.7) * 8, b.y + b.h / 2 + Math.sin(i * 1.7) * 10, 9, 13, i, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#57e08a'; ctx.globalAlpha = 0.5;
        ctx.beginPath(); ctx.arc(b.x + b.w / 2, b.y + b.h / 2, 5, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
        break;
      }
      case 'bed': {
        ctx.fillStyle = '#24405a';
        roundRect(ctx, b.x, b.y, b.w, b.h, 6); ctx.fill();
        ctx.fillStyle = '#a8d8ff'; ctx.globalAlpha = 0.7;
        roundRect(ctx, b.x + 5, b.y + 5, b.w - 10, b.h - 14, 4); ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#101a24';
        roundRect(ctx, b.x + 5, b.y + b.h - 12, b.w - 10, 9, 3); ctx.fill();
        break;
      }
      case 'reactor': {
        ctx.fillStyle = '#1a1016';
        roundRect(ctx, b.x, b.y, b.w, b.h, 10); ctx.fill();
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
        const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, b.w * 0.55);
        g.addColorStop(0, '#ffb3c0');
        g.addColorStop(0.4, '#ff4d6d');
        g.addColorStop(1, 'rgba(120,10,30,0.1)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(cx, cy, b.w * 0.42, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,120,140,0.6)'; ctx.lineWidth = 2;
        for (let i = 1; i <= 3; i++) {
          ctx.beginPath(); ctx.arc(cx, cy, b.w * 0.15 * i, 0, Math.PI * 2); ctx.stroke();
        }
        break;
      }
      case 'engine': {
        ctx.fillStyle = '#1e2a33';
        roundRect(ctx, b.x, b.y, b.w, b.h, 8); ctx.fill();
        ctx.fillStyle = '#7ee081'; ctx.globalAlpha = 0.5;
        roundRect(ctx, b.x + 8, b.y + b.h * 0.35, b.w - 16, b.h * 0.3, 6); ctx.fill();
        ctx.globalAlpha = 1;
        break;
      }
      case 'crate': {
        ctx.fillStyle = '#3a4046';
        roundRect(ctx, b.x, b.y, b.w, b.h, 4); ctx.fill();
        ctx.strokeStyle = '#20262b'; ctx.lineWidth = 2;
        roundRect(ctx, b.x + 2, b.y + 2, b.w - 4, b.h - 4, 3); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(b.x + 4, b.y + 4); ctx.lineTo(b.x + b.w - 4, b.y + b.h - 4);
        ctx.moveTo(b.x + b.w - 4, b.y + 4); ctx.lineTo(b.x + 4, b.y + b.h - 4);
        ctx.stroke();
        ctx.fillStyle = '#f2c94c'; ctx.globalAlpha = 0.5;
        ctx.fillRect(b.x + b.w / 2 - 8, b.y + b.h / 2 - 2, 16, 4);
        ctx.globalAlpha = 1;
        break;
      }
      default: { // console
        ctx.fillStyle = '#202b34';
        roundRect(ctx, b.x, b.y, b.w, b.h, 7); ctx.fill();
        const g = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
        g.addColorStop(0, 'rgba(95,214,198,0.55)');
        g.addColorStop(1, 'rgba(95,214,198,0.08)');
        ctx.fillStyle = g;
        roundRect(ctx, b.x + 5, b.y + 5, b.w - 10, b.h - 14, 4); ctx.fill();
        ctx.fillStyle = '#0c141b';
        ctx.fillRect(b.x + 5, b.y + b.h - 7, b.w - 10, 3);
      }
    }
    ctx.restore();
  }

  function drawVent(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = '#0d141b';
    roundRect(ctx, -17, -12, 34, 24, 4); ctx.fill();
    ctx.strokeStyle = '#39424c'; ctx.lineWidth = 1.5;
    for (let i = -12; i <= 12; i += 6) {
      ctx.beginPath(); ctx.moveTo(i, -8); ctx.lineTo(i, 8); ctx.stroke();
    }
    ctx.strokeStyle = '#2a323a';
    roundRect(ctx, -17, -12, 34, 24, 4); ctx.stroke();
    ctx.restore();
  }

  function drawVentGlow(ctx, v, time) {
    const glow = 0.25 + Math.sin(time * 1.6 + v.x) * 0.1;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(v.x, v.y, 2, v.x, v.y, 28);
    g.addColorStop(0, 'rgba(120,200,255,' + (0.10 * glow) + ')');
    g.addColorStop(1, 'rgba(120,200,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(v.x, v.y, 28, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawTaskPoint(ctx, t, time) {
    const pulse = 0.5 + Math.sin(time * 3 + t.x * 0.05) * 0.5;
    const color = t.done ? '#4a5a66' : '#ffd166';
    ctx.save();
    ctx.translate(t.x, t.y);
    if (!t.done) {
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 30 + pulse * 10);
      g.addColorStop(0, 'rgba(255,209,102,' + (0.32 + pulse * 0.22) + ')');
      g.addColorStop(1, 'rgba(255,209,102,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 30 + pulse * 10, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = t.done ? 'rgba(80,95,105,0.85)' : '#ffd166';
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(10,16,22,0.8)'; ctx.lineWidth = 2;
    ctx.stroke();
    if (t.done) {
      ctx.strokeStyle = '#2fd18c'; ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(-3.6, 0); ctx.lineTo(-1, 2.8); ctx.lineTo(4, -3.2); ctx.stroke();
    } else {
      ctx.fillStyle = '#141c24';
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', 0, 0.5);
    }
    ctx.restore();
  }

  /* Дополнительный «второй экран» — миникарта. */
  class Minimap {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = Math.min(root.devicePixelRatio || 1, 2);
      this.build();
    }
    resize(size) {
      this.size = size;
      this.canvas.width = size * this.dpr;
      this.canvas.height = size * this.dpr;
      this.canvas.style.width = size + 'px';
      this.canvas.style.height = size + 'px';
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.build();
    }
    build() {
      const W = ship.data.width, H = ship.data.height;
      const size = this.size || 160;
      const scale = Math.min(size / W, size / H) * 0.94;
      this.scale = scale;
      this.ox = (size - W * scale) / 2;
      this.oy = (size - H * scale) / 2;
      const c = document.createElement('canvas');
      c.width = size; c.height = size;
      const ctx = c.getContext('2d');
      for (const r of ship.data.walkRects) {
        ctx.fillStyle = '#1c2a37';
        ctx.fillRect(this.ox + r.x * scale, this.oy + r.y * scale, r.w * scale, r.h * scale);
      }
      for (const r of ship.rooms) {
        ctx.fillStyle = hexA(r.accent, 0.26);
        ctx.fillRect(this.ox + r.x * scale, this.oy + r.y * scale, r.w * scale, r.h * scale);
      }
      for (const b of ship.blockers) {
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillRect(this.ox + b.x * scale, this.oy + b.y * scale, b.w * scale, b.h * scale);
      }
      this._base = c;
      this.size = size;
    }
    draw(view, time) {
      const ctx = this.ctx;
      const size = this.size;
      ctx.clearRect(0, 0, size, size);
      if (!this._base) this.build();
      ctx.drawImage(this._base, 0, 0, size, size);
      const s = this.scale, ox = this.ox, oy = this.oy;
      // Задания
      if (view.tasks) {
        for (const t of view.tasks) {
          ctx.fillStyle = t.done ? 'rgba(80,120,95,0.7)' : '#ffd166';
          ctx.beginPath();
          ctx.arc(ox + t.x * s, oy + t.y * s, t.done ? 1.6 : 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Игроки
      for (const p of view.players) {
        if (!p.alive) continue;
        const isMe = view.youId && p.id === view.youId;
        if (!isMe && !view.canSeeAll) continue;
        ctx.fillStyle = isMe ? '#ffffff' : (p.hex || '#889');
        ctx.beginPath();
        ctx.arc(ox + p.x * s, oy + p.y * s, isMe ? 3.4 : 2.6, 0, Math.PI * 2);
        ctx.fill();
        if (isMe) {
          ctx.strokeStyle = 'rgba(255,255,255,0.55)';
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(ox + p.x * s, oy + p.y * s, 5.5 + Math.sin(time * 4) * 1.2, 0, Math.PI * 2); ctx.stroke();
        }
      }
      // Курс к ближайшей задаче: линия по коридорам + метка цели.
      if (view.guide && view.guide.route && view.guide.route.length && view.me) {
        const route = view.guide.route;
        ctx.save();
        ctx.strokeStyle = 'rgba(120, 230, 255, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ox + view.me.x * s, oy + view.me.y * s);
        for (const p of route) ctx.lineTo(ox + p.x * s, oy + p.y * s);
        ctx.stroke();
        ctx.setLineDash([]);
        const last = route[route.length - 1];
        ctx.strokeStyle = 'rgba(120, 230, 255, 0.95)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ox + last.x * s, oy + last.y * s, 4.5 + Math.sin(time * 5) * 1.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      // Саботаж
      if (view.sabotage && view.sabotage.active === 'reactor') {
        for (const pad of ship.reactorPads) {
          ctx.strokeStyle = '#ff4d6d';
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(ox + pad.x * s, oy + pad.y * s, 4 + Math.sin(time * 6) * 1.5, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
  }

  VP.render = { Renderer, Minimap, drawCrewmate, drawCorpse, roundRect, shade, hexA };
})(typeof window !== 'undefined' ? window : globalThis);
