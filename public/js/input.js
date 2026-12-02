/* ============================================================
 *  input.js — клавиатура + мобильный виртуальный джойстик.
 *  Экспортирует вектор движения (-1..1) и точку наведения.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const keys = {};
  const joy = { active: false, id: null, cx: 0, cy: 0, x: 0, y: 0, mag: 0 };
  let aim = { x: 0, y: 0, active: false };
  const pressOnce = [];
  const holds = {};
  let enabled = false;
  let uiScale = 1;

  function setEnabled(v) { enabled = !!v; }
  function setUiScale(s) { uiScale = s; }

  function onKey(e, down) {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].indexOf(code) >= 0) e.preventDefault();
    // Один физический keydown — одно нажатие. Раньше спецклавиши попадали в
    // очередь дважды (общий push + отдельная строка на каждую), и действие
    // срабатывало повторно; автоповтор клавиатуры давал третье нажатие.
    if (down && !keys[code] && !e.repeat) pressOnce.push(code);
    keys[code] = down;
  }

  root.addEventListener('keydown', (e) => { if (e.target && /input|textarea/i.test(e.target.tagName)) return; onKey(e, true); }, { passive: false });
  root.addEventListener('keyup', (e) => { if (e.target && /input|textarea/i.test(e.target.tagName)) return; onKey(e, false); }, { passive: false });
  root.addEventListener('blur', () => { for (const k in keys) keys[k] = false; joy.active = false; joy.mag = 0; });

  /* --- Мышь (прицеливание и клики по HUD) --- */
  function getVector() {
    let mx = 0, my = 0;
    if (enabled) {
      if (keys.KeyA || keys.ArrowLeft) mx -= 1;
      if (keys.KeyD || keys.ArrowRight) mx += 1;
      if (keys.KeyW || keys.ArrowUp) my -= 1;
      if (keys.KeyS || keys.ArrowDown) my += 1;
    }
    if (joy.active && joy.mag > 0.12) {
      // Множитель 1.35 — до края: раньше даже полное отклонение стика
      // давало 0.85 от максимума, и на телефоне герой полз медленнее.
      mx += (joy.x - joy.cx) / 52 * 1.35;
      my += (joy.y - joy.cy) / 52 * 1.35;
    }
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    return { mx, my };
  }

  function isDown(code) { return !!keys[code]; }
  function consumePresses() { const p = pressOnce.slice(); pressOnce.length = 0; return p; }
  /** Забрать одно конкретное нажатие (не трогая остальные). */
  function consumePress(code) {
    const i = pressOnce.indexOf(code);
    if (i < 0) return false;
    pressOnce.splice(i, 1);
    return true;
  }

  function setAim(x, y) { aim.x = x; aim.y = y; aim.active = true; }

  /* --- Виртуальный джойстик --- */
  function joystickElement() {
    return document.getElementById('joystick');
  }

  // На узких экранах кнопки действий занимают правый нижний угол:
  // зона джойстика сужается, чтобы палец не попадал под кнопки.
  function joystickZone(width) {
    return width <= 700 ? 0.42 : 0.55;
  }

  root.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0];
    if (!t) return;
    // Левая половина экрана — джойстик.
    if (t.clientX < root.innerWidth * joystickZone(root.innerWidth)) {
      joy.active = true; joy.id = t.identifier;
      joy.cx = t.clientX; joy.cy = t.clientY;
      joy.x = t.clientX; joy.y = t.clientY; joy.mag = 0;
      const el = joystickElement();
      if (el) {
        el.style.display = 'block';
        el.style.left = (t.clientX - 60) + 'px';
        el.style.top = (t.clientY - 60) + 'px';
        const knob = el.querySelector('.knob');
        if (knob) knob.style.transform = 'translate(0px,0px)';
      }
    } else {
      // Правая половина — прицел/действие.
      setAim(t.clientX, t.clientY);
      pressOnce.push('Tap');
      aim.tapX = t.clientX; aim.tapY = t.clientY;
      aim.swipe = { id: t.identifier, x: t.clientX, y: t.clientY };
    }
  }, { passive: true });

  root.addEventListener('touchmove', (e) => {
    for (const t of e.changedTouches) {
      if (joy.active && t.identifier === joy.id) {
        joy.x = t.clientX; joy.y = t.clientY;
        let dx = t.clientX - joy.cx, dy = t.clientY - joy.cy;
        const len = Math.hypot(dx, dy);
        const max = 52;
        if (len > max) { dx = dx / len * max; dy = dy / len * max; }
        joy.mag = Math.min(1, len / max);
        const el = joystickElement();
        if (el) {
          const knob = el.querySelector('.knob');
          if (knob) knob.style.transform = `translate(${dx}px,${dy}px)`;
        }
      }
    }
  }, { passive: true });

  function endTouch(e) {
    for (const t of e.changedTouches) {
      if (joy.active && t.identifier === joy.id) {
        joy.active = false; joy.id = null; joy.mag = 0;
        const el = joystickElement();
        if (el) el.style.display = 'none';
      }
      if (aim.swipe && t.identifier === aim.swipe.id) {
        const dx = t.clientX - aim.swipe.x, dy = t.clientY - aim.swipe.y;
        // Свайп вверх по правой половине — то же, что E: действие/убийство.
        if (dy < -40 && Math.abs(dx) < 60) pressOnce.push('KeyE');
        aim.swipe = null;
      }
    }
  }
  root.addEventListener('touchend', endTouch);
  root.addEventListener('touchcancel', endTouch);

  root.addEventListener('mousemove', (e) => { setAim(e.clientX, e.clientY); });

  VP.input = {
    getVector, isDown, consumePresses, consumePress, setEnabled, setAim, setUiScale,
    get aim() { return aim; },
    get joystick() { return joy; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
