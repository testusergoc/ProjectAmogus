/* ============================================================
 *  DEEP SIGNAL · ECHO-9 — клиент
 *  Canvas-радар, осциллограф, HUD и управление.
 * ============================================================ */
(function () {
  'use strict';

  const DS = window.DeepSignal;
  const $ = (id) => document.getElementById(id);
  const radar = $('radar');
  const scope = $('scope');
  const rctx = radar.getContext('2d');
  const sctx = scope.getContext('2d');
  const BEST_KEY = 'deep-signal.best';

  const state = {
    game: null,
    started: false,
    last: 0,
    raf: 0,
    elapsed: 0,
    message: '',
    log: [],
    audio: null,
    best: loadBest(),
  };

  function loadBest() {
    try { return Math.max(0, parseInt(localStorage.getItem(BEST_KEY) || '0', 10) || 0); }
    catch (e) { return 0; }
  }

  function saveBest(value) {
    state.best = Math.max(state.best, value || 0);
    try { localStorage.setItem(BEST_KEY, String(state.best)); } catch (e) { /* приватный режим */ }
  }

  function seedNow() {
    return ((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  }

  function newGame() {
    state.game = DS.createGame({ seed: seedNow(), rounds: 5 });
    state.elapsed = 0;
    state.last = 0;
    state.message = '';
    state.log = [];
    $('overlay').hidden = true;
    addLog('Смена открыта. Несущая в зоне поиска.', 'good');
    syncUI();
  }

  function addLog(text, kind) {
    if (!text) return;
    state.log.unshift({ text, kind: kind || '' });
    if (state.log.length > 5) state.log.pop();
    const box = $('log');
    box.textContent = '';
    for (const item of state.log) {
      const p = document.createElement('p');
      p.textContent = item.text;
      if (item.kind) p.className = item.kind;
      box.appendChild(p);
    }
  }

  function statusLine(g) {
    if (g.status === 'playing') return 'КАНАЛ ОТКРЫТ';
    if (g.status === 'hit') return 'ЦЕЛЬ ЗАХВАЧЕНА';
    if (g.status === 'timeout') return 'ЦЕЛЬ УШЛА';
    if (g.status === 'won') return 'СМЕНА ЗАКРЫТА';
    return 'СВЯЗЬ ПОТЕРЯНА';
  }

  function lockLabel(g) {
    if (g.status === 'hit' || g.status === 'timeout') return 'СЛЕДУЮЩАЯ ЦЕЛЬ';
    if (g.status === 'won' || g.status === 'lost') return 'НОВАЯ СМЕНА';
    return 'ЗАХВАТИТЬ';
  }

  function syncUI() {
    const g = state.game;
    if (!g) return;
    const r = DS.readout(g);
    const objective = DS.shape(g.objective.shape);
    $('roundLabel').textContent = 'СМЕНА ' + g.round + ' / ' + g.rounds;
    $('targetShape').textContent = objective.name;
    $('shapeGlyph').textContent = objective.glyph;
    $('targetBand').textContent = g.objective.band[0] + '—' + g.objective.band[1];
    $('targetTol').textContent = '±' + g.objective.tolerance;
    $('freqBig').textContent = g.tuning.toFixed(1);
    $('gainVal').textContent = Math.round(g.gain * 100);
    $('qualityVal').textContent = Math.round(r.signal * 100);
    $('gainFill').style.width = Math.round(g.gain * 100) + '%';
    $('qualityFill').style.width = Math.round(r.signal * 100) + '%';
    $('scoreVal').textContent = String(g.score).padStart(4, '0');
    $('livesVal').textContent = g.lives > 0 ? Array(g.lives).fill('●').join(' ') : '—';
    $('comboVal').textContent = 'x' + g.combo;
    $('bestVal').textContent = String(Math.max(state.best, g.score)).padStart(4, '0');
    $('statusText').textContent = statusLine(g);
    $('lockLabel').textContent = lockLabel(g);
    $('lockBtn').disabled = false;
    const secs = Math.floor(state.elapsed);
    $('clock').textContent = [Math.floor(secs / 3600), Math.floor(secs / 60) % 60, secs % 60].map((n) => String(n).padStart(2, '0')).join(':');
    if (g.message && g.message !== state.message) {
      state.message = g.message;
      const kind = g.status === 'hit' ? 'good' : (g.status === 'lost' ? 'bad' : (g.lastLock && !g.lastLock.ok && g.lastLock.reason === 'weak' ? '' : ''));
      addLog(g.message, kind);
    }
  }

  function beep(freq, duration, type, volume) {
    try {
      if (!state.audio) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        state.audio = new Ctx();
      }
      const ac = state.audio;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, ac.currentTime);
      gain.gain.setValueAtTime(0.0001, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(volume || 0.025, ac.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + (duration || 0.12));
      osc.connect(gain).connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + (duration || 0.12) + 0.02);
    } catch (e) { /* звук не критичен */ }
  }

  function doLock() {
    const g = state.game;
    if (!g || !state.started) return;
    if (g.status === 'won' || g.status === 'lost') { restart(); return; }
    if (g.status === 'hit' || g.status === 'timeout') {
      DS.advance(g);
      beep(620, 0.08, 'triangle', 0.02);
      if (g.status === 'won') finish();
      syncUI();
      return;
    }
    const res = DS.lock(g);
    if (res.ok) {
      beep(880, 0.14, 'sine', 0.04);
      setTimeout(() => beep(1320, 0.12, 'sine', 0.025), 90);
    } else {
      beep(180, 0.16, 'square', 0.025);
    }
    if (g.status === 'lost') finish();
    syncUI();
  }

  function finish() {
    const g = state.game;
    saveBest(g.score);
    const won = g.status === 'won';
    $('resultTitle').textContent = won ? 'ЦЕЛЬ ОПОЗНАНА' : 'СВЯЗЬ ПОТЕРЯНА';
    $('resultText').textContent = won
      ? 'Все цели в секторе опознаны. Пост «Эхо-9» передаёт координаты на базу. Смена закрыта, оператор свободен.'
      : 'Последняя несущая ушла в шум. Пост «Эхо-9» переходит в режим тишины. Попробуйте смену ещё раз — глубина не любит спешки.';
    $('resultScore').textContent = String(g.score);
    $('resultCombo').textContent = String(g.maxCombo);
    $('resultBest').textContent = String(state.best);
    $('overlay').hidden = false;
    state.started = false;
    cancelAnimationFrame(state.raf);
    beep(won ? 520 : 120, won ? 0.4 : 0.5, won ? 'sine' : 'sawtooth', 0.03);
  }

  function restart() {
    if (!$('boot').hidden) return;
    $('overlay').hidden = true;
    newGame();
    state.started = true;
    state.last = 0;
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(loop);
  }

  function start() {
    if (!state.game) newGame();
    $('boot').hidden = true;
    $('shell').hidden = false;
    $('shell').setAttribute('aria-hidden', 'false');
    state.started = true;
    state.last = 0;
    beep(440, 0.08, 'sine', 0.025);
    setTimeout(() => beep(660, 0.1, 'sine', 0.02), 80);
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(loop);
  }

  function loop(now) {
    if (!state.started) return;
    const t = now || performance.now();
    const dt = state.last ? Math.min(0.15, (t - state.last) / 1000) : 0;
    state.last = t;
    state.elapsed += dt;
    const g = state.game;
    if (g.status === 'playing') DS.tick(g, dt);
    if ((g.status === 'lost' || g.status === 'won') && state.started) { finish(); return; }
    syncUI();
    drawRadar(t / 1000);
    drawScope(t / 1000);
    state.raf = requestAnimationFrame(loop);
  }

  function grid(ctx, w, h, stepX, stepY, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += stepX) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = 0; y <= h; y += stepY) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }

  function drawRadar(t) {
    const g = state.game;
    if (!g) return;
    const w = radar.width, h = radar.height;
    rctx.clearRect(0, 0, w, h);
    rctx.fillStyle = '#03100b';
    rctx.fillRect(0, 0, w, h);
    grid(rctx, w, h, w / 20, h / 8, 'rgba(125,255,192,0.06)');

    const pad = 54;
    const xOf = (freq) => pad + (freq / 100) * (w - pad * 2);
    const band = g.objective.band;
    const bx = xOf(band[0]), bw = xOf(band[1]) - bx;
    rctx.fillStyle = 'rgba(255,196,107,0.07)';
    rctx.fillRect(bx, 0, bw, h);
    rctx.strokeStyle = 'rgba(255,196,107,0.28)';
    rctx.setLineDash([5, 6]);
    rctx.beginPath(); rctx.moveTo(bx, 0); rctx.lineTo(bx, h); rctx.moveTo(bx + bw, 0); rctx.lineTo(bx + bw, h); rctx.stroke();
    rctx.setLineDash([]);
    rctx.fillStyle = 'rgba(255,196,107,0.65)';
    rctx.font = '10px "Nimbus Mono PS", monospace';
    rctx.fillText('ЗОНА ПОИСКА', bx + 8, 22);

    // Контакты: вертикальные следы, у каждого свой характер.
    for (let i = 0; i < g.contacts.length; i++) {
      const c = g.contacts[i];
      const x = xOf(c.freq);
      const dist = Math.abs(c.freq - g.tuning);
      const near = dist <= DS.TOLERANCE;
      const alpha = near ? 0.9 : 0.28;
      const height = 40 + c.amp * 220;
      const y0 = h / 2 - height / 2 + Math.sin(t * 0.7 + c.phase) * 5;
      rctx.strokeStyle = near ? 'rgba(255,196,107,' + alpha + ')' : 'rgba(125,255,192,' + alpha + ')';
      rctx.lineWidth = near ? 2 : 1;
      rctx.beginPath();
      for (let y = y0; y < y0 + height; y += 7) {
        const wobble = Math.sin(y * 0.07 + t * 2 + c.phase) * (near ? 7 : 3);
        if (y === y0) rctx.moveTo(x + wobble, y); else rctx.lineTo(x + wobble, y);
      }
      rctx.stroke();
      if (near) {
        rctx.fillStyle = 'rgba(255,196,107,0.9)';
        rctx.beginPath(); rctx.arc(x, h / 2, 3, 0, Math.PI * 2); rctx.fill();
      }
    }

    // Курсор настройки.
    const tx = xOf(g.tuning);
    rctx.strokeStyle = 'rgba(125,255,192,0.95)';
    rctx.lineWidth = 1;
    rctx.beginPath(); rctx.moveTo(tx, 0); rctx.lineTo(tx, h); rctx.stroke();
    rctx.fillStyle = '#7dffc0';
    rctx.beginPath(); rctx.moveTo(tx - 6, 0); rctx.lineTo(tx + 6, 0); rctx.lineTo(tx, 12); rctx.closePath(); rctx.fill();

    // Развёртка.
    const sweep = (t * 0.18) % 1;
    const sx = pad + sweep * (w - pad * 2);
    const grad = rctx.createLinearGradient(sx - 120, 0, sx, 0);
    grad.addColorStop(0, 'rgba(125,255,192,0)');
    grad.addColorStop(1, 'rgba(125,255,192,0.12)');
    rctx.fillStyle = grad;
    rctx.fillRect(sx - 120, 0, 120, h);
    rctx.strokeStyle = 'rgba(125,255,192,0.28)';
    rctx.beginPath(); rctx.moveTo(sx, 0); rctx.lineTo(sx, h); rctx.stroke();

    // Шкала частот вынесена в подпись под радаром.
  }

  function drawScope(t) {
    const g = state.game;
    if (!g) return;
    const w = scope.width, h = scope.height;
    sctx.clearRect(0, 0, w, h);
    sctx.fillStyle = '#03100b';
    sctx.fillRect(0, 0, w, h);
    grid(sctx, w, h, w / 16, h / 6, 'rgba(125,255,192,0.055)');
    sctx.strokeStyle = 'rgba(125,255,192,0.16)';
    sctx.beginPath(); sctx.moveTo(0, h / 2); sctx.lineTo(w, h / 2); sctx.stroke();

    const readout = DS.readout(g);
    const target = { shape: g.objective.shape, amp: 0.55, phase: 0 };
    const ghost = DS.waveform(target, 160, t * 0.7);
    drawWave(sctx, ghost, w, h, 'rgba(255,196,107,0.2)', 1, true);
    if (readout.contact) {
      const live = DS.waveform(readout.contact, 160, t * 1.4);
      const strength = 0.35 + readout.signal * 0.65;
      drawWave(sctx, live, w, h, 'rgba(125,255,192,0.95)', strength, false);
    } else {
      const noise = DS.waveform(null, 160, t);
      drawWave(sctx, noise, w, h, 'rgba(95,158,131,0.35)', 1, false);
    }
  }

  function drawWave(ctx, data, w, h, color, strength, dashed) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = dashed ? 1 : 1.6;
    if (dashed) ctx.setLineDash([4, 5]);
    ctx.shadowColor = color;
    ctx.shadowBlur = dashed ? 0 : 10;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * w;
      const y = h / 2 - data[i] * (h * 0.34) * strength;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function tune(delta) {
    if (!state.game || !state.started) return;
    if (state.game.status !== 'playing') return;
    DS.nudgeTuning(state.game, delta);
    syncUI();
  }

  function gain(delta) {
    if (!state.game || !state.started) return;
    if (state.game.status !== 'playing') return;
    DS.setGain(state.game, state.game.gain + delta);
    syncUI();
  }

  function bindHold(el, fn) {
    let delay = 0, repeat = 0;
    const stop = () => { clearTimeout(delay); clearInterval(repeat); delay = 0; repeat = 0; };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fn();
      delay = setTimeout(() => { repeat = setInterval(fn, 85); }, 260);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, stop));
    el.addEventListener('click', (e) => { if (e.detail === 0) fn(); });
  }

  function bindInput() {
    $('startBtn').addEventListener('click', start);
    $('againBtn').addEventListener('click', restart);
    $('lockBtn').addEventListener('click', doLock);
    bindHold(document.querySelector('[data-act="tuneDown"]'), () => tune(-1));
    bindHold(document.querySelector('[data-act="tuneUp"]'), () => tune(1));
    bindHold(document.querySelector('[data-act="gainDown"]'), () => gain(-0.05));
    bindHold(document.querySelector('[data-act="gainUp"]'), () => gain(0.05));
    window.addEventListener('keydown', (e) => {
      if (e.target && /input|textarea/i.test(e.target.tagName)) return;
      const fine = e.shiftKey ? 0.2 : 1;
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') { e.preventDefault(); tune(-fine); }
      else if (e.code === 'ArrowRight' || e.code === 'KeyD') { e.preventDefault(); tune(fine); }
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') { e.preventDefault(); gain(0.05); }
      else if (e.code === 'ArrowDown' || e.code === 'KeyS') { e.preventDefault(); gain(-0.05); }
      else if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); doLock(); }
      else if (e.code === 'KeyR') { e.preventDefault(); restart(); }
    });
  }

  function init() {
    $('shell').hidden = true;
    bindInput();
    newGame();
  }

  init();
})();
