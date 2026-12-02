/* ============================================================
 *  net.js — WebSocket-клиент с авто-переподключением.
 *  Публичный API: VP.net.connect(name), .send(msg), .on(type, fn)
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const listeners = {};
  let socket = null;
  let connected = false;
  let reconnectAttempts = 0;
  let manualClose = false;
  let pending = [];
  let profile = { name: '', colorId: null };
  let reconnectTimer = 0;

  function emit(type, data) {
    const l = listeners[type];
    if (l) for (const fn of l.slice()) { try { fn(data); } catch (e) { console.error(e); } }
    const any = listeners['*'];
    if (any) for (const fn of any.slice()) { try { fn(type, data); } catch (e) { console.error(e); } }
  }

  function url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + location.host + '/ws';
  }

  function connect() {
    manualClose = false;
    // Старый таймер переподключения больше не нужен: иначе два цикла
    // держат по сокету и дублируют hello.
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; }
    try { socket = new WebSocket(url()); } catch (e) { emit('offline'); return; }
    socket.onopen = () => {
      connected = true;
      reconnectAttempts = 0;
      emit('connected');
      if (profile.name) send({ type: 'hello', name: profile.name, colorId: profile.colorId });
      for (const m of pending) send(m);
      pending = [];
    };
    socket.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || !msg.type) return;
      emit(msg.type, msg);
    };
    socket.onclose = () => {
      connected = false;
      emit('disconnected');
      if (manualClose) return;
      reconnectAttempts++;
      if (reconnectAttempts > 6) { emit('offline'); return; }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = 0;
        // Пока таймер тикал, пользователь мог уйти в меню.
        if (manualClose) return;
        connect();
        // Квадратичный backoff: при падении сервера 20 клиентов не должны
        // долбить его каждые 600 мс — 0.6 → 2.4 → 5.4 → 8 с.
      }, Math.min(8000, 600 * reconnectAttempts * reconnectAttempts));
    };
    socket.onerror = () => { /* onclose обработает */ };
  }

  function send(msg) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
      return true;
    }
    if (pending.length < 40) pending.push(msg);
    return false;
  }

  function on(type, fn) {
    (listeners[type] = listeners[type] || []).push(fn);
    return () => {
      const i = listeners[type].indexOf(fn);
      if (i >= 0) listeners[type].splice(i, 1);
    };
  }

  function setProfile(name, colorId) {
    profile.name = name;
    profile.colorId = colorId;
    if (connected) send({ type: 'hello', name, colorId });
  }

  function close() {
    manualClose = true;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; }
    reconnectAttempts = 0;
    pending = [];
    if (socket) socket.close();
    connected = false;
  }

  VP.net = {
    connect, send, on, setProfile, close,
    get connected() { return connected; },
    get profile() { return profile; },
    // Для тестов: доступ к текущему сокету, чтобы прогнать боевой onmessage.
    __testSocket: () => socket,
  };
})(typeof window !== 'undefined' ? window : globalThis);
