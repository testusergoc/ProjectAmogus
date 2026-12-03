/* ============================================================
 *  hud.js — весь DOM-интерфейс: меню, лобби, HUD, мини-игры,
 *  собрания, выброс, итоги. Никакой игровой логики ядра.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});
  const U = VP.util;
  const R = VP.render;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };

  function crewCanvas(w, h, color, opts) {
    const c = document.createElement('canvas');
    const dpr = Math.min(root.devicePixelRatio || 1, 2);
    c.width = w * dpr; c.height = h * dpr;
    c.style.width = w + 'px'; c.style.height = h + 'px';
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    R.drawCrewmate(ctx, Object.assign({
      x: w / 2, y: h * 0.62, scale: Math.min(w, h) / 62,
      hex: color.hex, hexDark: color.dark, hexLight: color.light,
      faceX: 0, faceY: 1, walkPhase: 0, moving: false, hat: 0,
    }, opts || {}));
    return c;
  }

  class UI {
    constructor(cb) {
      this.cb = cb || {};
      this.screen = 'menu';
      this.colors = VP.data.COLORS;
      this.colorId = null;
      this.localId = null;
      this.isHost = false;
      this.sabOpen = false;
      this.task = null;
      this.meetingData = null;
      this.voteTarget = null;
      this.skinId = 'plain';
      this.role = 'crew';
      this.myTasksProgress = root.__vp_tasksProgress || null;
      this.bindMenus();
      this.bindHud();
      this.bindTask();
      this.bindMeeting();
      this.bindLobby();
      this.bindEnd();
      this.bindReplay();
      this.buildColorRow();
      this.drawMenuStars();
      root.addEventListener('resize', () => this.measure());
      this.measure();
    }

    measure() {
      this.mobile = root.innerWidth < 700;
      this.minimap = this.minimap || new R.Minimap($('minimap'));
      const size = this.mobile ? 0 : (root.innerWidth < 1100 ? 140 : 170);
      if (size) { this.minimap.resize(size); $('minimapWrap').style.display = 'block'; }
      else $('minimapWrap').style.display = 'none';
    }

    /* ================= ЭКРАНЫ ================= */
    showScreen(name) {
      this.screen = name;
      $('menuScreen').classList.toggle('hidden', name !== 'menu');
      $('lobbyScreen').classList.toggle('hidden', name !== 'lobby');
      $('hud').classList.toggle('hidden', name !== 'game');
      const rs = $('replayScreen');
      if (rs) rs.classList.toggle('hidden', name !== 'replay');
      if (name !== 'game' && name !== 'replay') { this.closeTask(true); $('meetingScreen').classList.add('hidden'); }
      if (name === 'menu') this.drawMenuStars();
    }

    /* ================= МЕНЮ ================= */
    bindMenus() {
      const click = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', (e) => { VP.audio.play('click'); fn(e); }); };
      click('btnLocal', () => this.cb.onPlayLocal && this.cb.onPlayLocal());
      click('btnCreate', () => this.cb.onCreate && this.cb.onCreate());
      click('btnJoin', () => this.cb.onJoin && this.cb.onJoin($('codeInput').value));
      click('btnHow', () => this.openHelp());
      $('codeInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.cb.onJoin && this.cb.onJoin($('codeInput').value);
      });
      $('codeInput').addEventListener('input', (e) => {
        e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      });
      $('nameInput').addEventListener('input', (e) => {
        this.name = e.target.value.slice(0, 14);
        this.cb.onNameChange && this.cb.onNameChange(this.name);
      });
      $('skinRow').addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('.skin-dot') : null;
        if (!b) return;
        VP.audio.play('click');
        if (b.classList.contains('locked')) return;
        this.setSkin(b.dataset.skin);
        this.cb.onSkinChange && this.cb.onSkinChange(b.dataset.skin);
      });
      click('helpClose', () => this.closeHelp());
      $('helpModal').addEventListener('click', (e) => { if (e.target.id === 'helpModal') this.closeHelp(); });
    }

    openHelp() { $('helpModal').classList.remove('hidden'); VP.audio.play('click'); }
    closeHelp() { $('helpModal').classList.add('hidden'); }

    buildColorRow() {
      const row = $('colorRow');
      row.innerHTML = '';
      for (const c of this.colors) {
        const b = el('button', 'color-dot');
        b.style.background = c.hex;
        b.dataset.color = c.id;
        b.title = c.name;
        b.addEventListener('click', () => {
          VP.audio.play('click');
          this.selectColor(c.id);
          this.cb.onColorChange && this.cb.onColorChange(c.id);
        });
        row.appendChild(b);
      }
    }

    selectColor(id) {
      this.colorId = id;
      for (const b of $('colorRow').children) b.classList.toggle('active', b.dataset.color === id);
      this.updateAvatar();
    }

    setProfile(name, colorId) {
      if (name != null) { this.name = name; $('nameInput').value = name; }
      if (colorId) this.selectColor(colorId);
      else if (!this.colorId) this.selectColor(this.colors[0].id);
      this.updateAvatar();
    }

    /* ================= ПРОФИЛЬ И РАНГ ================= */
    /**
     * Рисует блок прогресса. Принимает уже посчитанные числа, поэтому
     * UI не знает, откуда они: localStorage, сервер или тест.
     */
    setRank(info) {
      if (!info) return;
      const prog = info.progress || { level: 1, into: 0, need: 120, pct: 0 };
      $('rankLevel').textContent = 'УР. ' + prog.level;
      $('rankName').textContent = info.rankName || '';
      $('rankXp').textContent = prog.need > 0
        ? U.formatNumber(prog.into) + ' / ' + U.formatNumber(prog.need)
        : 'МАКС';
      $('rankFill').style.width = Math.round(prog.pct * 100) + '%';
      const foot = [];
      foot.push((info.games || 0) + ' матчей');
      foot.push((info.wins || 0) + ' побед');
      if (info.lastGain) foot.push('+' + info.lastGain + ' за последний');
      $('rankFoot').textContent = foot.join(' · ');
      this.renderSkins(info.skins || [], info.level || prog.level, info.skin);
    }

    renderSkins(skins, level, activeId) {
      const row = $('skinRow');
      if (!row) return;
      row.innerHTML = '';
      for (const sk of skins) {
        const locked = sk.level > level;
        const b = el('button', 'skin-dot' + (locked ? ' locked' : '') + (sk.id === activeId ? ' active' : ''));
        b.dataset.skin = sk.id;
        b.title = locked ? sk.name + ' · откроется на ' + sk.level + ' уровне' : sk.name;
        if (locked) b.dataset.level = String(sk.level);
        b.textContent = sk.icon || '▪';
        row.appendChild(b);
      }
    }

    setSkin(id) {
      this.skinId = id;
      const row = $('skinRow');
      if (!row) return;
      for (const b of row.children) b.classList.toggle('active', b.dataset.skin === id);
      this.updateAvatar();
    }

    hatIndex() {
      const f = VP.rank && VP.rank.findSkin;
      const sk = f ? f(this.skinId) : null;
      return sk ? sk.hat : 0;
    }

    updateAvatar() {
      const c = this.colors.find((x) => x.id === this.colorId) || this.colors[0];
      const host = $('avatarPreview');
      host.innerHTML = '';
      host.appendChild(crewCanvas(106, 126, c, { hat: this.hatIndex() }));
    }

    drawMenuStars() {
      const host = $('menuStars');
      if (!host) return;
      host.innerHTML = '';
      const c = document.createElement('canvas');
      c.style.width = '100%'; c.style.height = '100%';
      host.appendChild(c);
      const draw = () => {
        const w = host.clientWidth || root.innerWidth;
        const h = host.clientHeight || root.innerHeight;
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        const rng = U.makeRng(2024);
        ctx.clearRect(0, 0, w, h);
        for (let i = 0; i < 220; i++) {
          const x = rng() * w, y = rng() * h;
          const r = rng() * 1.4 + 0.25;
          ctx.globalAlpha = 0.2 + rng() * 0.7;
          ctx.fillStyle = rng() < 0.14 ? '#9fd8ff' : '#ffffff';
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = 'rgba(95,214,198,0.10)';
        ctx.lineWidth = 1;
        for (let i = 0; i < 6; i++) {
          const y = h * (0.15 + i * 0.14);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.bezierCurveTo(w * 0.3, y + 30, w * 0.7, y - 30, w, y);
          ctx.stroke();
        }
      };
      draw();
      root.addEventListener('resize', draw, { once: true });
    }

    setConnStatus(text, kind) {
      const s = $('connStatus');
      s.textContent = text;
      s.className = 'conn-status' + (kind ? ' ' + kind : '');
    }

    /* ================= ЛОББИ ================= */
    bindLobby() {
      const click = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', (e) => { VP.audio.play('click'); fn(e); }); };
      click('btnStart', () => this.cb.onStart && this.cb.onStart());
      click('btnLeaveLobby', () => this.cb.onLeaveLobby && this.cb.onLeaveLobby());
      click('btnCopyCode', () => {
        const code = $('lobbyCode').textContent.trim();
        try {
          navigator.clipboard.writeText(code);
          this.toast('Код ' + code + ' скопирован', 'good');
        } catch (e) { this.toast('Код: ' + code); }
      });
      $('lobbyChatSend').addEventListener('click', () => this.sendLobbyChat());
      $('lobbyChatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') this.sendLobbyChat(); });
      for (const st of document.querySelectorAll('.stepper')) {
        for (const b of st.querySelectorAll('button')) {
          b.addEventListener('click', () => {
            const key = st.dataset.setting;
            const delta = Number(b.dataset.delta);
            this.cb.onSettings && this.cb.onSettings(key, delta);
          });
        }
      }
    }

    sendLobbyChat() {
      const inp = $('lobbyChatInput');
      const text = inp.value.trim();
      if (!text) return;
      this.cb.onChat && this.cb.onChat(text);
      inp.value = '';
    }

    updateLobby(msg) {
      this.lobby = msg;
      this.localId = this.myId();
      this.isHost = msg.hostId === this.localId;
      $('lobbyCode').textContent = msg.code;
      $('lobbyName').textContent = msg.name || '';
      $('lobbyCount').textContent = msg.players.length + '/10';
      $('setImpostors').textContent = msg.settings.impostors;
      $('setBots').textContent = msg.settings.bots;
      const grid = $('lobbyPlayers');
      grid.innerHTML = '';
      for (const p of msg.players) {
        const c = this.colors.find((x) => x.id === p.colorId) || this.colors[0];
        const row = el('div', 'lobby-player' + (p.self ? ' is-you' : ''));
        const sw = el('div', 'swatch');
        sw.style.background = `linear-gradient(160deg, ${c.light}, ${c.hex} 55%, ${c.dark})`;
        row.appendChild(sw);
        row.appendChild(el('div', 'lp-name', escapeHtml(p.name) + (p.self ? ' (вы)' : '')));
        if (p.id === msg.hostId) row.appendChild(el('div', 'lp-badge host', 'ХОСТ'));
        grid.appendChild(row);
      }
      for (let i = msg.players.length; i < Math.min(10, msg.players.length + Math.max(0, msg.settings.bots)); i++) {
        const row = el('div', 'lobby-player');
        row.style.opacity = '0.35';
        const sw = el('div', 'swatch', '');
        sw.style.background = '#1c2836';
        row.appendChild(sw);
        row.appendChild(el('div', 'lp-name', 'бот'));
        row.appendChild(el('div', 'lp-badge bot', 'ИИ'));
        grid.appendChild(row);
      }
      const start = $('btnStart');
      start.disabled = !this.isHost;
      start.textContent = this.isHost ? 'СТАРТ' : 'ЖДЁМ ХОСТА';
      $('lobbySettings').style.opacity = this.isHost ? '1' : '0.45';
      for (const b of document.querySelectorAll('.stepper button')) b.disabled = !this.isHost;
      this.renderLobbyChat(msg.chat || []);
      const tip = this.isHost
        ? 'Настройте состав и запускайте. Ботами можно заполнить экипаж.'
        : 'Хост запустит игру. Отправьте код друзьям!';
      $('lobbyTip').textContent = tip;
    }

    myId() { return (this.cb.getMyId && this.cb.getMyId()) || this.localId; }

    renderLobbyChat(chat) {
      const w = $('lobbyChat');
      const atBottom = w.scrollTop + w.clientHeight >= w.scrollHeight - 20;
      w.innerHTML = '';
      for (const m of chat) {
        const cls = m.fromId === 'sys' ? 'msg sys' : 'msg';
        const node = el('div', cls, m.fromId === 'sys' ? m.text : `<b>${escapeHtml(m.name || '—')}</b> ${escapeHtml(m.text)}`);
        w.appendChild(node);
      }
      if (atBottom) w.scrollTop = w.scrollHeight;
    }

    /* ================= HUD ================= */
    bindHud() {
      const act = (id, name) => {
        const b = $(id);
        if (b) b.addEventListener('click', () => { this.cb.onHudAction && this.cb.onHudAction(name); });
      };
      act('btnKill', 'kill');
      act('btnReport', 'report');
      act('btnVent', 'vent');
      act('btnTask', 'task');
      act('btnUse', 'use');
      act('btnSabotage', 'sabotage');
      $('btnSound').addEventListener('click', () => {
        const on = !VP.audio.enabled;
        VP.audio.setEnabled(on);
        $('btnSound').textContent = on ? '🔊' : '🔇';
        $('btnSound').classList.toggle('off', !on);
      });
      $('btnHelp').addEventListener('click', () => this.openHelp());
    }

    setRoleTag(isImpostor) {
      const tag = $('roleTag');
      tag.classList.remove('hidden');
      if (isImpostor) this.role = 'impostor';
      tag.classList.toggle('impostor', isImpostor);
      tag.classList.toggle('engineer', !isImpostor && this.role === 'engineer');
      tag.classList.toggle('watch', !isImpostor && this.role === 'watch');
      tag.textContent = isImpostor
        ? 'САБОТАЖНИК'
        : (this.role === 'engineer' ? 'ИНЖЕНЕР' : (this.role === 'watch' ? 'СТОРОЖ' : 'ЭКИПАЖ'));
    }

    updateHud(snap, localPlayer, canDo) {
      if (!snap) return;
      const total = snap.tasksTotal || 1;
      const done = snap.tasksDone || 0;
      const pct = Math.round((done / total) * 100);
      $('taskFill').style.width = pct + '%';
      // Счётчик показывает личные задания, полоса — прогресс всей команды.
      const my = this.myTasksProgress ? this.myTasksProgress() : null;
      const commsDown = !!(snap.sabotage && snap.sabotage.commsDown);
      const top = document.querySelector('.hud-top');
      if (top) top.classList.toggle('comms-down', commsDown);
      $('taskCount').textContent = commsDown
        ? 'СВЯЗЬ ПОТЕРЯНА'
        : (my ? (my.done + ' / ' + my.total + ' ваших') : (done + ' / ' + total));
      $('taskCount').title = 'Команда: ' + done + ' / ' + total;
      $('roundTimer').textContent = U.formatTime(snap.roundTimer || 0);
      $('roundTimer').style.color = (snap.roundTimer || 0) < 60 ? '#ff8595' : '';
      if (localPlayer) {
        const room = VP.ship.roomAt(localPlayer.x, localPlayer.y);
        $('roomCard').textContent = room ? room.name.toUpperCase() : 'КОРИДОР';
      }
      // Саботаж
      const sab = snap.sabotage;
      const banner = $('sabotageBanner');
      if (sab && sab.active) {
        const def = VP.data.SABOTAGES.find((s) => s.id === sab.active);
        banner.classList.remove('hidden');
        banner.classList.remove('o2', 'lights', 'doors', 'comms');
        if (sab.active === 'o2') banner.classList.add('o2');
        else if (sab.active === 'lights') banner.classList.add('lights');
        else if (sab.active === 'doors') banner.classList.add('doors');
        else if (sab.active === 'comms') banner.classList.add('comms');
        $('sabText').textContent = def ? def.name : sab.active.toUpperCase();
        $('sabTimer').textContent = sab.active === 'lights' ? 'СВЕТ' : U.formatTime(Math.max(0, sab.timer));
        if (sab.active === 'lights' && sab.fixed && sab.fixed.lights) $('sabTimer').textContent = 'ЧИНИТСЯ';
        if (sab.active === 'comms') $('sabTimer').textContent = 'НЕТ СВЯЗИ';
        // Двери не чинят: плашка прямо говорит, что их надо переждать.
        if (sab.active === 'doors') $('sabTimer').textContent = U.formatTime(Math.max(0, sab.timer)) + ' · ЖДАТЬ';
        if (sab.active === 'comms') {
          $('sabTimer').textContent = 'НЕТ СВЯЗИ · ' + U.formatTime(Math.max(0, sab.timer));
        }
      } else banner.classList.add('hidden');
      // Кнопки
      this.updateActionButtons(snap, localPlayer, canDo);
      // Призрак: подсказка, что управление осталось и что можно делать.
      const ghosting = !!(localPlayer && !localPlayer.alive);
      const gh = $('ghostHint');
      if (gh) {
        gh.classList.toggle('hidden', !ghosting);
        if (ghosting) gh.textContent = 'ПРИЗРАК · вы наблюдаете · WASD / джойстик';
      }
      const tag = $('roleTag');
      if (tag) tag.classList.toggle('ghost', ghosting);
    }

    /**
     * Курс к ближайшей задаче: стрелка поворачивается на направление
     * маршрута, подпись показывает расстояние по коридорам.
     * Скрываем подсказку, когда задания выполнят все, идёт собрание
     * или связь потеряна — там она врёт.
     */
    updateGuide(guide, view) {
      const card = $('guideCard');
      if (!card) return;
      const me = view && view.me;
      const route = guide && guide.route;
      // Связь может прийти двумя путями: снапшот сервера кладёт её в
      // sabotage.commsDown, локальный вид — в view.commsDown. Проверяем оба.
      const commsDown = !!(view && (view.commsDown
        || (view.sabotage && view.sabotage.commsDown)));
      const show = !!(route && route.length && me && me.alive
        && view.state === 'play' && !commsDown);
      card.classList.toggle('hidden', !show);
      if (!show) return;
      const next = route[0];
      const dx = next.x - me.x;
      const dy = next.y - me.y;
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      $('guideArrow').style.transform = 'rotate(' + angle.toFixed(1) + 'deg)';
      // Расстояние по маршруту в «метрах»: 10 px корабля ≈ 1 м.
      const meters = Math.max(0, Math.round((guide.length || 0) / 10));
      $('guideText').textContent = meters + ' м';
      const task = guide.task;
      card.title = task && task.name ? task.name : 'Курс к ближайшей задаче';
    }

    updateActionButtons(snap, lp, canDo) {
      const imp = (this.cb.amIImpostor && this.cb.amIImpostor()) || false;
      const show = (id, on) => $(id).classList.toggle('hidden-btn', !on);
      const dead = lp && !lp.alive;
      const inMeeting = snap.state === 'meeting' || snap.state === 'eject' || snap.state === 'end';
      show('btnKill', imp && !dead);
      show('btnVent', imp && !dead);
      show('btnSabotage', imp && !dead);
      show('btnTask', !imp && !dead);
      show('btnReport', !imp && !dead);
      show('btnUse', !imp && !dead && !!(canDo && canDo.use));

      if (imp && !dead) {
        $('btnKill').classList.toggle('cool', !(canDo && canDo.kill));
        $('btnSabotage').classList.toggle('cool', !(canDo && canDo.sabotage));
        $('btnVent').classList.toggle('cool', !(canDo && canDo.vent));
      }
      $('btnReport').classList.toggle('cool', !(canDo && canDo.report));
      $('btnTask').classList.toggle('ready', !!(canDo && canDo.task));
      $('btnUse').classList.toggle('ready', !!(canDo && canDo.use));
      if (canDo && canDo.useLabel) $('btnUse').querySelector('.ab-label').textContent = canDo.useLabel;
      if (imp && canDo && canDo.killTimer > 0) {
        $('btnKill').querySelector('.ab-label').textContent = canDo.killTimer.toFixed(0) + 'с';
      } else if (imp) {
        $('btnKill').querySelector('.ab-label').textContent = 'Убить';
      }
      const allHidden = inMeeting;
      if (allHidden) $('actionBar').style.display = 'none';
      else $('actionBar').style.display = 'flex';
    }

    /**
     * Плашка камеры сторожа. Обновляется из вида каждый кадр, поэтому
     * не хранит состояние: включена ли камера, сколько заряда, кого видно.
     */
    updateWatch(view) {
      const panel = $('watchPanel');
      if (!panel) return;
      const on = !!(view && view.watching);
      panel.classList.toggle('hidden', !on);
      if (!on) return;
      const room = VP.ship.roomById(view.watchRoom);
      $('watchRoom').textContent = room ? room.name.toUpperCase() : '—';
      const max = view.watchMax || 1;
      const left = Math.max(0, view.watchCharge || 0);
      $('watchCharge').textContent = left.toFixed(1) + ' с';
      $('watchFill').style.width = Math.round(Math.min(1, left / max) * 100) + '%';
      const box = $('watchTargets');
      const targets = (view.watchTargets || [])
        .map((t) => (view.players || []).find((p) => p.id === t.id))
        .filter(Boolean);
      box.innerHTML = '';
      if (!targets.length) {
        box.appendChild(el('span', 'watch-chip empty', 'никого не видно'));
        return;
      }
      for (const t of targets) {
        const chip = el('span', 'watch-chip', escapeHtml(t.name));
        const c = this.colors.find((x) => x.id === t.colorId);
        if (c) chip.style.borderLeft = '3px solid ' + c.hex;
        box.appendChild(chip);
      }
    }

    toast(text, kind, ms) {
      const wrap = $('toastWrap');
      if (!wrap) return;
      const t = el('div', 'toast' + (kind ? ' ' + kind : ''), escapeHtml(text));
      wrap.appendChild(t);
      setTimeout(() => {
        t.style.transition = 'opacity .3s, transform .3s';
        t.style.opacity = '0';
        t.style.transform = 'translateY(-6px)';
        setTimeout(() => t.remove(), 320);
      }, ms || 2600);
      while (wrap.children.length > 4) wrap.firstChild.remove();
    }

    logChat(name, text, sys) {
      const log = $('chatLog');
      if (!log) return;
      const node = el('div', 'msg' + (sys ? ' sys' : ''), sys ? escapeHtml(text) : `<b>${escapeHtml(name)}</b> ${escapeHtml(text)}`);
      log.appendChild(node);
      while (log.children.length > 5) log.firstChild.remove();
      setTimeout(() => { node.style.transition = 'opacity .5s'; node.style.opacity = '0'; setTimeout(() => node.remove(), 520); }, 9000);
    }

    /* ================= РОЛЬ ================= */
    showRole(role, partners, onDone) {
      const card = $('roleCard');
      const imp = role === 'impostor';
      const eng = role === 'engineer';
      card.classList.toggle('impostor', imp);
      card.classList.toggle('engineer', eng);
      const info = VP.data.ROLE_INFO[imp ? 'impostor' : eng ? 'engineer' : 'crew'];
      $('roleName').textContent = info.title;
      $('roleDesc').textContent = info.desc;
      const art = $('roleArt');
      art.innerHTML = '';
      const myColor = this.colors.find((c) => c.id === this.colorId) || this.colors[0];
      art.appendChild(crewCanvas(120, 130, myColor, { hat: imp ? 2 : 1, glowing: imp }));
      const part = $('rolePartners');
      part.textContent = imp && partners && partners.length > 1
        ? 'Ваш напарник: ' + partners.filter((p) => p).join(', ')
        : imp ? 'Вы работаете в одиночку.' : '';
      $('roleScreen').classList.remove('hidden');
      VP.audio.play(imp ? 'sabotage' : 'click');
      let n = 3;
      $('roleCount').textContent = n;
      clearInterval(this._roleTimer);
      this._roleTimer = setInterval(() => {
        n--;
        $('roleCount').textContent = n > 0 ? n : '▶';
        if (n <= 0) {
          clearInterval(this._roleTimer);
          setTimeout(() => {
            $('roleScreen').classList.add('hidden');
            if (onDone) onDone();
          }, 260);
        }
      }, 1000);
    }

    hideRole() { clearInterval(this._roleTimer); $('roleScreen').classList.add('hidden'); }

    setCommsDown(down) {
      const w = $('minimapWrap');
      if (w) w.classList.toggle('comms-down', !!down);
    }

    // Клик по карточке роли — пропустить отсчёт
    skipRoleCountdown() {
      if (!$('roleScreen').classList.contains('hidden')) { clearInterval(this._roleTimer); $('roleCount').textContent = '▶'; }
    }

    /* ================= МИНИ-ИГРЫ ================= */
    bindTask() {
      const canvas = $('taskCanvas');
      $('taskClose').addEventListener('click', () => this.closeTask());
      const norm = (e) => {
        const r = canvas.getBoundingClientRect();
        const cx = (e.touches ? e.touches[0] : e).clientX;
        const cy = (e.touches ? e.touches[0] : e).clientY;
        return { x: U.clamp((cx - r.left) / r.width, 0, 1), y: U.clamp((cy - r.top) / r.height, 0, 1) };
      };
      const down = (e) => {
        if (!this.task) return;
        e.preventDefault();
        const p = norm(e);
        this.taskDown(p.x, p.y);
        canvas.setPointerCapture && e.pointerId != null && canvas.setPointerCapture(e.pointerId);
        this.dragging = true;
      };
      const move = (e) => {
        if (!this.task) return;
        const p = norm(e);
        this.taskMove(p.x, p.y, this.dragging);
      };
      const up = (e) => {
        this.dragging = false;
        if (this.task && this.task.end) this.task.end();
      };
      canvas.addEventListener('pointerdown', down);
      canvas.addEventListener('pointermove', move);
      root.addEventListener('pointerup', up);
      canvas.addEventListener('pointerleave', (e) => { if (this.task && this.task.type === 'swipe' && this.task.end) this.task.end(); });
      this._taskLoop = null;
    }

    taskDown(x, y) {
      const t = this.task;
      if (!t || t.solved) return;
      switch (t.type) {
        case 'wires': t.startDrag(x, y); break;
        case 'swipe': t.start(x, y); break;
        case 'hold': t.press(); break;
        case 'asteroids': t.shoot(x, y); break;
        case 'simon': {
          // Кнопки 2x2
          const i = (y < 0.5 ? 0 : 2) + (x < 0.5 ? 0 : 1);
          t.press(i);
          break;
        }
        case 'lights': {
          // 4 реле в ряд
          const idx = Math.floor(x * 4);
          if (idx >= 0 && idx < 4) t.toggle(idx);
          break;
        }
        case 'cleaning': t.click(x, y); break;
        case 'o2code': this.o2Press(x, y); break;
        default: break;
      }
    }

    taskMove(x, y, dragging) {
      const t = this.task;
      if (!t) return;
      if (t.type === 'wires' && t.drag) t.moveDrag(x, y);
      if (t.type === 'swipe' && dragging) t.move(x, y);
      if (t.type === 'asteroids') t.aim(x, y);
    }

    openTask(cfg) {
      // cfg: {title, hint, kicker, mg, onSolved, onClose, noProgress}
      this.task = cfg.mg;
      this.taskCfg = cfg;
      $('taskTitle').textContent = cfg.title || cfg.mg.title || 'Задание';
      $('taskHint').textContent = cfg.hint || cfg.mg.hint || '';
      $('taskKicker').textContent = cfg.kicker || 'ЗАДАНИЕ';
      $('taskStatus').textContent = 'Выполняется…';
      $('taskStatus').classList.remove('done');
      $('taskModal').classList.remove('hidden');
      VP.audio.play('click');
      this.startTaskLoop();
    }

    startTaskLoop() {
      cancelAnimationFrame(this._taskRAF);
      let last = performance.now();
      const canvas = $('taskCanvas');
      const loop = (now) => {
        if (!this.task) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        if (this.task.update) this.task.update(dt);
        const r = canvas.getBoundingClientRect();
        const dpr = Math.min(root.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
          canvas.width = Math.round(r.width * dpr);
          canvas.height = Math.round(r.height * dpr);
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.drawTask(ctx, r.width, r.height);
        if (this.task.solved && !this.taskCfg._reported) {
          this.taskCfg._reported = true;
          $('taskStatus').textContent = 'ГОТОВО ✓';
          $('taskStatus').classList.add('done');
          VP.audio.play('task');
          const cfg = this.taskCfg;
          setTimeout(() => {
            if (cfg.onSolved) cfg.onSolved();
            this.closeTask();
          }, 620);
        }
        this._taskRAF = requestAnimationFrame(loop);
      };
      this._taskRAF = requestAnimationFrame(loop);
    }

    closeTask(silent) {
      cancelAnimationFrame(this._taskRAF);
      if (this.task && this.task.release) this.task.release();
      if (this.task && this.taskCfg && this.taskCfg.onClose && !silent) this.taskCfg.onClose(this.task.solved);
      this.task = null;
      this.taskCfg = null;
      $('taskModal').classList.add('hidden');
    }

    drawTask(ctx, w, h) {
      const t = this.task;
      ctx.clearRect(0, 0, w, h);
      // фон
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#081420');
      g.addColorStop(1, '#050b11');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(95,214,198,0.10)';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 26) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
      for (let y = 0; y < h; y += 26) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

      const P = (x, y) => [x * w, y * h];
      switch (t.type) {
        case 'wires': this.drawWires(ctx, w, h, P, t); break;
        case 'swipe': this.drawSwipe(ctx, w, h, P, t); break;
        case 'hold': this.drawHold(ctx, w, h, t); break;
        case 'asteroids': this.drawAsteroids(ctx, w, h, P, t); break;
        case 'simon': this.drawSimon(ctx, w, h, t); break;
        case 'lights': this.drawLights(ctx, w, h, t); break;
        case 'cleaning': this.drawCleaning(ctx, w, h, P, t); break;
        case 'o2code': this.drawO2(ctx, w, h, t); break;
        default: break;
      }
      if (t.errorFlash > 0 || t.failed > 0) {
        ctx.fillStyle = 'rgba(255,60,80,' + (0.12 * Math.min(1, (t.errorFlash || t.failed) * 2)) + ')';
        ctx.fillRect(0, 0, w, h);
      }
    }

    drawWires(ctx, w, h, P, t) {
      // Левая панель и правая панель
      const padX = w * 0.08;
      ctx.fillStyle = '#0b1a24';
      ctx.strokeStyle = 'rgba(120,190,220,0.25)';
      ctx.lineWidth = 2;
      R.roundRect(ctx, padX - 12, h * 0.06, w * 0.18, h * 0.88, 10);
      ctx.fill(); ctx.stroke();
      R.roundRect(ctx, w * 0.74, h * 0.06, w * 0.18, h * 0.88, 10);
      ctx.fill(); ctx.stroke();
      // связки
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      for (let i = 0; i < t.left.length; i++) {
        const c = t.left[i].color;
        const [lx, ly] = P(t.leftPort(i).x, t.leftPort(i).y);
        const [rx, ry] = P(t.rightPort(i).x, t.rightPort(i).y);
        const done = !!t.connected[c];
        ctx.strokeStyle = done ? c : 'rgba(255,255,255,0.12)';
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        if (done) {
          ctx.bezierCurveTo(lx + w * 0.15, ly, rx - w * 0.15, ry, rx, ry);
        }
        ctx.stroke();
      }
      // контакты
      for (let i = 0; i < t.left.length; i++) {
        const [lx, ly] = P(t.leftPort(i).x, t.leftPort(i).y);
        ctx.fillStyle = t.left[i].color;
        ctx.beginPath(); ctx.arc(lx, ly, 9, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 2; ctx.stroke();
        if (!t.connected[t.left[i].color]) {
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.beginPath(); ctx.arc(lx, ly, 3.2, 0, Math.PI * 2); ctx.fill();
        }
      }
      for (let i = 0; i < t.right.length; i++) {
        const [rx, ry] = P(t.rightPort(i).x, t.rightPort(i).y);
        ctx.fillStyle = '#101e28';
        ctx.beginPath(); ctx.arc(rx, ry, 11, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = t.right[i].color; ctx.lineWidth = 3; ctx.stroke();
      }
      // перетаскиваемый провод
      if (t.drag) {
        const [lx, ly] = P(t.leftPort(t.left.findIndex((l) => l.color === t.drag.color)).x, t.leftPort(t.left.findIndex((l) => l.color === t.drag.color)).y);
        const [dx, dy] = P(t.drag.x, t.drag.y);
        ctx.strokeStyle = t.drag.color;
        ctx.lineWidth = 7;
        ctx.beginPath(); ctx.moveTo(lx, ly);
        ctx.quadraticCurveTo((lx + dx) / 2, Math.min(ly, dy) - 18, dx, dy);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.beginPath(); ctx.arc(dx, dy, 7, 0, Math.PI * 2); ctx.fill();
      }
      // искры
      for (const s of t.sparks) {
        const a = U.clamp(s.life / s.max, 0, 1);
        const [sx, sy] = P(s.x, s.y);
        ctx.globalAlpha = a;
        ctx.fillStyle = s.color;
        ctx.beginPath(); ctx.arc(sx, sy, 14 * (1 - a) + 4, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    drawSwipe(ctx, w, h, P, t) {
      // шкала прогресса
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = 14; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < t.nodes.length; i++) {
        const [x, y] = P(t.nodes[i].x, t.nodes[i].y);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      const seg = (() => {
        // отрисовка прогресса по ломаной
        let total = 0;
        const lens = [];
        for (let i = 0; i < t.nodes.length - 1; i++) {
          const l = Math.hypot(t.nodes[i + 1].x - t.nodes[i].x, t.nodes[i + 1].y - t.nodes[i].y);
          lens.push(l); total += l;
        }
        let remain = t.progress * total;
        const pts = [];
        for (let i = 0; i < lens.length; i++) {
          const l = lens[i];
          const u = Math.min(1, remain / (l || 1));
          pts.push([t.nodes[i].x + (t.nodes[i + 1].x - t.nodes[i].x) * u, t.nodes[i].y + (t.nodes[i + 1].y - t.nodes[i].y) * u]);
          remain -= l;
          if (remain <= 0) break;
        }
        return pts;
      })();
      ctx.strokeStyle = '#5fd6c6';
      ctx.lineWidth = 8;
      ctx.shadowColor = 'rgba(95,214,198,0.7)'; ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(...P(t.nodes[0].x, t.nodes[0].y));
      for (const p of seg) ctx.lineTo(...P(p[0], p[1]));
      ctx.stroke();
      ctx.shadowBlur = 0;
      // узел старта
      const [sx, sy] = P(t.nodes[0].x, t.nodes[0].y);
      ctx.fillStyle = t.progress > 0 ? '#5fd6c6' : '#ffd166';
      ctx.beginPath(); ctx.arc(sx, sy, 12 + Math.sin(t.t * 4) * 2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#052220';
      ctx.font = '700 11px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('СТАРТ', sx, sy);
      // финиш
      const [ex, ey] = P(t.nodes[t.nodes.length - 1].x, t.nodes[t.nodes.length - 1].y);
      ctx.strokeStyle = '#63b3ff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(ex, ey, 15, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#63b3ff';
      ctx.beginPath(); ctx.arc(ex, ey, 5, 0, Math.PI * 2); ctx.fill();
    }

    drawHold(ctx, w, h, t) {
      const cx = w / 2, cy = h / 2 + 12;
      const rad = Math.min(w, h) * 0.24;
      ctx.lineWidth = 16;
      ctx.lineCap = 'round';
      // кольцо
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
      // прогресс
      const grad = ctx.createLinearGradient(cx - rad, cy, cx + rad, cy);
      grad.addColorStop(0, '#37e0c8'); grad.addColorStop(1, '#63b3ff');
      ctx.strokeStyle = grad;
      ctx.shadowColor = 'rgba(55,224,200,0.6)'; ctx.shadowBlur = 20;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * t.progress);
      ctx.stroke();
      ctx.shadowBlur = 0;
      // текст
      ctx.fillStyle = '#e6f1f8';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '800 34px ui-monospace, monospace';
      ctx.fillText(Math.round(t.progress * 100) + '%', cx, cy - 4);
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(230,241,248,0.5)';
      ctx.fillText(t.holding ? 'УДЕРЖИВАЙТЕ' : 'НАЖМИТЕ', cx, cy + 26);
      // волны
      if (t.holding) {
        for (let i = 0; i < 3; i++) {
          const p = ((t.t * 0.6 + i / 3) % 1);
          ctx.strokeStyle = `rgba(95,214,198,${(1 - p) * 0.3})`;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(cx, cy, rad * (1 + p * 0.5), 0, Math.PI * 2); ctx.stroke();
        }
      }
    }

    drawAsteroids(ctx, w, h, P, t) {
      // прицел
      const [ax, ay] = P(t.aimX, t.aimY);
      ctx.strokeStyle = 'rgba(95,214,198,0.55)';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(ax, ay, 18, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ax - 26, ay); ctx.lineTo(ax - 10, ay);
      ctx.moveTo(ax + 10, ay); ctx.lineTo(ax + 26, ay);
      ctx.moveTo(ax, ay - 26); ctx.lineTo(ax, ay - 10);
      ctx.moveTo(ax, ay + 10); ctx.lineTo(ax, ay + 26);
      ctx.stroke();
      // астероиды
      for (const a of t.targets) {
        if (a.dead || t.t < a.born) continue;
        const [x, y] = P(a.x, a.y);
        const r = a.r * Math.min(w, h);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a.wob + t.t * 0.4);
        ctx.fillStyle = '#5b6470';
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const ang = (i / 8) * Math.PI * 2;
          const rr = r * (0.82 + ((i * 37) % 11) / 40);
          if (i === 0) ctx.moveTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
          else ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
        }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#3c444e';
        ctx.beginPath(); ctx.arc(-r * 0.2, -r * 0.15, r * 0.18, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(r * 0.25, r * 0.2, r * 0.12, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      // выстрелы
      for (const s of t.shots) {
        const a = s.life / s.max;
        const [x, y] = P(s.x, s.y);
        ctx.globalAlpha = a;
        if (s.miss) {
          ctx.strokeStyle = '#ff8595'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x - 8, y - 8); ctx.lineTo(x + 8, y + 8);
          ctx.moveTo(x + 8, y - 8); ctx.lineTo(x - 8, y + 8); ctx.stroke();
        } else {
          const g = ctx.createRadialGradient(x, y, 0, x, y, 30);
          g.addColorStop(0, 'rgba(255,220,120,0.95)');
          g.addColorStop(1, 'rgba(255,120,60,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(x, y, 30 * (1 - a) + 8, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = 'rgba(230,241,248,0.6)';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('ЦЕЛЕЙ: ' + t.remaining(), 12, 10);
    }

    drawSimon(ctx, w, h, t) {
      const pad = Math.min(w, h) * 0.08;
      const size = Math.min(w - pad * 2, h - pad * 2);
      const ox = (w - size) / 2, oy = (h - size) / 2;
      const gap = size * 0.05;
      const bw = (size - gap) / 2;
      for (let i = 0; i < 4; i++) {
        const col = i % 2, row = Math.floor(i / 2);
        const x = ox + col * (bw + gap), y = oy + row * (bw + gap);
        const lit = t.flashIndex === i;
        ctx.fillStyle = t.buttons[i].color;
        ctx.globalAlpha = lit ? 1 : 0.34;
        R.roundRect(ctx, x, y, bw, bw, 14);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (lit) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const g = ctx.createRadialGradient(x + bw / 2, y + bw / 2, 0, x + bw / 2, y + bw / 2, bw);
          g.addColorStop(0, t.buttons[i].color); g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.globalAlpha = 0.5;
          R.roundRect(ctx, x, y, bw, bw, 14); ctx.fill();
          ctx.restore();
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1.5;
        R.roundRect(ctx, x, y, bw, bw, 14); ctx.stroke();
        ctx.fillStyle = 'rgba(8,16,22,0.75)';
        ctx.font = '700 ' + Math.round(bw * 0.2) + 'px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(t.buttons[i].label, x + bw / 2, y + bw / 2);
      }
      ctx.fillStyle = 'rgba(230,241,248,0.65)';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(t.state === 'watch' ? 'СМОТРИТЕ' : 'ПОВТОРИТЕ', w / 2, 8);
      // индикаторы ввода
      const dots = t.seq.length;
      const dw = 10, gapd = 6;
      const totalW = dots * (dw + gapd) - gapd;
      for (let i = 0; i < dots; i++) {
        const x = w / 2 - totalW / 2 + i * (dw + gapd);
        ctx.fillStyle = i < t.input.length ? '#5fd6c6' : 'rgba(255,255,255,0.14)';
        ctx.beginPath(); ctx.arc(x + dw / 2, h - 16, dw / 2, 0, Math.PI * 2); ctx.fill();
      }
    }

    drawLights(ctx, w, h, t) {
      const n = 4;
      const gap = w * 0.03;
      const bw = (w * 0.82 - gap * (n - 1)) / n;
      const ox = w * 0.09, by = h * 0.42, bh = h * 0.26;
      for (let i = 0; i < n; i++) {
        const x = ox + i * (bw + gap);
        const on = t.relays[i].on;
        ctx.fillStyle = '#0b1a24';
        R.roundRect(ctx, x, by, bw, bh, 10); ctx.fill();
        ctx.strokeStyle = on ? '#7ee081' : 'rgba(120,190,220,0.3)';
        ctx.lineWidth = 2;
        R.roundRect(ctx, x, by, bw, bh, 10); ctx.stroke();
        // рубильник
        ctx.fillStyle = on ? '#7ee081' : '#2b3a46';
        R.roundRect(ctx, x + bw * 0.3, by + (on ? bh * 0.2 : bh * 0.45), bw * 0.4, bh * 0.35, 6);
        ctx.fill();
        if (on) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const g = ctx.createRadialGradient(x + bw / 2, by + bh * 0.4, 0, x + bw / 2, by + bh * 0.4, bw);
          g.addColorStop(0, 'rgba(126,224,129,0.4)'); g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          R.roundRect(ctx, x, by, bw, bh, 10); ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = 'rgba(230,241,248,0.55)';
        ctx.font = '600 11px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText('РЕЛЕ ' + (i + 1), x + bw / 2, by + bh + 10);
      }
      ctx.fillStyle = 'rgba(230,241,248,0.6)';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('НАЖИМАЙТЕ В ПОРЯДКЕ ВОЗРАСТАНИЯ', w / 2, 12);
      if (t.wrong > 0) {
        ctx.fillStyle = 'rgba(255,90,110,0.85)';
        ctx.fillText('НЕВЕРНЫЙ ПОРЯДОК — СБРОС', w / 2, 30);
      }
    }

    /* --- уборка вентиляции --- */
    drawCleaning(ctx, w, h, P, t) {
      // Решётка вентиляции: рамка и ламели.
      ctx.fillStyle = '#0a1620';
      R.roundRect(ctx, w * 0.06, h * 0.1, w * 0.88, h * 0.8, 12);
      ctx.fill();
      ctx.strokeStyle = 'rgba(120,190,220,0.35)'; ctx.lineWidth = 2;
      R.roundRect(ctx, w * 0.06, h * 0.1, w * 0.88, h * 0.8, 12);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(120,190,220,0.14)'; ctx.lineWidth = 3;
      for (let y = h * 0.18; y < h * 0.88; y += h * 0.09) {
        ctx.beginPath(); ctx.moveTo(w * 0.1, y); ctx.lineTo(w * 0.9, y); ctx.stroke();
      }
      // Пятна грязи.
      for (const s of t.spots) {
        if (s.cleaned) continue;
        const [x, y] = P(s.x, s.y);
        const r = Math.max(6, s.r * w);
        const g = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
        g.addColorStop(0, 'rgba(126,96,52,0.95)');
        g.addColorStop(1, 'rgba(74,52,24,0.15)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = 'rgba(230,241,248,0.65)';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('ОЧИЩЕНО ' + t.cleaned + ' / ' + t.spots.length, w / 2, h * 0.03);
    }

    /* --- набор кода кислорода --- */
    makeO2Game(code) {
      return {
        type: 'o2code',
        code: String(code),
        entered: '',
        solved: false, t: 0, errorFlash: 0,
        update(dt) { this.t += dt; if (this.errorFlash > 0) this.errorFlash -= dt; },
      };
    }
    o2Press(x, y) {
      const t = this.task;
      // клавиатура 3x4 снизу
      const cols = 3, rows = 4;
      const cw = 0.22, ch = 0.115;
      const ox = 0.5 - (cols * cw) / 2;
      const oy = 0.36;
      if (x < ox || y < oy) return;
      const c = Math.floor((x - ox) / cw);
      const r = Math.floor((y - oy) / ch);
      if (c < 0 || c >= cols || r < 0 || r >= rows) return;
      const idx = r * cols + c;
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '<', '0', 'OK'];
      const k = keys[idx];
      if (k === '<') { t.entered = t.entered.slice(0, -1); return; }
      if (k === 'OK') {
        if (t.entered === t.code) { t.solved = true; }
        else { t.entered = ''; t.errorFlash = 0.7; VP.audio.play('error'); }
        return;
      }
      if (t.entered.length < t.code.length) {
        t.entered += k;
        if (t.entered === t.code) t.solved = true;
      }
    }
    drawO2(ctx, w, h, t) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(106,216,255,0.75)';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.fillText('ВВЕДИТЕ КОД ГЕРМЕТИЗАЦИИ', w / 2, 10);
      // Целевой код
      ctx.fillStyle = 'rgba(6, 34, 46, 0.9)';
      R.roundRect(ctx, w * 0.2, h * 0.06, w * 0.6, h * 0.13, 8); ctx.fill();
      ctx.strokeStyle = 'rgba(106,216,255,0.4)'; ctx.lineWidth = 1.5;
      R.roundRect(ctx, w * 0.2, h * 0.06, w * 0.6, h * 0.13, 8); ctx.stroke();
      ctx.fillStyle = '#a9ecff';
      ctx.font = '800 ' + Math.round(h * 0.075) + 'px ui-monospace, monospace';
      ctx.fillText(t.code.split('').join(' '), w / 2, h * 0.085);
      // Поле ввода
      const entered = t.entered.padEnd(t.code.length, '·');
      ctx.fillStyle = t.errorFlash > 0 ? 'rgba(255,90,110,0.2)' : 'rgba(255,255,255,0.04)';
      R.roundRect(ctx, w * 0.24, h * 0.22, w * 0.52, h * 0.1, 8); ctx.fill();
      ctx.strokeStyle = t.errorFlash > 0 ? '#ff5a6e' : 'rgba(95,214,198,0.5)'; ctx.lineWidth = 2;
      R.roundRect(ctx, w * 0.24, h * 0.22, w * 0.52, h * 0.1, 8); ctx.stroke();
      ctx.fillStyle = '#e6f1f8';
      ctx.font = '800 ' + Math.round(h * 0.062) + 'px ui-monospace, monospace';
      ctx.fillText(entered.split('').join(' '), w / 2, h * 0.238);
      // клавиатура
      const cols = 3, rows = 4, cw = 0.22, ch = 0.115;
      const ox = 0.5 - (cols * cw) / 2, oy = 0.36;
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '<', '0', 'OK'];
      for (let i = 0; i < keys.length; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        const x = (ox + c * cw) * w, y = (oy + r * ch) * h;
        const bw = cw * w * 0.9, bh = ch * h * 0.84;
        ctx.fillStyle = keys[i] === 'OK' ? 'rgba(55,224,200,0.22)' : 'rgba(255,255,255,0.05)';
        R.roundRect(ctx, x, y, bw, bh, 8); ctx.fill();
        ctx.strokeStyle = keys[i] === 'OK' ? 'rgba(55,224,200,0.6)' : 'rgba(120,190,220,0.25)';
        ctx.lineWidth = 1.4;
        R.roundRect(ctx, x, y, bw, bh, 8); ctx.stroke();
        ctx.fillStyle = '#dff3ff';
        ctx.font = '700 ' + Math.round(h * 0.05) + 'px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(keys[i], x + bw / 2, y + bh / 2);
      }
    }

    /* ================= СОБРАНИЕ ================= */
    bindMeeting() {
      $('chatSend').addEventListener('click', () => this.sendMeetingChat());
      $('chatInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.sendMeetingChat();
        e.stopPropagation();
      });
      $('btnSkip').addEventListener('click', () => {
        if (!this.meetingData || this.meetingData.phase !== 'vote') return;
        const me = this.meetingSelf(this.meetingData);
        if (me && !me.alive) return;
        this.voteTarget = 'skip';
        this.cb.onVote && this.cb.onVote('skip');
        VP.audio.play('vote');
        $('voteNote').textContent = 'Ваш голос: ПРОПУСК';
      });
    }

    sendMeetingChat() {
      const me = this.meetingSelf(this.meetingData);
      if (me && !me.alive) return;
      const inp = $('chatInput');
      const text = inp.value.trim();
      if (!text) return;
      this.cb.onChat && this.cb.onChat(text);
      inp.value = '';
    }

    showMeeting(m) {
      this.meetingData = m;
      this.voteTarget = null;
      const screen = $('meetingScreen');
      screen.classList.remove('hidden');
      const players = m.all || [];
      // полоса игроков
      const strip = $('meetingStrip');
      strip.innerHTML = '';
      for (const p of players) {
        const c = this.colors.find((x) => x.id === p.colorId) || this.colors[0];
        const wrap = el('div', 'strip-player' + (p.alive ? '' : ' dead'));
        wrap.appendChild(crewCanvas(40, 46, c, { hat: 0 }));
        wrap.appendChild(el('div', 'sp-name', escapeHtml(p.name)));
        strip.appendChild(wrap);
      }
      const starter = players.find((x) => x.id === m.starterId);
      const victim = players.find((x) => x.id === m.victimId);
      $('meetingTitle').textContent = m.kind === 'report' ? 'НАЙДЕН ТРУП' : 'ЭКСТРЕННЫЙ СБОР';
      const sub = m.kind === 'report'
        ? `${starter ? starter.name : 'Кто-то'} сообщил о теле${victim ? ' · ' + victim.name : ''}`
        : `${starter ? starter.name : 'Кто-то'} нажал аварийную кнопку`;
      $('meetingSub').textContent = sub;
      this.renderMeetingChat(m.chat || []);
      this.buildVoteGrid(m);
      this.updateMeetingPhase(m);
    }

    buildVoteGrid(m) {
      const grid = $('voteGrid');
      grid.innerHTML = '';
      const me = this.meetingSelf(m);
      const canVote = !me || me.alive;
      const myId = me ? me.id : this.localId;
      for (const p of (m.all || [])) {
        const c = this.colors.find((x) => x.id === p.colorId) || this.colors[0];
        const card = el('button', 'vote-card' + (p.alive ? '' : ' dead'));
        card.dataset.pid = p.id;
        const sw = el('div', 'vc-swatch');
        sw.style.background = c.hex;
        card.appendChild(sw);
        card.appendChild(el('div', 'vc-name', escapeHtml(p.name)));
        const count = el('div', 'vc-count', '');
        card.appendChild(count);
        card.appendChild(el('div', 'vc-voters'));
        card.disabled = !canVote;
        if (p.alive && p.id !== myId && canVote) {
          card.addEventListener('click', () => {
            if (!this.meetingData || this.meetingData.phase !== 'vote') return;
            this.voteTarget = p.id;
            for (const x of grid.children) x.classList.toggle('selected', x.dataset.pid === p.id);
            this.cb.onVote && this.cb.onVote(p.id);
            VP.audio.play('vote');
            $('voteNote').textContent = 'Ваш голос: ' + p.name;
          });
        }
        grid.appendChild(card);
      }
      this.restoreMyVote(m);
      this.updateVoteCounts(m);
    }

    meetingSelf(m) {
      const id = (m && m.youId) || this.localId;
      const found = ((m && m.all) || []).find((p) => p.id === id);
      if (found) return found;
      if (m && m.youAlive != null) return { id, alive: !!m.youAlive };
      return null;
    }

    restoreMyVote(m) {
      if (!m || m.myVote == null) return;
      const vote = m.myVote;
      this.voteTarget = vote;
      for (const card of $('voteGrid').children) {
        card.classList.toggle('selected', vote !== 'skip' && card.dataset.pid === vote);
      }
      $('btnSkip').classList.toggle('selected', vote === 'skip');
      if (vote === 'skip') {
        $('voteNote').textContent = 'Ваш голос: ПРОПУСК';
        return;
      }
      const label = this.nameOf(vote) || 'игрок';
      $('voteNote').textContent = 'Ваш голос: ' + label;
    }

    updateVoteCounts(m) {
      const votes = m.votes || {};
      let tally = m.tally;
      if (!tally) {
        tally = {};
        for (const v of Object.keys(votes)) {
          const t = votes[v];
          if (t === 'skip') continue;
          tally[t] = (tally[t] || 0) + 1;
        }
      }
      // Голоса «скип» в tally не попадают, поэтому сумму по tally берём как
      // нижнюю границу: иначе после события voteCast (без сырых голосов)
      // знаменатель занижался и полоски прыгали на 100%.
      const counted = Object.values(tally).reduce((a, b) => a + b, 0);
      const totalVotes = Math.max(m.votedCount || 0, Object.keys(votes).length, counted);
      for (const card of $('voteGrid').children) {
        const pid = card.dataset.pid;
        const n = tally[pid] || 0;
        card.querySelector('.vc-count').textContent = n ? n : '';
        const bar = card.querySelector('.vc-voters');
        bar.style.width = Math.round((n / Math.max(1, totalVotes)) * 100) + '%';
      }
    }

    updateMeetingPhase(m) {
      const prevChat = (this.meetingData && this.meetingData.chat) || [];
      this.meetingData = m;
      // Чат живёт отдельно от фазы: снапшот/событие приносят новый объект
      // собрания с тем же чатом, и без перерисовки реплики, пришедшие
      // между кадрами, пропадали из окна (в онлайне — все, кроме последней).
      if (!Array.isArray(m.chat) || !m.chat.length) m.chat = prevChat;
      if (m.chat !== prevChat) this.renderMeetingChat(m.chat);
      const phase = m.phase;
      const me = this.meetingSelf(m);
      const canVote = !me || me.alive;
      $('votePhase').textContent = phase === 'discuss' ? 'ОБСУЖДЕНИЕ' : phase === 'vote' ? 'ГОЛОСОВАНИЕ' : 'ИТОГИ';
      $('voteTimer').textContent = U.formatTime(m.timeLeft || 0);
      $('btnSkip').disabled = phase !== 'vote' || !canVote;
      $('chatInput').disabled = !canVote;
      if (phase === 'discuss') {
        $('voteNote').textContent = 'Голосование через ' + U.formatTime(m.timeLeft || 0);
      }
      if (phase === 'done' && m.result) {
        const r = m.result;
        $('voteNote').textContent = r.ejected ? 'Изгнан: ' + (this.nameOf(r.ejected) || 'игрок') : 'Никого не изгнали';
      }
      if (!canVote && phase !== 'done') {
        $('voteNote').textContent = 'Мёртвые наблюдают и не голосуют';
      } else if (phase === 'vote') {
        if (m.myVote != null) this.restoreMyVote(m);
        else $('voteNote').textContent = 'Выберите игрока или пропуск';
      }
      this.updateVoteCounts(m);
    }

    nameOf(id) {
      const m = this.meetingData;
      if (!m) return null;
      const p = (m.all || []).find((x) => x.id === id);
      return p ? p.name : null;
    }

    renderMeetingChat(chat) {
      const w = $('meetingChat');
      const atBottom = w.scrollTop + w.clientHeight >= w.scrollHeight - 20;
      w.innerHTML = '';
      for (const c of chat) {
        const name = c.name || this.nameOf(c.fromId) || '—';
        const node = el('div', 'msg', `<b>${escapeHtml(name)}</b> ${escapeHtml(c.text)}`);
        w.appendChild(node);
      }
      if (atBottom) w.scrollTop = w.scrollHeight;
    }

    hideMeeting() {
      $('meetingScreen').classList.add('hidden');
      this.meetingData = null;
    }

    /* ================= ВЫБРОС ================= */
    showEject(cfg, onDone) {
      // cfg: {name, colorId, ejected:boolean, wasImpostor:boolean}
      const screen = $('ejectScreen');
      screen.classList.remove('hidden');
      $('meetingScreen').classList.add('hidden');
      const space = $('ejectSpace');
      const old = space.querySelector('.eject-stars');
      if (old) old.remove();
      const starsC = document.createElement('canvas');
      starsC.className = 'eject-stars';
      starsC.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
      space.insertBefore(starsC, space.firstChild);
      const w = root.innerWidth, h = root.innerHeight;
      starsC.width = w; starsC.height = h;
      const sctx = starsC.getContext('2d');
      const rng = U.makeRng(Date.now() & 0xffff);
      const stars = [];
      for (let i = 0; i < 260; i++) stars.push({ x: rng() * w, y: rng() * h, z: rng() * 0.8 + 0.2, r: rng() * 1.5 + 0.3 });

      if (!cfg.ejected) {
        $('ejectText').textContent = 'НИКТО НЕ ИЗГНАН';
        $('ejectBody').innerHTML = '';
        $('ejectVerdict').textContent = '';
        $('ejectVerdict').className = 'eject-verdict';
        VP.audio.play('click');
        setTimeout(() => { screen.classList.add('hidden'); onDone && onDone(); }, 1400);
        return;
      }

      const color = this.colors.find((c) => c.id === cfg.colorId) || this.colors[0];
      $('ejectText').textContent = cfg.name + ' ВЫБРОШЕН В КОСМОС';
      $('ejectVerdict').textContent = '';
      $('ejectVerdict').className = 'eject-verdict';
      const body = $('ejectBody');
      body.innerHTML = '';
      body.appendChild(crewCanvas(90, 100, color, { hat: 0, scale: 1.5 }));

      let t0 = performance.now();
      const dur = 3200;
      VP.audio.play('eject');
      const frame = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        // Координаты полёта
        const bx = w * 0.5 - 45 + t * t * w * 0.9;
        const by = h * 0.5 - 50 - Math.sin(t * Math.PI * 0.7) * 60;
        body.style.transform = `translate(${bx - (w * 0.5 - 45)}px, ${by - (h * 0.5 - 50)}px) rotate(${t * 720}deg) scale(${1 - t * 0.55})`;
        body.style.opacity = String(1 - Math.max(0, (t - 0.55) / 0.45));
        // звёзды летят
        sctx.clearRect(0, 0, w, h);
        sctx.fillStyle = '#000';
        sctx.fillRect(0, 0, w, h);
        for (const s of stars) {
          s.x -= (s.z * 6) * (0.4 + t * 3);
          if (s.x < 0) { s.x = w; s.y = Math.random() * h; }
          sctx.globalAlpha = 0.3 + s.z * 0.7;
          sctx.fillStyle = '#cfe6ff';
          sctx.beginPath(); sctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); sctx.fill();
        }
        sctx.globalAlpha = 1;
        if (t < 1) requestAnimationFrame(frame);
        else {
          const v = $('ejectVerdict');
          v.textContent = cfg.wasImpostor ? 'ЭТО БЫЛ САБОТАЖНИК ✓' : 'ЭТО БЫЛ НЕ САБОТАЖНИК ✕';
          v.className = 'eject-verdict ' + (cfg.wasImpostor ? 'good' : 'bad');
          if (cfg.wasImpostor) VP.audio.play('win'); else VP.audio.play('lose');
          setTimeout(() => { screen.classList.add('hidden'); onDone && onDone(); }, 2200);
        }
      };
      requestAnimationFrame(frame);
    }

    hideEject() { $('ejectScreen').classList.add('hidden'); }

    /* ================= ИТОГИ ================= */
    bindEnd() {
      $('btnAgain').addEventListener('click', () => { VP.audio.play('click'); this.cb.onAgain && this.cb.onAgain(); });
      $('btnToMenu').addEventListener('click', () => { VP.audio.play('click'); this.cb.onToMenu && this.cb.onToMenu(); });
      const rep = $('btnReplay');
      if (rep) rep.addEventListener('click', () => { VP.audio.play('click'); this.cb.onReplay && this.cb.onReplay(); });
    }

    /* ================= РЕПЛЕЙ ================= */
    bindReplay() {
      const click = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', (e) => { VP.audio.play('click'); fn(e); }); };
      click('btnReplayPlay', () => this.cb.onReplayToggle && this.cb.onReplayToggle());
      click('btnReplaySpeed', () => this.cb.onReplaySpeed && this.cb.onReplaySpeed());
      click('btnReplayReveal', () => this.cb.onReplayReveal && this.cb.onReplayReveal());
      click('btnReplayExit', () => this.cb.onReplayExit && this.cb.onReplayExit());
      const seek = $('replaySeek');
      if (seek) {
        seek.addEventListener('input', () => {
          this.cb.onReplaySeek && this.cb.onReplaySeek(Number(seek.value) / 1000);
        });
      }
    }

    /** Показывает/прячет кнопку «Смотреть реплей» на экране итогов. */
    setReplayAvailable(on) {
      const b = $('btnReplay');
      if (b) b.classList.toggle('hidden', !on);
    }

    updateReplay(info) {
      if (!info) return;
      const meta = $('replayMeta');
      if (meta) meta.textContent = info.meta || '';
      const play = $('btnReplayPlay');
      if (play) play.textContent = info.playing ? '⏸ ПАУЗА' : '▶ ИГРАТЬ';
      const sp = $('btnReplaySpeed');
      if (sp) sp.textContent = 'x' + (info.speed || 1);
      const rev = $('btnReplayReveal');
      if (rev) rev.classList.toggle('active', !!info.reveal);
      const seek = $('replaySeek');
      if (seek && document.activeElement !== seek) seek.value = String(Math.round((info.pct || 0) * 1000));
      const now = $('replayNow');
      if (now) now.textContent = info.now || '0:00';
      const total = $('replayTotal');
      if (total) total.textContent = info.total || '0:00';
      const squad = $('replaySquad');
      if (squad && info.players) {
        squad.innerHTML = '';
        for (const p of info.players) {
          const dead = !p.alive;
          const cls = 'replay-chip' + (dead ? ' dead' : '');
          const chip = el('span', cls, escapeHtml(p.name) + (info.reveal && p.isImpostor ? ' <span class="imp">· импостер</span>' : ''));
          squad.appendChild(chip);
        }
      }
    }

    showEnd(info) {
      const win = info.win;
      $('endScreen').classList.remove('hidden');
      const badge = $('endBadge');
      badge.textContent = win ? 'ПОБЕДА' : 'ПОРАЖЕНИЕ';
      badge.className = 'end-badge ' + (win ? 'win' : 'lose');
      $('endTitle').textContent = info.title;
      $('endDesc').textContent = info.desc;
      const rev = $('endReveal');
      rev.innerHTML = '';
      for (const p of info.players || []) {
        const c = this.colors.find((x) => x.id === p.colorId) || this.colors[0];
        const chip = el('div', 'reveal-chip' + (p.role === 'impostor' ? ' impostor' : '') + (p.alive ? '' : ' dead'));
        const dot = el('div', 'dotc');
        dot.style.background = c.hex;
        chip.appendChild(dot);
        chip.appendChild(el('span', null, escapeHtml(p.name) + (p.role === 'impostor' ? ' · саботажник' : '')));
        rev.appendChild(chip);
      }
      const st = $('endStats');
      st.innerHTML = '';
      // Опыт: строка «+N XP · уровень». Живёт внутри блока статистики,
      // который очищается при каждом показе, — дублей не будет.
      if (info.gain) {
        const g = info.gain;
        const up = g.levelAfter > g.levelBefore ? ' · новый уровень!' : '';
        const xp = el('div', 'end-xp');
        xp.innerHTML = '<b>+' + g.score.total + ' XP</b> · уровень ' + g.levelAfter + up;
        st.appendChild(xp);
      }
      const stats = info.stats || {};
      for (const [label, value] of Object.entries(stats)) {
        st.appendChild(el('div', null, `<b>${escapeHtml(String(value))}</b>${escapeHtml(label)}`));
      }
      $('btnAgain').textContent = info.canAgain === false ? 'ЖДЁМ ХОСТА' : 'ИГРАТЬ СНОВА';
      $('btnAgain').disabled = info.canAgain === false;
      VP.audio.play(win ? 'win' : 'lose');
    }

    hideEnd() { $('endScreen').classList.add('hidden'); }

    /* ================= МЕНЮ САБОТАЖА ================= */
    openSabotageMenu(onPick) {
      const items = VP.data.SABOTAGES.map((s) => `
        <button class="sab-option" data-id="${s.id}" style="--c:${s.color}">
          <span class="so-name">${s.name}</span>
          <span class="so-desc">${s.desc}</span>
        </button>`).join('');
      const html = `
        <div class="modal-panel sab-panel">
          <div class="modal-head">
            <div><div class="modal-kicker">СИСТЕМЫ КОРАБЛЯ</div><h2>Выберите саботаж</h2></div>
            <button class="close-btn" id="sabClose">✕</button>
          </div>
          <div class="sab-list">${items}</div>
        </div>`;
      const modal = el('div', 'modal');
      modal.id = 'sabModal';
      modal.innerHTML = html;
      document.body.appendChild(modal);
      const close = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      modal.querySelector('#sabClose').addEventListener('click', close);
      for (const b of modal.querySelectorAll('.sab-option')) {
        b.addEventListener('click', () => {
          VP.audio.play('sabotage');
          onPick(b.dataset.id);
          close();
        });
      }
    }
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  VP.ui = { UI, escapeHtml, crewCanvas };
})(typeof window !== 'undefined' ? window : globalThis);
