/* ============================================================
 *  audio.js — процедурный звук на WebAudio. Без аудиофайлов.
 *  Звуки: шаги, убийство, тревога, клики, голосование,
 *  взрыв, вентиляция, завершение задания, фоновый гул.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  let ctx = null;
  let master = null;
  let ambience = null;
  let enabled = true;
  let unlocked = false;

  function ensure() {
    if (ctx) return ctx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      // Гул корабля: два расстроенных осциллятора + медленная модуляция.
      ambience = ctx.createGain();
      ambience.gain.value = 0.0;
      ambience.connect(master);
      const o1 = ctx.createOscillator();
      o1.type = 'sawtooth'; o1.frequency.value = 46;
      const o2 = ctx.createOscillator();
      o2.type = 'sine'; o2.frequency.value = 69;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 240;
      const g = ctx.createGain(); g.gain.value = 0.05;
      o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(ambience);
      o1.start(); o2.start();
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.07;
      const lfoGain = ctx.createGain(); lfoGain.gain.value = 18;
      lfo.connect(lfoGain); lfoGain.connect(o1.frequency);
      lfo.start();
    } catch (e) { ctx = null; }
    return ctx;
  }

  function unlock() {
    const c = ensure();
    if (!c) return;
    if (c.state === 'suspended') c.resume();
    unlocked = true;
    if (ambience) ambience.gain.setTargetAtTime(enabled ? 0.35 : 0, c.currentTime, 1.2);
  }

  function now() { return ctx ? ctx.currentTime : 0; }

  function tone(freq, dur, opts) {
    if (!enabled) return;
    const c = ensure();
    if (!c || c.state !== 'running') return;
    opts = opts || {};
    const t0 = now();
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = opts.type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (opts.slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, opts.slideTo), t0 + dur);
    const vol = (opts.volume == null ? 0.22 : opts.volume);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + (opts.attack || 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    let last = g;
    if (opts.filter) {
      const f = c.createBiquadFilter();
      f.type = opts.filter.type || 'lowpass';
      f.frequency.value = opts.filter.freq || 900;
      g.connect(f); last = f;
    }
    last.connect(master);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  function noise(dur, opts) {
    if (!enabled) return;
    const c = ensure();
    if (!c || c.state !== 'running') return;
    opts = opts || {};
    const t0 = now();
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = opts.type || 'bandpass';
    f.frequency.value = opts.freq || 800;
    f.Q.value = opts.q || 1.2;
    const g = c.createGain();
    g.gain.value = opts.volume == null ? 0.3 : opts.volume;
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t0);
  }

  const SFX = {
    click() { tone(520, 0.06, { type: 'triangle', volume: 0.12 }); },
    hover() { tone(700, 0.03, { type: 'sine', volume: 0.05 }); },
    task() {
      tone(660, 0.12, { type: 'triangle', volume: 0.16 });
      setTimeout(() => tone(880, 0.16, { type: 'triangle', volume: 0.16 }), 90);
      setTimeout(() => tone(1320, 0.22, { type: 'sine', volume: 0.12 }), 200);
    },
    kill() {
      noise(0.35, { freq: 300, volume: 0.5, q: 0.8 });
      tone(120, 0.4, { type: 'sawtooth', slideTo: 40, volume: 0.3 });
    },
    alarm() {
      tone(880, 0.28, { type: 'square', volume: 0.11 });
      setTimeout(() => tone(660, 0.28, { type: 'square', volume: 0.11 }), 300);
      setTimeout(() => tone(880, 0.28, { type: 'square', volume: 0.11 }), 600);
    },
    vent() { noise(0.4, { freq: 1400, volume: 0.35, q: 2 }); tone(300, 0.3, { type: 'sawtooth', slideTo: 140, volume: 0.14 }); },
    // Новая реплика в чате собрания: короткий двойной сигнал.
    ping() {
      tone(880, 0.1, { type: 'sine', volume: 0.15 });
      setTimeout(() => tone(1180, 0.12, { type: 'sine', volume: 0.12 }), 100);
    },
    meeting() {
      tone(300, 0.4, { type: 'square', volume: 0.1 });
      setTimeout(() => tone(420, 0.5, { type: 'square', volume: 0.1 }), 340);
    },
    vote() { tone(980, 0.08, { type: 'square', volume: 0.12 }); },
    eject() {
      noise(1.2, { freq: 500, volume: 0.4, q: 0.5 });
      tone(400, 1.6, { type: 'sawtooth', slideTo: 30, volume: 0.2 });
    },
    win() {
      [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => tone(f, 0.3, { type: 'triangle', volume: 0.18 }), i * 130));
    },
    lose() {
      [392, 330, 262, 196].forEach((f, i) => setTimeout(() => tone(f, 0.42, { type: 'sawtooth', volume: 0.14 }), i * 180));
    },
    step() { noise(0.05, { freq: 420, volume: 0.035, q: 0.6 }); },
    error() { tone(180, 0.18, { type: 'square', volume: 0.16, slideTo: 90 }); },
    sabotage() { tone(140, 0.7, { type: 'sawtooth', slideTo: 70, volume: 0.2 }); noise(0.8, { freq: 200, volume: 0.28 }); },
    tick() { tone(1200, 0.03, { type: 'square', volume: 0.05 }); },
  };

  function play(name) {
    if (!enabled || !unlocked) return;
    const f = SFX[name];
    if (f) { try { f(); } catch (e) { /* ignore */ } }
  }

  function setEnabled(v) {
    enabled = !!v;
    const c = ensure();
    if (c && ambience) ambience.gain.setTargetAtTime(enabled ? 0.35 : 0, c.currentTime, 0.4);
  }

  function setVolume(v) {
    const c = ensure();
    if (c && master) master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), c.currentTime, 0.1);
  }

  /** Короткий двойной сигнал: новая реплика в собрании. */
  function ping() {
    play('ping');
  }

  VP.audio = { unlock, play, setEnabled, ensure, setVolume, ping, get enabled() { return enabled; } };
})(typeof window !== 'undefined' ? window : globalThis);
