/* =========================================================
   AMOGUS: COSMIC PROTOCOL — космический аркадный шутер
   Чистый JS, без зависимостей. Canvas 960x600.
   ========================================================= */
(() => {
"use strict";

/* ---------------- утилиты ---------------- */
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
const TAU = Math.PI * 2;

/* ---------------- DOM ---------------- */
const $ = (id) => document.getElementById(id);
const menuEl = $("menu"), gameEl = $("game");
const canvas = $("canvas"), ctx = canvas.getContext("2d");
const W = canvas.width, H = canvas.height;
const hudScore = $("hud-score"), hudMult = $("hud-mult"), hudWave = $("hud-wave");
const shieldFill = $("shield-fill");
const overlay = $("overlay"), ovTitle = $("ov-title"), ovText = $("ov-text");
const ovRecord = $("ov-record"), ovName = $("ov-name");
const ovMain = $("ov-main"), ovAlt = $("ov-alt");

/* ================= фоновые звёзды меню ================= */
const starCv = $("stars"), sctx = starCv.getContext("2d");
let bgStars = [];
function resizeBg() {
  starCv.width = innerWidth; starCv.height = innerHeight;
  bgStars = Array.from({ length: 140 }, () => ({
    x: Math.random() * starCv.width, y: Math.random() * starCv.height,
    r: rand(.4, 1.8), s: rand(.05, .35), tw: rand(0, TAU),
  }));
}
addEventListener("resize", resizeBg); resizeBg();
(function bgLoop(t) {
  sctx.clearRect(0, 0, starCv.width, starCv.height);
  for (const s of bgStars) {
    s.y += s.s; if (s.y > starCv.height) { s.y = 0; s.x = Math.random() * starCv.width; }
    const a = .35 + .65 * Math.abs(Math.sin(t / 900 + s.tw));
    sctx.globalAlpha = a; sctx.fillStyle = "#cfe4ff";
    sctx.beginPath(); sctx.arc(s.x, s.y, s.r, 0, TAU); sctx.fill();
  }
  sctx.globalAlpha = 1;
  requestAnimationFrame(bgLoop);
})(0);

/* ================= звук (WebAudio, без файлов) ================= */
const Sfx = (() => {
  let ac = null, on = true;
  const ensure = () => (ac ||= new (window.AudioContext || window.webkitAudioContext)());
  function beep(freq, dur = .1, type = "square", vol = .12, slide = 0) {
    if (!on) return;
    try {
      const a = ensure(), o = a.createOscillator(), g = a.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, a.currentTime);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), a.currentTime + dur);
      g.gain.setValueAtTime(vol, a.currentTime);
      g.gain.exponentialRampToValueAtTime(.0001, a.currentTime + dur);
      o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + dur);
    } catch (e) {}
  }
  function noise(dur = .3, vol = .25) {
    if (!on) return;
    try {
      const a = ensure(), n = a.sampleRate * dur, buf = a.createBuffer(1, n, a.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      const src = a.createBufferSource(), g = a.createGain(), f = a.createBiquadFilter();
      f.type = "lowpass"; f.frequency.value = 900;
      src.buffer = buf; g.gain.value = vol;
      src.connect(f).connect(g).connect(a.destination); src.start();
    } catch (e) {}
  }
  return {
    shoot: () => beep(880, .07, "square", .06, -500),
    hit: () => beep(220, .08, "sawtooth", .1, -80),
    boom: () => noise(.35, .3),
    pickup: () => { beep(660, .08, "sine", .15); setTimeout(() => beep(990, .1, "sine", .15), 70); },
    wave: () => { beep(440, .12, "triangle", .15); setTimeout(() => beep(660, .18, "triangle", .15), 120); },
    over: () => { beep(330, .2, "sawtooth", .15, -150); setTimeout(() => beep(180, .5, "sawtooth", .15, -100), 200); },
    toggle() { on = !on; return on; },
    get on() { return on; },
  };
})();

/* ================= лидерборд ================= */
const LB_KEY = "amogus_lb_v1";
const NAME_KEY = "amogus_name";
function loadLb() { try { return JSON.parse(localStorage.getItem(LB_KEY)) || []; } catch { return []; } }
function saveLb(lb) { localStorage.setItem(LB_KEY, JSON.stringify(lb.slice(0, 8))); renderLb(); }
function renderLb() {
  const lb = loadLb(), list = $("lb-list");
  list.innerHTML = "";
  if (!lb.length) {
    list.innerHTML = `<li class="lb-empty">Пока пусто — стань первым!</li>`;
    return;
  }
  for (const e of lb) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="lb-name"></span><span class="lb-score">${e.score}</span>`;
    li.querySelector(".lb-name").textContent = e.name;
    list.appendChild(li);
  }
}
renderLb();
$("btn-clear-lb").addEventListener("click", () => { localStorage.removeItem(LB_KEY); renderLb(); });

/* ================= ввод ================= */
const keys = {};
let mouseDown = false, pointer = null;
addEventListener("keydown", (e) => {
  if (["Space","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  if (e.code === "KeyP" && running) togglePause();
  if (e.code === "KeyM") { const state = Sfx.toggle(); $("btn-sound").textContent = state ? "🔊" : "🔇"; }
});
addEventListener("keyup", (e) => keys[e.code] = false);
canvas.addEventListener("pointerdown", (e) => { mouseDown = true; updatePointer(e); });
canvas.addEventListener("pointermove", updatePointer);
canvas.addEventListener("pointerup", () => { mouseDown = false; });
canvas.addEventListener("pointerleave", () => { mouseDown = false; pointer = null; });
function updatePointer(e) {
  const r = canvas.getBoundingClientRect();
  pointer = { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
}

/* ================= состояние игры ================= */
let running = false, paused = false, rafId = 0, lastT = 0;
let ship, bullets, enemies, particles, pickups, stars;
let score, wave, spawnTimer, doubleTimer, shake, combo;

function resetGame() {
  ship = { x: W / 2, y: H - 80, vx: 0, vy: 0, r: 20, shield: 100, cooldown: 0, thrust: 0 };
  bullets = []; enemies = []; particles = []; pickups = [];
  stars = Array.from({ length: 90 }, () => ({
    x: Math.random() * W, y: Math.random() * H, z: rand(.3, 1),
  }));
  score = 0; wave = 1; spawnTimer = 1.2; doubleTimer = 0; shake = 0; combo = 0;
}

/* типы врагов */
const ENEMY_TYPES = {
  red:   { color: "#ff4d6d", hp: 2, speed: 150, r: 18, score: 100, fire: 2.2 },
  cyan:  { color: "#7de3ff", hp: 5, speed: 70,  r: 26, score: 250, fire: 1.4 },
  purple:{ color: "#9b6dff", hp: 3, speed: 110, r: 20, score: 180, fire: 1.8 },
};

function spawnEnemy() {
  const roll = Math.random();
  const type = roll < .55 ? "red" : roll < .8 ? "purple" : "cyan";
  const t = ENEMY_TYPES[type];
  const boost = 1 + wave * .06;
  enemies.push({
    type, ...t,
    x: rand(40, W - 40), y: -40,
    hp: t.hp + Math.floor(wave / 4),
    maxHp: t.hp + Math.floor(wave / 4),
    speed: t.speed * Math.min(boost, 2.4),
    fireCd: rand(.5, t.fire),
    wob: rand(0, TAU),
  });
}

function spawnPickup(x, y) {
  const roll = Math.random();
  const kind = roll < .5 ? "score" : roll < .8 ? "repair" : "double";
  const colors = { score: "#ffd76d", repair: "#8dff7d", double: "#ff8f4d" };
  pickups.push({ x, y, kind, color: colors[kind], vy: 60, life: 12, spin: 0 });
}

function burst(x, y, color, n = 18, spd = 220) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU), v = rand(spd * .3, spd);
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rand(.3, .8), t: 0, color, r: rand(1.5, 4) });
  }
}

/* ================= обновление ================= */
function update(dt) {
  /* --- корабль --- */
  const accel = 2600, fric = .86;
  let ax = 0, ay = 0;
  if (keys.KeyA || keys.ArrowLeft) ax -= 1;
  if (keys.KeyD || keys.ArrowRight) ax += 1;
  if (keys.KeyW || keys.ArrowUp) ay -= 1;
  if (keys.KeyS || keys.ArrowDown) ay += 1;
  const boostOn = (keys.ShiftLeft || keys.ShiftRight) && ship.shield > 1;
  const mult = boostOn ? 1.9 : 1;
  if (boostOn) { ship.shield = Math.max(0, ship.shield - dt * 22); ship.thrust = 1; }
  else ship.thrust = Math.max(0, ship.thrust - dt * 4);

  ship.vx = (ship.vx + ax * accel * mult * dt) * fric;
  ship.vy = (ship.vy + ay * accel * mult * dt) * fric;
  ship.x = clamp(ship.x + ship.vx * dt, 20, W - 20);
  ship.y = clamp(ship.y + ship.vy * dt, 40, H - 20);

  /* мышь/тач — плавание к курсору */
  if (pointer && !ax && !ay) {
    ship.x += (pointer.x - ship.x) * Math.min(1, dt * 8);
    ship.y += (pointer.y - ship.y) * Math.min(1, dt * 8);
  }

  /* --- стрельба --- */
  ship.cooldown -= dt;
  if ((keys.Space || mouseDown) && ship.cooldown <= 0) {
    ship.cooldown = boostOn ? .11 : .16;
    bullets.push({ x: ship.x - 10, y: ship.y - 18, vy: -620 });
    bullets.push({ x: ship.x + 10, y: ship.y - 18, vy: -620 });
    Sfx.shoot();
  }
  for (const b of bullets) b.y += b.vy * dt;
  bullets = bullets.filter((b) => b.y > -30);

  /* --- спавн волн --- */
  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    spawnEnemy();
    spawnTimer = Math.max(.25, 1.1 - wave * .07) * rand(.6, 1.2);
  }
  /* прогресс волн по очкам */
  if (score >= wave * 900) {
    wave++; hudWave.textContent = wave;
    Sfx.wave();
    ship.shield = Math.min(100, ship.shield + 15);
  }

  /* --- враги --- */
  for (const e of enemies) {
    e.wob += dt * 3;
    e.y += e.speed * dt;
    e.x += Math.sin(e.wob) * (e.type === "red" ? 90 : 40) * dt;
    e.x = clamp(e.x, 24, W - 24);
    /* стрельба по игроку */
    e.fireCd -= dt;
    if (e.fireCd <= 0 && e.y > 30 && e.y < H - 160) {
      e.fireCd = e.fire * rand(.8, 1.4);
      const dx = ship.x - e.x, dy = ship.y - e.y, d = Math.hypot(dx, dy) || 1;
      particles.push({ x: e.x, y: e.y + e.r, vx: dx / d * 240, vy: dy / d * 240, life: 2.2, t: 0, color: "#ff2244", r: 5, bullet: true });
    }
  }

  /* --- столкновения пульс->враг --- */
  for (const b of bullets) {
    for (const e of enemies) {
      if (e.hp > 0 && dist2(b.x, b.y, e.x, e.y) < (e.r + 5) ** 2) {
        e.hp--; b.dead = true; combo++;
        burst(b.x, b.y, e.color, 4, 120);
        Sfx.hit();
        if (e.hp <= 0) {
          const gain = Math.round(e.score * (1 + combo / 25) * (doubleTimer > 0 ? 2 : 1));
          score += gain;
          burst(e.x, e.y, e.color, 26, 300);
          shake = Math.min(14, shake + 6);
          Sfx.boom();
          if (Math.random() < .3) spawnPickup(e.x, e.y);
        }
        break;
      }
    }
  }
  bullets = bullets.filter((b) => !b.dead);
  enemies = enemies.filter((e) => e.hp > 0 && e.y < H + 60);

  /* --- частицы (включая вражеские пули) --- */
  for (const p of particles) {
    p.t += dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (!p.bullet) { p.vx *= .96; p.vy *= .96; }
    /* вражеская пуля бьёт игрока */
    if (p.bullet && dist2(p.x, p.y, ship.x, ship.y) < (ship.r + p.r) ** 2) {
      p.dead = true; damage(14);
    }
  }
  particles = particles.filter((p) => p.t < p.life && !p.dead);

  /* --- таран --- */
  for (const e of enemies) {
    if (dist2(e.x, e.y, ship.x, ship.y) < (e.r + ship.r - 6) ** 2) {
      e.hp = 0; burst(e.x, e.y, e.color, 24, 320); damage(26); shake = 16;
    }
  }
  enemies = enemies.filter((e) => e.hp > 0);

  /* --- пикапы --- */
  for (const pk of pickups) {
    pk.y += pk.vy * dt; pk.life -= dt; pk.spin += dt * 4;
    if (dist2(pk.x, pk.y, ship.x, ship.y) < 34 ** 2) {
      pk.dead = true; Sfx.pickup();
      if (pk.kind === "score") score += Math.round(150 * (doubleTimer > 0 ? 2 : 1));
      if (pk.kind === "repair") ship.shield = Math.min(100, ship.shield + 30);
      if (pk.kind === "double") doubleTimer = 10;
      burst(pk.x, pk.y, pk.color, 10, 160);
    }
  }
  pickups = pickups.filter((p) => !p.dead && p.y < H + 30 && p.life > 0);

  if (doubleTimer > 0) doubleTimer -= dt;
  shake = Math.max(0, shake - dt * 40);

  /* регенерация щита */
  if (!boostOn) ship.shield = Math.min(100, ship.shield + dt * 3);

  /* HUD */
  hudScore.textContent = score;
  hudMult.textContent = doubleTimer > 0 ? `×2 (${doubleTimer.toFixed(0)})` : combo > 10 ? `combo ${combo}` : "×1";
  shieldFill.style.width = ship.shield + "%";
  shieldFill.style.background = ship.shield < 30
    ? "linear-gradient(90deg,#ff4d6d,#ff8f4d)"
    : "linear-gradient(90deg,#7de3ff,#8dff7d)";
}

function damage(amount) {
  ship.shield -= amount;
  combo = 0;
  Sfx.hit();
  shake = Math.max(shake, 10);
  burst(ship.x, ship.y, "#7de3ff", 12, 200);
  if (ship.shield <= 0) gameOver();
}

/* ================= отрисовка ================= */
function drawAmogus(x, y, r, color, angle = 0, glow = true) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (glow) { ctx.shadowColor = color; ctx.shadowBlur = 18; }
  ctx.fillStyle = color;
  /* тело */
  ctx.beginPath();
  ctx.moveTo(-r * .6, -r * .2);
  ctx.quadraticCurveTo(-r * .65, -r * 1.1, 0, -r * 1.15);
  ctx.quadraticCurveTo(r * .65, -r * 1.1, r * .6, -r * .2);
  ctx.lineTo(r * .6, r * .55);
  ctx.quadraticCurveTo(r * .6, r * .8, r * .3, r * .8);
  ctx.lineTo(r * .12, r * .8); ctx.lineTo(r * .12, r * .55);
  ctx.lineTo(-r * .12, r * .55); ctx.lineTo(-r * .12, r * .8);
  ctx.lineTo(-r * .3, r * .8);
  ctx.quadraticCurveTo(-r * .6, r * .8, -r * .6, r * .55);
  ctx.closePath(); ctx.fill();
  /* ножки */
  ctx.fillRect(-r * .45, r * .55, r * .3, r * .45);
  ctx.fillRect(r * .15, r * .55, r * .3, r * .45);
  /* визор */
  ctx.shadowBlur = 0;
  ctx.fillStyle = "#bfeaff";
  ctx.beginPath();
  ctx.ellipse(r * .18, -r * .45, r * .42, r * .26, -.15, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "#0a1a2e";
  ctx.beginPath();
  ctx.ellipse(r * .3, -r * .45, r * .18, r * .12, -.15, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function draw() {
  ctx.save();
  if (shake > 0) ctx.translate(rand(-shake, shake) * .5, rand(-shake, shake) * .5);

  /* фон */
  ctx.fillStyle = "#05070f";
  ctx.fillRect(-20, -20, W + 40, H + 40);
  for (const s of stars) {
    s.y += s.z * 140 * .016;
    if (s.y > H) { s.y = 0; s.x = Math.random() * W; }
    ctx.globalAlpha = .25 + s.z * .7;
    ctx.fillStyle = "#9db8ff";
    ctx.fillRect(s.x, s.y, s.z * 2.2, s.z * 2.2);
  }
  ctx.globalAlpha = 1;

  /* пикапы */
  for (const pk of pickups) {
    ctx.save();
    ctx.translate(pk.x, pk.y);
    ctx.rotate(Math.sin(pk.spin) * .3);
    ctx.shadowColor = pk.color; ctx.shadowBlur = 16;
    ctx.strokeStyle = pk.color; ctx.lineWidth = 3;
    ctx.strokeRect(-11, -11, 22, 22);
    ctx.fillStyle = pk.color;
    ctx.font = "bold 14px Rubik"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(pk.kind === "score" ? "$" : pk.kind === "repair" ? "+" : "×2", 0, 1);
    ctx.restore();
  }

  /* пули игрока */
  ctx.shadowBlur = 12;
  for (const b of bullets) {
    ctx.shadowColor = "#ffd76d"; ctx.fillStyle = "#ffe9a3";
    ctx.fillRect(b.x - 2, b.y - 12, 4, 14);
  }

  /* частицы */
  for (const p of particles) {
    const k = 1 - p.t / p.life;
    ctx.globalAlpha = k;
    ctx.shadowColor = p.color; ctx.shadowBlur = p.bullet ? 14 : 8;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (p.bullet ? 1 : k), 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;

  /* враги */
  for (const e of enemies) {
    drawAmogus(e.x, e.y, e.r, e.color, Math.PI, false);
    if (e.maxHp > 2 && e.hp < e.maxHp) {
      ctx.fillStyle = "rgba(255,255,255,.15)";
      ctx.fillRect(e.x - 16, e.y - e.r - 14, 32, 4);
      ctx.fillStyle = e.color;
      ctx.fillRect(e.x - 16, e.y - e.r - 14, 32 * (e.hp / e.maxHp), 4);
    }
  }

  /* корабль-амогус */
  if (running && !paused) {
    /* выхлоп форсажа */
    if (ship.thrust > 0) {
      ctx.shadowColor = "#ff8f4d"; ctx.shadowBlur = 20;
      ctx.fillStyle = "rgba(255,143,77,.8)";
      ctx.beginPath();
      ctx.moveTo(ship.x - 7, ship.y + 18);
      ctx.lineTo(ship.x, ship.y + 18 + rand(14, 30) * ship.thrust);
      ctx.lineTo(ship.x + 7, ship.y + 18);
      ctx.fill();
    }
    /* щит-ореол */
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(125,227,255,${.12 + ship.shield / 400})`;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(ship.x, ship.y, 30, 0, TAU); ctx.stroke();
    drawAmogus(ship.x, ship.y, ship.r, doubleTimer > 0 ? "#ffd76d" : "#ff4d6d");
  }

  ctx.restore();
}

/* ================= цикл ================= */
function loop(t) {
  if (!running) return;
  rafId = requestAnimationFrame(loop);
  const dt = Math.min(.033, (t - lastT) / 1000 || .016);
  lastT = t;
  if (!paused) update(dt);
  draw();
}

/* ================= экраны и flow ================= */
function show(el) {
  menuEl.classList.remove("active");
  gameEl.classList.remove("active");
  el.classList.add("active");
}

function startGame() {
  resetGame();
  show(gameEl);
  hudScore.textContent = "0"; hudWave.textContent = "1"; hudMult.textContent = "×1";
  overlay.classList.add("hidden");
  running = true; paused = false; lastT = performance.now();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(loop);
}

function togglePause() {
  paused = !paused;
  overlay.classList.toggle("hidden", !paused);
  if (paused) {
    ovTitle.textContent = "Пауза";
    ovText.textContent = "Экипаж ждёт твоей команды.";
    ovRecord.classList.add("hidden");
    ovName.style.display = "none";
    ovMain.textContent = "Продолжить";
    ovMain.onclick = togglePause;
    ovAlt.onclick = quitToMenu;
  }
}

function gameOver() {
  running = false;
  Sfx.over();
  const lb = loadLb();
  const best = lb.length ? lb[0].score : 0;
  const isRecord = score > 0 && score > best;
  ovTitle.textContent = "💀 Предатель победил";
  ovText.textContent = `Очки: ${score} · Волна: ${wave}`;
  ovRecord.classList.toggle("hidden", !isRecord);
  ovName.style.display = isRecord ? "block" : "none";
  ovName.value = localStorage.getItem(NAME_KEY) || "";
  ovMain.textContent = isRecord ? "Сохранить" : "Ещё раз";
  ovMain.onclick = () => {
    if (isRecord) {
      const name = (ovName.value.trim() || "АМОГУС").slice(0, 12);
      localStorage.setItem(NAME_KEY, name);
      lb.push({ name, score });
      lb.sort((a, b) => b.score - a.score);
      saveLb(lb);
    }
    startGame();
  };
  ovAlt.textContent = "В меню";
  ovAlt.onclick = quitToMenu;
  overlay.classList.remove("hidden");
}

function quitToMenu() {
  running = false; paused = false;
  cancelAnimationFrame(rafId);
  overlay.classList.add("hidden");
  show(menuEl);
  renderLb();
}
$("btn-sound").addEventListener("click", () => {
  const state = Sfx.toggle();
  $("btn-sound").textContent = state ? "🔊" : "🔇";
});
$("btn-pause").addEventListener("click", togglePause);
$("btn-quit").addEventListener("click", quitToMenu);
$("btn-play").addEventListener("click", startGame);
$("btn-howto").addEventListener("click", () => {
  document.querySelector(".panels").scrollIntoView({ behavior: "smooth" });
});

/* reveal-анимация панелей */
const io = new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting) { e.target.classList.add("revealed"); io.unobserve(e.target); }
}), { threshold: .15 });
document.querySelectorAll("[data-reveal]").forEach((el) => io.observe(el));

/* пауза при уходе со вкладки */
document.addEventListener("visibilitychange", () => {
  if (document.hidden && running && !paused) togglePause();
});

})();
