/* ============================================================
 *  ORBITAL DRIFT · HELIOS RING — клиент
 *  Canvas-карта, прогноз траектории, HUD, ввод мышью/тачем/клавиатурой.
 * ============================================================ */
(function () {
  'use strict';

  const OD = window.OrbitalDrift;
  const $ = (id) => document.getElementById(id);
  const canvas = $('space');
  const ctx = canvas.getContext('2d');
  const BEST_KEY = 'orbital-drift.best';
  const W = OD.WORLD.w;
  const H = OD.WORLD.h;

  const S = {
    game: null,
    running: false,
    paused: false,
    last: 0,
    raf: 0,
    aim: { x: W / 2, y: H / 2 },
    thrusting: false,
    keys: {},
    stars: [],
    best: loadBest(),
    log: [],
    flash: 0,
  };

  /* ---------- localStorage: только рекорд, ничего исполняемого ---------- */
  function loadBest() {
    try { return Math.max(0, parseInt(localStorage.getItem(BEST_KEY) || '0', 10) || 0); }
    catch (e) { return 0; }
  }
  function saveBest(v) {
    S.best = Math.max(S.best, Math.round(Number(v) || 0));
    try { localStorage.setItem(BEST_KEY, String(S.best)); } catch (e) { /* приватный режим */ }
    $('hudBest').textContent = S.best;
  }

  function seedNow() {
    return ((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  }

  /* ---------- сцена ---------- */
  function makeStars() {
    const rng = OD.makeRng(1337);
    S.stars = [];
    for (let i = 0; i < 180; i++) {
      S.stars.push({
        x: rng() * W, y: rng() * H,
        r: 0.4 + rng() * 1.5,
        a: 0.15 + rng() * 0.55,
        d: 0.2 + rng() * 0.8,
      });
    }
  }

  function fitCanvas() {
    const stage = canvas.parentElement;
    const box = stage.getBoundingClientRect();
    // На первом кадре после снятия hidden stage может ещё не иметь размера;
    // нулевой scale оставил бы canvas 0×0 и пустую сцену.
    const bw = box.width > 0 ? box.width : W;
    const bh = box.height > 0 ? box.height : H;
    const scale = Math.max(0.1, Math.min(bw / W, bh / H));
    canvas.style.width = Math.round(W * scale) + 'px';
    canvas.style.height = Math.round(H * scale) + 'px';
    canvas.width = W;
    canvas.height = H;
  }

  function newRun() {
    S.game = OD.createGame({ seed: seedNow(), levels: OD.LEVELS });
    S.paused = false;
    S.last = 0;
    S.log = [];
    $('intro').hidden = true;
    $('shell').hidden = false;
    hideBanner();
    addLog('Смена открыта. Док 1 из ' + S.game.levels + '.', 'good');
    fitCanvas();
    syncHud();
    startLoop();
  }

  function startLoop() {
    if (S.running) return;
    S.running = true;
    S.last = 0;
    S.raf = requestAnimationFrame(loop);
  }

  function addLog(text, kind) {
    if (!text) return;
    S.log.unshift({ text, kind: kind || '' });
    if (S.log.length > 4) S.log.pop();
    const box = $('log');
    box.textContent = '';
    for (const item of S.log) {
      const p = document.createElement('p');
      p.className = item.kind;
      p.textContent = item.text;
      box.appendChild(p);
    }
  }

  /* ---------- баннер результата ---------- */
  function showBanner(title, text, state) {
    $('banner').hidden = false;
    $('bannerTitle').textContent = title;
    $('bannerText').textContent = text;
    $('banner').dataset.state = state || '';
    $('bannerBtn').textContent = state === 'won' || state === 'lost' ? 'НОВАЯ СМЕНА' : 'ДАЛЬШЕ';
  }
  function hideBanner() { $('banner').hidden = true; }

  function onBanner() {
    if (!S.game) return;
    const st = S.game.status;
    if (st === 'docked' || st === 'crashed' || st === 'drifted' || st === 'timeout') {
      OD.advance(S.game);
      if (S.game.status === 'won') { onLevelEnd(); return; }
      hideBanner();
      syncHud();
      addLog('Док ' + S.game.level + ': зонд на новой орбите.', '');
      return;
    }
    if (st === 'won' || st === 'lost') {
      saveBest(S.game.score);
      newRun();
    }
  }

  /* ---------- ввод ---------- */
  function pointerPos(ev) {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - r.left) / r.width) * W,
      y: ((ev.clientY - r.top) / r.height) * H,
    };
  }

  canvas.addEventListener('pointermove', (ev) => {
    S.aim = pointerPos(ev);
  });
  canvas.addEventListener('pointerdown', (ev) => {
    S.aim = pointerPos(ev);
    S.thrusting = true;
    canvas.setPointerCapture && canvas.setPointerCapture(ev.pointerId);
  });
  window.addEventListener('pointerup', () => { S.thrusting = false; });
  canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

  window.addEventListener('keydown', (ev) => {
    if (ev.code === 'KeyR') { if (S.game) saveBest(S.game.score); newRun(); return; }
    if (ev.code === 'Space') {
      ev.preventDefault();
      if (S.game && (S.game.status === 'docked' || S.game.status === 'crashed'
        || S.game.status === 'drifted' || S.game.status === 'timeout'
        || S.game.status === 'won' || S.game.status === 'lost')) { onBanner(); return; }
      S.paused = !S.paused;
      syncHud();
      return;
    }
    S.keys[ev.code] = true;
  });
  window.addEventListener('keyup', (ev) => { S.keys[ev.code] = false; });
  window.addEventListener('blur', () => { S.keys = {}; S.thrusting = false; });

  $('startBtn').addEventListener('click', newRun);
  $('bannerBtn').addEventListener('click', onBanner);
  $('resetBtn').addEventListener('click', () => { if (S.game) saveBest(S.game.score); newRun(); });
  window.addEventListener('resize', () => { if (!S.game) return; fitCanvas(); });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => { if (S.game) fitCanvas(); }).observe(canvas.parentElement);
  }

  /** Вектор тяги: к курсору или по клавишам (клавиши приоритетнее). */
  function thrustVector() {
    let mx = 0, my = 0;
    if (S.keys.KeyA || S.keys.ArrowLeft) mx -= 1;
    if (S.keys.KeyD || S.keys.ArrowRight) mx += 1;
    if (S.keys.KeyW || S.keys.ArrowUp) my -= 1;
    if (S.keys.KeyS || S.keys.ArrowDown) my += 1;
    if (mx || my) return { x: mx, y: my, active: true };
    if (!S.thrusting || !S.game) return { x: 0, y: 0, active: false };
    const p = S.game.probe;
    return { x: S.aim.x - p.x, y: S.aim.y - p.y, active: true };
  }

  /* ---------- HUD ---------- */
  function syncHud() {
    const g = S.game;
    if (!g) return;
    $('hudLevel').textContent = Math.min(g.level, g.levels) + ' / ' + g.levels;
    $('hudLives').textContent = String(Math.max(0, g.lives));
    $('hudScore').textContent = String(g.score);
    $('hudBest').textContent = String(Math.max(S.best, g.score));
    $('hudFuel').textContent = OD.fuelPct(g) + '%';
    $('fuelFill').style.width = Math.max(0, Math.min(100, OD.fuelPct(g))) + '%';
    $('fuelFill').classList.toggle('low', OD.fuelPct(g) < 25);
    const t = Math.max(0, g.time);
    $('hudTime').textContent = Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
    $('timeFill').style.width = Math.round((t / OD.LEVEL_TIME) * 100) + '%';
    $('hudSpeed').textContent = String(Math.round(OD.speedOf(g)));
    const goal = g.map.goal;
    $('hudDist').textContent = String(Math.round(Math.hypot(goal.x - g.probe.x, goal.y - g.probe.y)));
    const speed = OD.speedOf(g);
    const hint = $('hudHint');
    if (g.status !== 'flying') hint.textContent = g.message;
    else if (speed > OD.DOCK_SPEED) hint.textContent = 'Быстро: гасите скорость у дока';
    else if (OD.fuelPct(g) <= 0) hint.textContent = 'Топлива нет — только гравитация';
    else hint.textContent = 'Тяга — к курсору';
    $('connState').textContent = g.status === 'flying'
      ? 'ТЕЛЕМЕТРИЯ В НОРМЕ'
      : (g.status === 'docked' ? 'СТЫКОВКА ПОДТВЕРЖДЕНА' : 'СИГНАЛ ПОТЕРЯН');
  }

  /* ---------- отрисовка ---------- */
  function drawStars(now) {
    ctx.save();
    for (const s of S.stars) {
      const tw = 0.6 + 0.4 * Math.sin(now / 900 * s.d + s.x);
      ctx.globalAlpha = s.a * tw;
      ctx.fillStyle = '#cfe9ff';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawPlanets(now) {
    const planets = S.game.map.planets;
    for (const p of planets) {
      // Гравитационный колодец: чем ближе к поверхности, тем плотнее кольца.
      for (let i = 3; i >= 1; i--) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + i * 16, 0, Math.PI * 2);
        ctx.strokeStyle = 'hsla(' + p.hue + ', 70%, 60%, ' + (0.05 + 0.03 * i) + ')';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const grd = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.4, p.r * 0.15, p.x, p.y, p.r);
      grd.addColorStop(0, 'hsl(' + p.hue + ', 55%, 46%)');
      grd.addColorStop(0.75, 'hsl(' + p.hue + ', 60%, 22%)');
      grd.addColorStop(1, 'hsl(' + p.hue + ', 65%, 10%)');
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = grd;
      ctx.fill();
      ctx.strokeStyle = 'hsla(' + p.hue + ', 80%, 70%, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // Орбитальная «тень» — лёгкое вращение пятна, чтобы карта жила.
      const a = now / 2600 + p.hue;
      ctx.beginPath();
      ctx.arc(p.x + Math.cos(a) * p.r * 0.42, p.y + Math.sin(a) * p.r * 0.42, p.r * 0.18, 0, Math.PI * 2);
      ctx.fillStyle = 'hsla(' + p.hue + ', 90%, 78%, 0.18)';
      ctx.fill();
    }
  }

  function drawGoal(now) {
    const g = S.game.map.goal;
    const pulse = 1 + Math.sin(now / 420) * 0.06;
    ctx.save();
    ctx.beginPath();
    ctx.arc(g.x, g.y, g.r * pulse, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 214, 102, 0.9)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(g.x, g.y, g.r + 9 + Math.sin(now / 520) * 3, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 214, 102, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    // Перекрестие дока
    ctx.strokeStyle = 'rgba(255, 214, 102, 0.6)';
    ctx.beginPath();
    ctx.moveTo(g.x - g.r - 14, g.y); ctx.lineTo(g.x - g.r - 4, g.y);
    ctx.moveTo(g.x + g.r + 4, g.y); ctx.lineTo(g.x + g.r + 14, g.y);
    ctx.moveTo(g.x, g.y - g.r - 14); ctx.lineTo(g.x, g.y - g.r - 4);
    ctx.moveTo(g.x, g.y + g.r + 4); ctx.lineTo(g.x, g.y + g.r + 14);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 214, 102, 0.75)';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ДОК', g.x, g.y - g.r - 20);
    ctx.restore();
  }

  /** Прогноз: голубая пунктирная нить + красная, если впереди удар. */
  function drawPrediction(thrust) {
    const g = S.game;
    if (g.status !== 'flying') return;
    const p = OD.predict(g, 150, {
      thrustX: thrust.active ? thrust.x : 0,
      thrustY: thrust.active ? thrust.y : 0,
    });
    if (p.points.length < 2) return;
    ctx.save();
    ctx.setLineDash([3, 6]);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = p.status === 'crashed' ? 'rgba(255, 110, 130, 0.75)' : 'rgba(140, 210, 255, 0.55)';
    ctx.beginPath();
    ctx.moveTo(p.points[0].x, p.points[0].y);
    for (let i = 1; i < p.points.length; i++) ctx.lineTo(p.points[i].x, p.points[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
    const end = p.points[p.points.length - 1];
    ctx.beginPath();
    ctx.arc(end.x, end.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = p.status === 'crashed' ? 'rgba(255, 110, 130, 0.85)' : 'rgba(140, 210, 255, 0.7)';
    ctx.fill();
    ctx.restore();
  }

  function drawTrail() {
    const trail = S.game.trail;
    if (trail.length < 2) return;
    ctx.save();
    for (let i = 1; i < trail.length; i++) {
      const a = i / trail.length;
      ctx.strokeStyle = 'rgba(95, 214, 198, ' + (a * 0.5).toFixed(3) + ')';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
      ctx.lineTo(trail[i].x, trail[i].y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawProbe(thrust, now) {
    const g = S.game;
    const p = g.probe;
    const angle = Math.atan2(p.vy, p.vx);
    ctx.save();
    ctx.translate(p.x, p.y);
    // Выброс двигателя — против вектора тяги.
    if (thrust.active && g.fuel > 0 && g.status === 'flying') {
      const tl = Math.hypot(thrust.x, thrust.y) || 1;
      // Факел всегда смотрит против тяги; дрожание — чисто визуальное.
      const flick = (12 + Math.random() * 10) * (g.fuel > 0 ? 1 : 0.35);
      const ex = (-thrust.x / tl) * flick;
      const ey = (-thrust.y / tl) * flick;
      const grd = ctx.createLinearGradient(0, 0, ex, ey);
      grd.addColorStop(0, 'rgba(255, 230, 150, 0.95)');
      grd.addColorStop(1, 'rgba(255, 120, 60, 0)');
      ctx.strokeStyle = grd;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
    ctx.rotate(angle + Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6, 7);
    ctx.lineTo(0, 4);
    ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fillStyle = '#e9f7ff';
    ctx.fill();
    ctx.strokeStyle = '#5fd6c6';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // Кольцо «мягкая стыковка»: зелёное — можно стыковаться, красное — рано.
    const speed = OD.speedOf(g);
    const goal = g.map.goal;
    if (Math.hypot(goal.x - p.x, goal.y - p.y) < goal.r + 80) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 13 + Math.sin(now / 220) * 1.5, 0, Math.PI * 2);
      ctx.strokeStyle = speed > OD.DOCK_SPEED ? 'rgba(255, 100, 120, 0.8)' : 'rgba(120, 240, 170, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  function drawAim(thrust) {
    if (!thrust.active) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(95, 214, 198, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(S.aim.x, S.aim.y, 7, 0, Math.PI * 2);
    ctx.moveTo(S.aim.x - 11, S.aim.y); ctx.lineTo(S.aim.x - 3, S.aim.y);
    ctx.moveTo(S.aim.x + 3, S.aim.y); ctx.lineTo(S.aim.x + 11, S.aim.y);
    ctx.stroke();
    ctx.restore();
  }

  function drawPaused() {
    ctx.save();
    ctx.fillStyle = 'rgba(4, 8, 14, 0.62)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#d9f4ff';
    ctx.font = '600 22px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ПАУЗА', W / 2, H / 2 - 6);
    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(217, 244, 255, 0.6)';
    ctx.fillText('SPACE — продолжить', W / 2, H / 2 + 20);
    ctx.restore();
  }

  function render(now, thrust) {
    ctx.clearRect(0, 0, W, H);
    const bg = ctx.createRadialGradient(W * 0.5, H * 0.45, 60, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    bg.addColorStop(0, '#0a1726');
    bg.addColorStop(1, '#04070d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    drawStars(now);
    if (!S.game) return;   // до старта рисуем только звёздное поле
    drawPlanets(now);
    drawTrail();
    drawPrediction(thrust);
    drawGoal(now);
    drawProbe(thrust, now);
    drawAim(thrust);
    if (S.paused) drawPaused();
  }

  /* ---------- цикл ---------- */
  function loop(now) {
    S.raf = requestAnimationFrame(loop);
    if (!S.game) return;
    const dt = S.last ? Math.min(0.05, (now - S.last) / 1000) : 0;
    S.last = now;

    const thrust = thrustVector();
    if (S.game.status === 'flying' && !S.paused) {
      OD.setThrust(S.game, thrust.x, thrust.y);
      OD.tick(S.game, dt);
      if (S.game.status !== 'flying') onLevelEnd();
    }
    syncHud();
    render(now, thrust);
    if (S.flash > 0) S.flash = Math.max(0, S.flash - dt);
  }

  function onLevelEnd() {
    const g = S.game;
    const ev = g.lastEvent || {};
    // Рекорд обновляем на каждом итоге уровня: он не должен теряться,
    // если игрок закроет вкладку прямо на баннере.
    saveBest(g.score);
    if (g.status === 'docked') {
      showBanner('СТЫКОВКА · +' + (ev.points || 0), g.message, 'docked');
      addLog('Док ' + g.level + ' принят. +' + (ev.points || 0) + ' очков.', 'good');
    } else if (g.status === 'crashed') {
      showBanner('УДАР', g.message, 'fail');
      addLog('Док ' + g.level + ': ' + g.message, 'bad');
    } else if (g.status === 'drifted') {
      showBanner('ДРЕЙФ', g.message, 'fail');
      addLog('Док ' + g.level + ': ' + g.message, 'bad');
    } else if (g.status === 'timeout') {
      showBanner('ВРЕМЯ', g.message, 'fail');
      addLog('Док ' + g.level + ': ' + g.message, 'bad');
    } else if (g.status === 'lost') {
      showBanner('СМЕНА ЗАКРЫТА', g.message, 'lost');
      addLog('Смена закрыта: ' + g.score + ' очков.', 'bad');
    } else if (g.status === 'won') {
      showBanner('ВСЕ ДОКИ', g.message, 'won');
      addLog('Кольцо пройдено: ' + g.score + ' очков.', 'good');
    }
  }

  // Диагностический хук: состояние и переходы уровня для автотестов
  // и отладки в консоли. Ничего не меняет само по себе.
  window.OD_debug = {
    get game() { return S.game; },
    newRun, onLevelEnd, onBanner, syncHud, predict: (steps) => OD.predict(S.game, steps || 60),
  };

  makeStars();
  $('hudBest').textContent = S.best;
  fitCanvas();
  render(performance.now(), { x: 0, y: 0, active: false });
})();
