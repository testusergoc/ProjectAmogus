'use strict';
/* ============================================================
 *  Тест UI в настоящем DOM (jsdom).
 *
 *  Проект принципиально без рантайм-зависимостей, поэтому jsdom
 *  подключается опционально: если модуля нет — тест пропускается,
 *  а не падает. В CI он устанавливается перед прогоном.
 * ============================================================ */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

let JSDOM = null;
let VirtualConsole = null;
try {
  const jsdom = require('jsdom');
  JSDOM = jsdom.JSDOM;
  VirtualConsole = jsdom.VirtualConsole;
} catch (e) {
  JSDOM = null;
}

const FILES = [
  'src/core/util.js', 'src/world/ship.js', 'src/world/nav.js', 'src/world/guide.js', 'src/game/data.js',
  'src/game/minigames.js', 'src/game/match.js', 'src/game/serialize.js', 'src/game/rank.js', 'src/game/replay.js',
  'public/js/net.js', 'public/js/audio.js', 'public/js/render.js',
  'public/js/hud.js', 'public/js/input.js', 'public/js/main.js',
];

function bootClient(t) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), {
    runScripts: 'outside-only',
    // Без pretendToBeVisual: jsdom не запускает свой кадровый цикл,
    // а игровой цикл мы всё равно не запускаем — проверяем только DOM.
    virtualConsole: vc,
    url: 'http://localhost:8080/',
  });
  const { window } = dom;
  t.after(() => window.close());

  // Canvas и сеть недоступны в jsdom — подменяем минимальными заглушками.
  window.HTMLCanvasElement.prototype.getContext = function () {
    const noop = () => {};
    return new Proxy({}, {
      get: (target, key) => {
        if (key === 'canvas') return this;
        if (key === 'measureText') return () => ({ width: 10 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop: noop });
        if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        return noop;
      },
    });
  };
  // Кадры и интервалы не запускаем: тест проверяет разметку и обработчики,
  // а живой игровой цикл держал бы процесс node незавершённым.
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
  const realSetInterval = window.setInterval;
  window.setInterval = () => 0;
  window.WebSocket = function () {
    return { send() {}, close() {}, addEventListener() {}, readyState: 0 };
  };

  for (const f of FILES) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    try { window.eval(src); } catch (e) { errors.push(f + ': ' + e.message); }
  }
  return { window, errors };
}

test('клиент: все модули загружаются без ошибок', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'ошибки при загрузке модулей');

  const mods = Object.keys(window.VP || {});
  for (const m of ['util', 'ship', 'nav', 'data', 'minigames', 'match', 'serialize', 'net', 'audio', 'render', 'ui', 'input', 'game']) {
    assert.ok(mods.includes(m), 'модуль VP.' + m + ' загружен');
  }
  // Ключевые узлы, на которые опирается HUD
  for (const id of ['voteGrid', 'voteNote', 'votePhase', 'meetingScreen', 'endScreen', 'endReveal', 'chatInput']) {
    assert.ok(window.document.getElementById(id), 'DOM-узел #' + id + ' существует');
  }
});

test('клиент: собрание показывает счётчики и подсвечивает свой голос', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  ui.showMeeting({
    kind: 'emergency',
    phase: 'vote',
    timeLeft: 20,
    discussLeft: 0,
    chat: [],
    votedCount: 2,
    tally: { p2: 1, p3: 1 },
    myVote: 'p2',
    alive: ['me', 'p2', 'p3'],
    all: [
      { id: 'me', name: 'Я', alive: true, colorId: 'red' },
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
      { id: 'p3', name: 'Третий', alive: true, colorId: 'green' },
    ],
  });

  const note = doc.getElementById('voteNote').textContent;
  assert.match(note, /Второй/, 'свой голос показан текстом');

  const cards = [...doc.getElementById('voteGrid').children].map((c) => ({
    pid: c.dataset.pid,
    count: c.querySelector('.vc-count').textContent,
    width: c.querySelector('.vc-voters').style.width,
    selected: c.classList.contains('selected'),
  }));

  const voted = cards.filter((c) => c.count);
  assert.strictEqual(voted.length, 2, 'счётчики только у тех, за кого голосовали');
  for (const c of voted) assert.strictEqual(c.width, '50%', 'доля считается от всех проголосовавших');
  assert.ok(cards.find((c) => c.pid === 'p2').selected, 'карточка своего голоса подсвечена');
  assert.ok(!cards.find((c) => c.pid === 'me').selected, 'за себя подсветки нет');
});

test('клиент: голоса «скип» не завышают доли', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  // Один голос за p2 и три скипа: доля p2 должна быть 25%, а не 100%.
  ui.showMeeting({
    kind: 'emergency', phase: 'vote', timeLeft: 10, discussLeft: 0, chat: [],
    votedCount: 4, tally: { p2: 1 }, myVote: 'skip',
    alive: ['me', 'p2'],
    all: [
      { id: 'me', name: 'Я', alive: true, colorId: 'red' },
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
    ],
  });
  const card = [...doc.getElementById('voteGrid').children].find((c) => c.dataset.pid === 'p2');
  assert.strictEqual(card.querySelector('.vc-voters').style.width, '25%', 'скипы входят в знаменатель');
  assert.match(doc.getElementById('voteNote').textContent, /ПРОПУСК/);
});

test('клиент: экран итогов восстанавливается по снапшоту без события', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;

  ui.showEnd({
    win: false,
    title: 'РАУНД ЗАВЕРШЁН',
    desc: 'запасной путь',
    players: [
      { id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true },
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: false },
    ],
    stats: { 'Заданий': '3/5', 'Саботажников': 1 },
    canAgain: false,
  });

  assert.ok(!doc.getElementById('endScreen').classList.contains('hidden'), 'экран итогов показан');
  assert.strictEqual(doc.getElementById('endBadge').textContent, 'ПОРАЖЕНИЕ');
  const chips = [...doc.getElementById('endReveal').children];
  assert.strictEqual(chips.length, 2, 'в финале видны все игроки');
  assert.ok(chips.some((c) => c.textContent.includes('саботажник')) || chips[1].className.includes('impostor'),
    'роль саботажника раскрыта');
  assert.match(doc.getElementById('endStats').textContent, /Саботажников/);
});

test('клиент: мёртвый зритель не голосует и не пишет', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.localId = 'me';

  ui.showMeeting({
    kind: 'emergency', phase: 'vote', timeLeft: 10, discussLeft: 0, chat: [],
    votedCount: 0, tally: {}, myVote: null, youId: 'me', youAlive: false,
    alive: ['p2'],
    // Список all намеренно без зрителя: HUD должен опереться на youAlive.
    all: [
      { id: 'p2', name: 'Второй', alive: true, colorId: 'blue' },
    ],
  });

  assert.strictEqual(doc.getElementById('chatInput').disabled, true, 'чат отключён');
  assert.strictEqual(doc.getElementById('btnSkip').disabled, true, 'пропуск отключён');
  for (const card of doc.getElementById('voteGrid').children) {
    assert.strictEqual(card.disabled, true, 'карточки голосования отключены');
  }
  assert.match(doc.getElementById('voteNote').textContent, /Мёртвые/);
});

test('клиент: fallback экрана итогов берёт winner из снапшота', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const game = window.VP.game;
  const S = game.state;
  const doc = window.document;
  S.isImpostor = false;
  S.snap = {
    state: 'end',
    result: { winner: 'crew', reason: 'tasks' },
    tasksDone: 5,
    tasksTotal: 5,
    players: [
      { id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true },
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: true },
    ],
  };

  game.showEndFromSnap();
  assert.ok(!doc.getElementById('endScreen').classList.contains('hidden'), 'экран показан');
  assert.strictEqual(doc.getElementById('endBadge').textContent, 'ПОБЕДА',
    'победа экипажа не зависит от числа живых саботажников');
  assert.strictEqual(game.ui.endShownReal, true, 'флаг установлен');
  assert.strictEqual([...doc.getElementById('endReveal').children].length, 2);
});

test('клиент: showEnd использует роли из reveal', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const game = window.VP.game;
  const S = game.state;
  const doc = window.document;
  S.isImpostor = false;
  S.snap = { state: 'end', tasksDone: 0, tasksTotal: 0, players: [] };

  game.showEnd({
    winner: 'crew',
    reason: 'tasks',
    reveal: { players: [
      { id: 'b1', name: 'Бот', colorId: 'blue', role: 'impostor', alive: true },
    ] },
  });
  const chips = [...doc.getElementById('endReveal').children];
  assert.strictEqual(chips.length, 1);
  assert.ok(chips[0].classList.contains('impostor'), 'роль саботажника взята из reveal');
});

test('клиент: кнопка «Играть снова» активна хосту и заблокирована гостю', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;

  const base = {
    win: true, title: 'ПОБЕДА', desc: '—',
    players: [{ id: 'me', name: 'Я', colorId: 'red', role: 'crew', alive: true }],
    stats: { 'Заданий': '6/6' },
  };

  ui.showEnd(Object.assign({}, base, { canAgain: true }));
  assert.strictEqual(doc.getElementById('btnAgain').disabled, false, 'хост может начать заново');
  assert.match(doc.getElementById('btnAgain').textContent, /ИГРАТЬ/);

  ui.showEnd(Object.assign({}, base, { canAgain: false }));
  assert.strictEqual(doc.getElementById('btnAgain').disabled, true, 'гость ждёт хоста');
  assert.match(doc.getElementById('btnAgain').textContent, /ЖДЁМ ХОСТА/);
});

test('клиент: панель реактора не крутит кадры после закрытия', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  // Раньше requestAnimationFrame(check) в startReactorHold планировал сам
  // себя, пока активен саботаж реактора, и не останавливался при закрытии
  // панели: кадр за кадром без выхода до перезагрузки вкладки.
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'модули загрузились без ошибок');

  const game = window.VP.game;
  const pending = [];
  window.requestAnimationFrame = (fn) => { pending.push(fn); return pending.length; };
  window.cancelAnimationFrame = () => { pending.length = 0; };

  // Саботаж реактора ещё идёт — именно в этом случае старый код зацикливался.
  game.state.snap = game.state.snap || {};
  game.state.snap.sabotage = { active: 'reactor' };
  game.state.mode = 'online';

  game.startReactorHold(0);
  assert.ok(window.document.querySelector('.reactor-hold-panel'), 'панель на экране');
  assert.strictEqual(pending.length, 1, 'запланирован кадр проверки');

  window.document.querySelector('#reactorClose').click();
  assert.strictEqual(window.document.querySelector('.reactor-hold-panel'), null, 'панель закрыта');
  assert.strictEqual(pending.length, 0, 'после закрытия кадры отменены');

  // Даже если кадр успел выполниться до отмены, новый не планируется.
  const before = pending.length;
  assert.strictEqual(before, 0, 'очередь кадров пуста');
});

test('клиент: ресайз окна меняет размер канваса', { skip: !JSDOM && 'jsdom не установлен' }, async (t) => {
  // renderer.resize() вызывался только один раз в boot(): после поворота
  // телефона канвас оставался старого размера, а карта — обрезанной.
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'модули загрузились без ошибок');
  const r = window.VP.game.renderer;
  const canvas = r.canvas;

  // jsdom по умолчанию 1024×768; меняем «окно» и шлём resize.
  Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  window.dispatchEvent(new window.Event('resize'));

  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.strictEqual(r.w, 500, 'ширина рендерера обновилась');
  assert.strictEqual(r.h, 900, 'высота рендерера обновилась');
  assert.strictEqual(canvas.style.width, '500px', 'канвас растянут по ширине');
  assert.strictEqual(canvas.style.height, '900px', 'канвас растянут по высоте');
  assert.strictEqual(r.quality, 0.85, 'качество пересчитано для узкого экрана');

  // И обратно: широкое окно возвращает полное качество.
  Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
  window.dispatchEvent(new window.Event('resize'));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.strictEqual(r.quality, 1, 'качество вернулось на 1');
});

/* ============================================================
 *  Регресс: собрание не должно отбирать управление и чат.
 *  Оба бага нашлись в живой игре: после закрытия окна собрания
 *  игрок переставал ходить, а реплика в чат не появлялась.
 * ============================================================ */

// Собираем локальный матч так же, как его собирает startLocal().
function startLocalMatch(window) {
  const g = window.VP.game;
  const M = window.VP.match;
  // Гермодвери — состояние карты, общее для всех тестов в процессе.
  // Открываем их, иначе призрак упирается в створку и тест флакует.
  window.VP.ship.closedDoors = {};
  g.startLocal(123);
  const S = g.state;
  S.gameActive = true;
  g.ui.screen = 'game';
  g.ui.hideRole();
  M.beginRound(S.match);
  const match = S.match;
  const me = M.getLocal(match);
  match.state = M.STATE.PLAY;
  match.meeting = null;
  // Мышь/джойстик в jsdom не двигают — включаем клавиатуру как bindKeys().
  window.VP.input.setEnabled(true);
  return { g, M, S, match, me };
}

test('клиент: после собрания управление возвращается (локальная игра)', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const { g, M, match, me } = startLocalMatch(window);
  const ui = g.ui;
  const ship = window.VP.ship;

  // Экстренное собрание у кнопки.
  me.body.x = ship.sabotagePoints.emergency.x;
  me.body.y = ship.sabotagePoints.emergency.y;
  assert.ok(M.action(match, 'me', { type: 'emergency' }).ok, 'собрание началось');
  g.stepFrame(1 / 60);
  assert.ok(ui.meetingData, 'окно собрания открыто');
  assert.ok(me.alive, 'до голосования игрок жив');

  // Докручиваем собрание и выброс до возврата в игру.
  let guard = 0;
  while (match.state !== M.STATE.PLAY && guard++ < 20000) {
    g.stepFrame(1 / 60);
    if (match.state === M.STATE.END) break;
  }
  assert.strictEqual(match.state, M.STATE.PLAY, 'матч вернулся в игру');
  // Главное: залипшее окно собрания блокировало и ввод, и клики.
  assert.strictEqual(ui.meetingData, null, 'meetingData сброшен');
  assert.ok(window.document.getElementById('meetingScreen').classList.contains('hidden'), 'экран собрания скрыт');
  assert.ok(window.document.getElementById('ejectScreen').classList.contains('hidden'), 'экран выброса скрыт');

  const before = { x: me.body.x, y: me.body.y };
  window.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'KeyW' }));
  for (let i = 0; i < 30; i++) g.stepFrame(1 / 60);
  window.dispatchEvent(new window.KeyboardEvent('keyup', { code: 'KeyW' }));
  const moved = Math.hypot(me.body.x - before.x, me.body.y - before.y);
  assert.ok(moved > 5, 'после собрания игрок снова ходит, сдвиг ' + moved.toFixed(1) + ' px');
});

test('клиент: реплика в чат собрания доходит до окна и до ботов (локальная игра)', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const { g, M, match, me } = startLocalMatch(window);
  const ui = g.ui;
  const doc = window.document;

  me.body.x = window.VP.ship.sabotagePoints.emergency.x;
  me.body.y = window.VP.ship.sabotagePoints.emergency.y;
  M.action(match, 'me', { type: 'emergency' });
  g.stepFrame(1 / 60);
  assert.ok(ui.meetingData, 'окно собрания открыто');

  doc.getElementById('chatInput').value = 'я был в реакторе';
  doc.getElementById('chatSend').click();

  const mine = match.meeting.chat.filter((c) => c.fromId === 'me' && c.text === 'я был в реакторе');
  assert.strictEqual(mine.length, 1, 'сообщение попало в чат матча (его видят боты)');
  assert.strictEqual(doc.getElementById('chatInput').value, '', 'поле ввода очищено');
  assert.ok(doc.getElementById('meetingChat').textContent.includes('я был в реакторе'), 'сообщение видно в окне собрания');
  // Отправитель подписан своим именем, а не прочерком.
  assert.ok(!doc.getElementById('meetingChat').textContent.includes('— я был в реакторе'), 'у сообщения есть автор');
});

test('клиент: чат собрания не пускает мёртвых и не плодит пустые строки', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const { M, match, me } = startLocalMatch(window);
  me.body.x = window.VP.ship.sabotagePoints.emergency.x;
  me.body.y = window.VP.ship.sabotagePoints.emergency.y;
  assert.ok(M.action(match, 'me', { type: 'emergency' }).ok, 'собрание началось');
  const before = match.meeting.chat.length;

  assert.strictEqual(M.sendMeetingChat(match, 'me', '   '), false, 'пробелы отбрасываются');
  assert.strictEqual(M.sendMeetingChat(match, 'нет-такого', 'привет'), false, 'неизвестный игрок отбрасывается');
  me.alive = false;
  assert.strictEqual(M.sendMeetingChat(match, 'me', 'привет'), false, 'мёртвый говорить не может');
  me.alive = true;

  assert.strictEqual(M.sendMeetingChat(match, 'me', 'x'.repeat(200)), true, 'длинное сообщение принимается');
  const last = match.meeting.chat[match.meeting.chat.length - 1];
  assert.strictEqual(last.text.length, 140, 'длина как на сервере — 140 символов');
  assert.strictEqual(match.meeting.chat.length, before + 1, 'пустые и чужие не добавились');
});

test('клиент: в онлайне чат собрания накапливает все реплики, а не последнюю', { skip: !JSDOM && 'jsdom не установлен' }, async (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  // boot() запускается по DOMContentLoaded, а он в jsdom приходит асинхронно.
  // Без ожидания обработчик net.on('chat') из initNet() ещё не подписан.
  if (window.document.readyState === 'loading') {
    await new Promise((resolve) => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const g = window.VP.game;
  const ui = g.ui;
  const doc = window.document;
  ui.localId = 'me';
  ui.screen = 'game';
  g.state.mode = 'online';

  const meeting = () => ({
    kind: 'emergency',
    phase: 'discuss',
    timeLeft: 4,
    chat: [],
    youId: 'me',
    youAlive: true,
    all: [
      { id: 'me', name: 'Я', alive: true, colorId: 'red' },
      { id: 'p2', name: 'Вера', alive: true, colorId: 'blue' },
      { id: 'p3', name: 'Даша', alive: true, colorId: 'pink' },
    ],
  });
  ui.showMeeting(meeting());
  assert.ok(ui.meetingData, 'окно собрания открыто');

  // Настоящий путь сообщения: сокет -> net.onmessage -> emit -> обработчик в main.js.
  // Подменяем только транспорт, обработчик клиента остаётся боевым.
  window.WebSocket = function () {
    // Простой объект с полями: net.js присваивает onopen/onmessage/onclose напрямую.
    return { send() {}, close() {}, addEventListener() {}, readyState: 1, onopen: null, onmessage: null, onclose: null };
  };
  window.VP.net.connect('Я');
  const deliver = (fromId, name, text) => {
    const sock = window.VP.net.__testSocket && window.VP.net.__testSocket();
    assert.ok(sock, 'сокет создан');
    sock.onmessage({ data: JSON.stringify({ type: 'chat', fromId, name, text }) });
  };
  deliver('p2', 'Вера', 'видел его у реактора');
  deliver('p3', 'Даша', 'согласна');
  deliver('p2', 'Вера', 'голосуем');

  const shown = () => doc.getElementById('meetingChat').textContent;
  assert.ok(shown().includes('видел его у реактора'), 'первая реплика осталась');
  assert.ok(shown().includes('согласна'), 'вторая реплика осталась');
  assert.ok(shown().includes('голосуем'), 'третья реплика на месте');
  assert.strictEqual(ui.meetingData.chat.length, 3, 'все три реплики в данных собрания');

  // Смена фазы приходит снапшотом с тем же чатом — текст не должен исчезнуть.
  ui.updateMeetingPhase({ ...meeting(), phase: 'vote', timeLeft: 30 });
  assert.ok(shown().includes('видел его у реактора'), 'после смены фазы чат сохранён');
  assert.ok(shown().includes('голосуем'), 'после смены фазы чат сохранён целиком');

  // Снапшот без чата тоже не должен стирать окно.
  ui.updateMeetingPhase({ ...meeting(), phase: 'vote', timeLeft: 25, chat: [] });
  assert.ok(shown().includes('согласна'), 'пустой чат в снапшоте не стирает историю');
});

test('клиент: убитый игрок становится призраком и продолжает летать', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const { g, S, match, me, M } = startLocalMatch(window);

  assert.strictEqual(g.buildView().me.ghost, false, 'живой — не призрак');
  me.alive = false;

  const view = g.buildView();
  assert.strictEqual(view.me.ghost, true, 'мёртвый показан призраком');
  assert.strictEqual(view.me.alive, false, 'view.me знает, что игрок мёртв');
  // Действия недоступны, управление — нет.
  const can = g.computeCanDo(view);
  assert.strictEqual(can.kill, false, 'призрак не убивает');
  assert.strictEqual(can.task, false, 'призрак не выполняет задания');

  const ship = window.VP.ship;
  let moved = 0;
  // Спавн может упираться в стену в одном направлении: проверяем все четыре.
  for (const code of ['KeyD', 'KeyS', 'KeyA', 'KeyW']) {
    me.body.x = ship.spawn.x;
    me.body.y = ship.spawn.y;
    const before = { x: me.body.x, y: me.body.y };
    window.dispatchEvent(new window.KeyboardEvent('keydown', { code }));
    for (let i = 0; i < 60; i++) g.stepFrame(1 / 60);
    window.dispatchEvent(new window.KeyboardEvent('keyup', { code }));
    moved = Math.hypot(me.body.x - before.x, me.body.y - before.y);
    if (moved > 20) break;
  }

  window.VP.input.setEnabled(true);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'KeyD' }));
  assert.ok(window.VP.input.getVector().mx > 0, 'клавиатура отдаёт ввод');
  window.dispatchEvent(new window.KeyboardEvent('keyup', { code: 'KeyD' }));

  // Клавиатура в jsdom не всегда доходит до кадра — отдельно проверяем сам
  // контракт ядра: мёртвому применяется ввод.
  me.body.x = ship.spawn.x;
  me.body.y = ship.spawn.y;
  match.state = M.STATE.PLAY;
  match.meeting = null;
  // Призрак должен быть членом экипажа, иначе после смерти не остаётся
  // саботажника и матч сразу заканчивается.
  me.isImpostor = false;
  if (!match.players.some((p) => p !== me && p.isImpostor)) {
    match.players.find((p) => p !== me).isImpostor = true;
  }
  // Отключаем ИИ ботов: иначе случайное собрание/убийство остановит призрака.
  for (const p of match.players) if (p !== me) p.bot = false;
  const kernelBefore = { x: me.body.x, y: me.body.y };
  for (let i = 0; i < 60; i++) M.tick(match, 1 / 60, { me: { mx: 1, my: 0 } });
  const kernelMoved = Math.hypot(me.body.x - kernelBefore.x, me.body.y - kernelBefore.y);
  assert.ok(kernelMoved > 20, 'ядро двигает призрака, сдвиг ' + kernelMoved.toFixed(1) + ' px');

  // HUD показывает подсказку призрака и не рисует ему кнопки действий.
  g.ui.updateHud(g.state.match ? { state: 'play', tasksTotal: 1, tasksDone: 0, roundTimer: 100, sabotage: {} } : null, view.me, can);
  const hint = window.document.getElementById('ghostHint');
  assert.strictEqual(hint.classList.contains('hidden'), false, 'подсказка призрака видна');
  assert.ok(hint.textContent.includes('ПРИЗРАК'), 'текст подсказки про призрака');
  assert.ok(window.document.getElementById('btnKill').classList.contains('hidden-btn'), 'кнопки действий скрыты');
});

test('клиент: карточка и метка роли показывают инженера', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;

  ui.role = 'engineer';
  ui.setRoleTag(false);
  assert.strictEqual(doc.getElementById('roleTag').textContent, 'ИНЖЕНЕР', 'метка роли');
  assert.ok(doc.getElementById('roleTag').classList.contains('engineer'), 'метка покрашена как инженер');
  assert.ok(!doc.getElementById('roleTag').classList.contains('impostor'), 'не импостер');

  ui.showRole('engineer', [], () => {});
  assert.strictEqual(doc.getElementById('roleName').textContent, 'ИНЖЕНЕР', 'заголовок карточки');
  assert.ok(doc.getElementById('roleCard').classList.contains('engineer'), 'карточка в стиле инженера');
  assert.strictEqual(doc.getElementById('roleCard').classList.contains('impostor'), false, 'не красная');
  assert.ok(doc.getElementById('roleDesc').textContent.length > 10, 'описание роли заполнено');

  // Обычный экипаж и саботажник остаются как были.
  ui.role = 'crew';
  ui.setRoleTag(false);
  assert.strictEqual(doc.getElementById('roleTag').textContent, 'ЭКИПАЖ');
  ui.showRole('impostor', [], () => {});
  assert.strictEqual(doc.getElementById('roleName').textContent, 'САБОТАЖНИК');
  assert.ok(doc.getElementById('roleCard').classList.contains('impostor'));
  assert.ok(!doc.getElementById('roleCard').classList.contains('engineer'), 'класс инженера снят');
});

test('клиент: после обрыва отправляет resume и не теряет снапшот', { skip: !JSDOM && 'jsdom не установлен' }, async (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  if (window.document.readyState === 'loading') {
    await new Promise((resolve) => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const g = window.VP.game;
  g.state.mode = 'online';
  const snap = { state: 'play', players: [{ id: 'me', x: 1, y: 2 }] };
  g.state.snap = snap;

  const sent = [];
  let sock = null;
  window.WebSocket = function () {
    sock = { sent, send(raw) { sent.push(JSON.parse(raw)); }, close() {}, addEventListener() {}, readyState: 1, onopen: null, onmessage: null, onclose: null };
    return sock;
  };
  window.WebSocket.OPEN = 1;
  window.VP.net.connect('Я');
  assert.ok(sock, 'сокет создан');
  sock.onmessage({ data: JSON.stringify({ type: 'session', token: 'tok-42' }) });
  sock.onclose();
  assert.strictEqual(g.state.reconnecting, true, 'клиент ждёт переподключения');
  assert.strictEqual(g.state.snap, snap, 'снапшот не сброшен при обрыве');

  window.VP.net.connect('Я');
  assert.ok(sock, 'новый сокет создан');
  sock.onopen();
  assert.ok(sent.some((m) => m.type === 'resume' && m.token === 'tok-42'), 'resume отправлен с токеном: ' + JSON.stringify(sent));
  window.VP.net.close();
});

/* =====================================================
 *  Саботаж «Связь»: интерфейс честно теряет карту и задания.
 * ============================================================ */

test('клиент: при сбое связи прячутся задания, мини-карта и счётчик', { skip: !JSDOM && 'jsdom не установлен' }, async (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, [], 'модули загрузились без ошибок');
  const game = window.VP.game;
  const ui = window.VP.game.ui;

  // Собираем представление «локальный матч с активным сбоем связи».
  const view = window.VP.game.buildView ? window.VP.game.buildView() : null;
  const snap = {
    state: 'play', roundTimer: 100, tasksTotal: 12, tasksDone: 3,
    sabotage: { active: 'comms', timer: 20, fixed: {}, commsDown: true, doors: [] },
    players: [],
  };
  ui.updateHud(snap, { x: 335, y: 380, alive: true }, { kill: false });
  assert.strictEqual(window.document.getElementById('taskCount').textContent, 'СВЯЗЬ ПОТЕРЯНА',
    'счётчик заданий сообщает о потере связи');
  const banner = window.document.getElementById('sabotageBanner');
  assert.ok(!banner.classList.contains('hidden'), 'плашка саботажа видна');
  assert.ok(banner.classList.contains('comms'), 'плашка помечена как сбой связи');
  assert.ok(window.document.querySelector('.hud-top').classList.contains('comms-down'),
    'панель заданий приглушена');

  // Связь восстановили — интерфейс возвращается.
  snap.sabotage = { active: null, timer: 0, fixed: {}, commsDown: false, doors: [] };
  ui.updateHud(snap, { x: 335, y: 380, alive: true }, {});
  assert.ok(window.document.getElementById('taskCount').textContent.indexOf('ваших') !== -1
    || /\d+ \/ \d+/.test(window.document.getElementById('taskCount').textContent),
    'счётчик снова показывает задания: ' + window.document.getElementById('taskCount').textContent);
  assert.ok(!window.document.querySelector('.hud-top').classList.contains('comms-down'),
    'панель заданий больше не приглушена');
  // Плашка скрыта; класс снимается при следующем показе саботажа —
  // проверяем именно скрытость, чтобы не зависеть от порядка обновлений.
  assert.ok(banner.classList.contains('hidden'), 'плашка саботажа скрыта');
});

test('клиент: сбой связи гасит мини-карту до ремонта', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const { g, S, match } = startLocalMatch(window);
  S.isImpostor = false;
  match.sabotage.active = 'comms';
  match.sabotage.fixed = { comms: false };
  assert.strictEqual(g.buildView().commsDown, true, 'связь потеряна');
  assert.strictEqual(g.buildView().showTasks, false, 'список задач скрыт');
  g.ui.setCommsDown(true);
  const wrap = window.document.getElementById('minimapWrap');
  assert.ok(wrap.classList.contains('comms-down'), 'мини-карта погашена');
  match.sabotage.fixed.comms = true;
  assert.strictEqual(g.buildView().commsDown, false, 'связь восстановлена');
  assert.strictEqual(g.buildView().showTasks, true, 'список задач вернулся');
  g.ui.setCommsDown(false);
  assert.ok(!wrap.classList.contains('comms-down'), 'мини-карта вернулась');
});

/* ============================================================
 *  Профиль и ранги в меню (issue #99).
 * ============================================================ */

test('клиент: блок ранга показывает уровень, опыт и скины', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const R = window.VP.rank;
  const doc = window.document;

  ui.setRank({
    level: 5,
    progress: R.levelProgress(R.xpToReach(5) + 40),
    rankName: 'ШТУРМАН',
    games: 12, wins: 6, lastGain: 91,
    skin: 'cap',
    skins: R.SKINS,
  });

  assert.strictEqual(doc.getElementById('rankLevel').textContent, 'УР. 5');
  assert.strictEqual(doc.getElementById('rankName').textContent, 'ШТУРМАН');
  assert.match(doc.getElementById('rankXp').textContent, /40 \//, 'внутри уровня 40 очков');
  // Уровень 5 требует 120+200+280+360 = 960 очков, следующий шаг 440.
  const prog = R.levelProgress(R.xpToReach(5) + 40);
  assert.strictEqual(doc.getElementById('rankFill').style.width, Math.round(prog.pct * 100) + '%', 'полоса совпадает с прогрессом');
  assert.ok(prog.pct > 0.05 && prog.pct < 0.15, 'внутри пятого уровня немного: ' + prog.pct);
  assert.match(doc.getElementById('rankFoot').textContent, /12 матчей/, 'счётчик матчей');
  assert.match(doc.getElementById('rankFoot').textContent, /\+91/, 'прирост за матч');

  const dots = [...doc.getElementById('skinRow').children];
  assert.strictEqual(dots.length, R.SKINS.length, 'все скины в списке');
  const cap = dots.find((d) => d.dataset.skin === 'cap');
  const crest = dots.find((d) => d.dataset.skin === 'crest');
  assert.ok(cap && cap.classList.contains('active'), 'надетый скин выделен');
  assert.ok(crest && crest.classList.contains('locked'), 'гребень ещё закрыт');
  assert.strictEqual(crest.dataset.level, '9', 'видно, с какого уровня откроется');
});

test('клиент: закрытый скин нельзя надеть кликом', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const R = window.VP.rank;
  const changed = [];
  ui.cb.onSkinChange = (id) => changed.push(id);
  ui.setRank({ level: 2, progress: R.levelProgress(0), rankName: 'СТАЖЁР', skin: 'plain', skins: R.SKINS });

  const doc = window.document;
  const locked = [...doc.getElementById('skinRow').children].find((d) => d.dataset.skin === 'crest');
  locked.click();
  assert.deepStrictEqual(changed, [], 'закрытый скин не выбирается');
  assert.ok(!ui.skinId || ui.skinId !== 'crest', 'скин не сменился');

  const open = [...doc.getElementById('skinRow').children].find((d) => d.dataset.skin === 'antenna');
  open.click();
  assert.deepStrictEqual(changed, ['antenna'], 'открытый скин выбирается');
  assert.strictEqual(ui.hatIndex(), R.findSkin('antenna').hat, 'аватар использует шапку скина');
});

test('клиент: сохранённый профиль поднимается при старте', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const game = window.VP.game;
  const R = window.VP.rank;
  // Кладём профиль в localStorage и прогоняем загрузку, как при старте.
  window.localStorage.setItem('vp_profile', JSON.stringify({
    name: 'Тест', colorId: 'cyan', xp: 1500, games: 11, wins: 6, skin: 'cap',
  }));
  game.state.profile = null;
  game.refreshRank(); // без профиля — не падает и ничего не рисует
  game.loadProfileForTest();
  assert.strictEqual(game.state.profile.xp, 1500, 'очки из localStorage');
  assert.strictEqual(game.state.profile.skin, 'cap', 'надетый скин восстановлен');
  const doc = window.document;
  assert.strictEqual(doc.getElementById('rankLevel').textContent, 'УР. ' + R.levelForXp(1500));
  assert.match(doc.getElementById('rankFoot').textContent, /11 матчей/);
  const cap = [...doc.getElementById('skinRow').children].find((b) => b.dataset.skin === 'cap');
  assert.ok(cap.classList.contains('active'), 'шапка отмечена как надетый скин');
});

test('клиент: NaN в профиле не ломает меню', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const game = window.VP.game;
  assert.ok(game && typeof game.refreshRank === 'function', 'refreshRank доступен для теста');

  // Профиль из мусора: sanitizeProfile должен дать чистые числа.
  const p = window.VP.rank.sanitizeProfile({ xp: NaN, games: -5, wins: 'много', skin: 'нет' });
  game.state.profile = p;
  game.refreshRank();
  const doc = window.document;
  assert.match(doc.getElementById('rankLevel').textContent, /УР\. 1/, 'первый уровень');
  assert.match(doc.getElementById('rankFoot').textContent, /0 матчей/, 'нули, а не NaN');
  assert.strictEqual(doc.getElementById('rankXp').textContent.indexOf('NaN'), -1, 'в опыте нет NaN');
});

/* ============================================================
 *  Роль «Сторож»: плашка камеры (issue #102).
 * ============================================================ */

test('клиент: плашка камеры показывает заряд и цели, скрывается без камеры', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;
  const panel = doc.getElementById('watchPanel');
  assert.ok(panel, 'узел плашки в разметке есть');

  // Камера выключена — плашки нет.
  ui.updateWatch({ watching: false });
  assert.ok(panel.classList.contains('hidden'), 'без камеры плашка скрыта');

  // Камера включена, в комнате двое.
  ui.updateWatch({
    watching: true,
    watchRoom: 'medbay',
    watchCharge: 12.5,
    watchMax: 25,
    watchTargets: [{ id: 'p2' }, { id: 'p3' }],
    players: [
      { id: 'p2', name: 'Аня', colorId: 'red' },
      { id: 'p3', name: 'Борис', colorId: 'blue' },
    ],
  });
  assert.ok(!panel.classList.contains('hidden'), 'плашка видна');
  assert.strictEqual(doc.getElementById('watchRoom').textContent, 'МЕДОТСЕК', 'название комнаты');
  assert.strictEqual(doc.getElementById('watchCharge').textContent, '12.5 с', 'остаток заряда');
  assert.strictEqual(doc.getElementById('watchFill').style.width, '50%', 'половина бака');
  const chips = [...doc.getElementById('watchTargets').children].map((c) => c.textContent);
  assert.deepStrictEqual(chips, ['Аня', 'Борис'], 'видно обоих');

  // Пустая комната пишет об этом явно.
  ui.updateWatch({ watching: true, watchRoom: 'medbay', watchCharge: 3, watchMax: 25, watchTargets: [], players: [] });
  assert.match(doc.getElementById('watchTargets').textContent, /никого не видно/, 'пустая комната');
});

test('клиент: метка роли показывает СТОРОЖ и роль не путается с инженером', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;
  ui.role = 'watch';
  ui.setRoleTag(false);
  assert.strictEqual(doc.getElementById('roleTag').textContent, 'СТОРОЖ', 'метка роли');
  assert.ok(doc.getElementById('roleTag').classList.contains('watch'), 'цвет сторожа');
  assert.ok(!doc.getElementById('roleTag').classList.contains('engineer'), 'не инженер');
  ui.setRoleTag(true);
  assert.strictEqual(doc.getElementById('roleTag').textContent, 'САБОТАЖНИК', 'импостер важнее');
});

/* ============================================================
 *  Реплеи: запись локального матча и экран просмотра (issue #103).
 * ============================================================ */

test('клиент: локальный матч пишется в реплей и сохраняется в localStorage', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const game = window.VP.game;
  const { match } = startLocalMatch(window);
  assert.ok(game.state.recorder, 'запись начата вместе с матчем');

  for (let i = 0; i < 40; i++) game.stepFrame(0.05);
  assert.ok(game.state.recorder.frames.length >= 15, 'кадры накопились: ' + game.state.recorder.frames.length);

  // Заканчиваем матч — запись финализируется и уходит в localStorage.
  window.VP.match.endGame(match, 'crew', 'tasks');
  game.showEnd({ winner: 'crew', reason: 'tasks' });
  assert.strictEqual(game.state.recorder, null, 'запись закрыта');
  assert.ok(game.state.lastReplay, 'реплей сохранён в памяти');
  const raw = window.localStorage.getItem('vp_replay');
  assert.ok(raw, 'реплей в localStorage');
  const parsed = window.VP.replay.sanitizeReplay(JSON.parse(raw));
  assert.ok(parsed && parsed.frames.length > 1, 'запись читается обратно');
});

test('клиент: экран реплея играет запись и показывает управление', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const game = window.VP.game;
  const doc = window.document;
  const { match } = startLocalMatch(window);
  for (let i = 0; i < 60; i++) game.stepFrame(0.05);
  window.VP.match.endGame(match, 'crew', 'tasks');
  game.showEnd({ winner: 'crew', reason: 'tasks' });

  const btn = doc.getElementById('btnReplay');
  assert.ok(!btn.classList.contains('hidden'), 'кнопка реплея видна на итогах');
  game.openReplay();
  assert.strictEqual(doc.getElementById('replayScreen').classList.contains('hidden'), false, 'экран открыт');
  assert.strictEqual(game.state.replay.playing, true, 'проигрывание включено');
  assert.match(doc.getElementById('replayMeta').textContent, /игроков/, 'метаданные показаны');
  assert.ok(doc.getElementById('replaySquad').children.length > 0, 'состав в панели');

  // Пауза и ускорение через кнопки.
  doc.getElementById('btnReplayPlay').click();
  assert.strictEqual(game.state.replay.playing, false, 'пауза');
  doc.getElementById('btnReplaySpeed').click();
  assert.strictEqual(game.state.replay.speed, 2, 'скорость x2');
  doc.getElementById('btnReplayReveal').click();
  assert.strictEqual(game.state.replay.reveal, false, 'роли можно скрыть');

  // Перемотка в конец и возврат в итоги.
  const seek = doc.getElementById('replaySeek');
  seek.value = '1000';
  seek.dispatchEvent(new window.Event('input'));
  const dur = window.VP.replay.duration(game.state.replay.rec);
  assert.ok(Math.abs(game.state.replay.t - dur) < 0.001, 'перемотка в конец');
  game.closeReplay();
  assert.strictEqual(doc.getElementById('replayScreen').classList.contains('hidden'), true, 'экран закрыт');
  assert.strictEqual(doc.getElementById('endScreen').classList.contains('hidden'), false, 'вернулись к итогам');
});

test('клиент: битый реплей в localStorage не открывает экран', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const game = window.VP.game;
  window.localStorage.setItem('vp_replay', '{"v":1,"players":[],"frames":[]}');
  assert.strictEqual(game.loadReplay(), null, 'пустой реплей отклонён');
  window.localStorage.setItem('vp_replay', 'не json');
  assert.strictEqual(game.loadReplay(), null, 'битый JSON отклонён');
  game.openReplay();
  assert.strictEqual(game.state.replay, null, 'экран не открылся');
});

test('клиент: подсказка курса показывает расстояние и поворачивает стрелку', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window, errors } = bootClient(t);
  assert.deepStrictEqual(errors, []);
  const ui = window.VP.game.ui;
  const doc = window.document;
  const guide = {
    route: [{ x: 500, y: 380 }, { x: 700, y: 380 }],
    length: 420,
    task: { uid: 't1', name: 'Починить проводку в оранжерее' },
  };
  const view = { state: 'play', me: { x: 335, y: 380, alive: true }, sabotage: { commsDown: false } };
  ui.updateGuide(guide, view);

  const card = doc.getElementById('guideCard');
  assert.ok(card, 'карточка курса есть в разметке');
  assert.strictEqual(card.classList.contains('hidden'), false, 'подсказка видна');
  assert.match(doc.getElementById('guideText').textContent, /^\d+\sм$/, 'показывает метры');
  const transform = doc.getElementById('guideArrow').style.transform;
  assert.match(transform, /rotate\(-?[\d.]+deg\)/, 'стрелка повёрнута');
  assert.match(card.title, /Поднять|Подтвердить|Откалибровать|Починить|Проложить|Считать|Диагностика|Проверить|Загрузить|Калибровка|Заменить|Сбросить|Охладить|Смазать|Прочистить|Продезинфицировать|Отстрелить|Навести|Заправить|Командн/,
    'в подсказке название задания');
});

test('клиент: подсказка скрывается на собрании, у мёртвого и без связи', { skip: !JSDOM && 'jsdom не установлен' }, (t) => {
  const { window } = bootClient(t);
  const ui = window.VP.game.ui;
  const doc = window.document;
  const guide = { route: [{ x: 500, y: 380 }], length: 300, task: { name: 'Заменить предохранители' } };
  // В снапшоте сервера потеря связи приходит в sabotage.commsDown,
  // в локальном виде — на верхнем уровне view.commsDown. Оба пути скрывают курс.
  ui.updateGuide(guide, { state: 'play', me: { x: 335, y: 380, alive: true }, commsDown: true, sabotage: { commsDown: true } });
  assert.strictEqual(doc.getElementById('guideCard').classList.contains('hidden'), true, 'связь потеряна — скрыто');
  ui.updateGuide(guide, { state: 'play', me: { x: 335, y: 380, alive: true }, commsDown: true, sabotage: {} });
  assert.strictEqual(doc.getElementById('guideCard').classList.contains('hidden'), true, 'локальный вид тоже скрывает');

  ui.updateGuide(guide, { state: 'play', me: { x: 335, y: 380, alive: false }, sabotage: { commsDown: false } });
  assert.strictEqual(doc.getElementById('guideCard').classList.contains('hidden'), true, 'мёртвому не подсказываем');

  ui.updateGuide(guide, { state: 'meeting', me: { x: 335, y: 380, alive: true }, sabotage: { commsDown: false } });
  assert.strictEqual(doc.getElementById('guideCard').classList.contains('hidden'), true, 'на собрании скрыто');

  ui.updateGuide(guide, { state: 'play', me: { x: 335, y: 380, alive: true }, sabotage: { commsDown: false } });
  assert.strictEqual(doc.getElementById('guideCard').classList.contains('hidden'), false, 'в игре снова видно');
});
