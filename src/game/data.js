/* ============================================================
 *  VOID PROTOCOL — data.js
 *  Палитра, роли, имена, баланс, тексты. Никакой логики.
 * ============================================================ */
(function (root) {
  'use strict';
  const VP = (root.VP = root.VP || {});

  const COLORS = [
    { id: 'red',    name: 'Красный',  hex: '#e8433f', dark: '#8f1f1c', light: '#ff8f86' },
    { id: 'blue',   name: 'Синий',    hex: '#2f8fe8', dark: '#134a7d', light: '#8cc6ff' },
    { id: 'green',  name: 'Зелёный',  hex: '#2fbf71', dark: '#136b3c', light: '#8df0b6' },
    { id: 'yellow', name: 'Жёлтый',   hex: '#f2c94c', dark: '#8a6d10', light: '#ffe89b' },
    { id: 'orange', name: 'Оранжевый',hex: '#ff8a3d', dark: '#8f4310', light: '#ffc29b' },
    { id: 'purple', name: 'Фиолетовый',hex:'#a55eea', dark: '#4d2377', light: '#d3acff' },
    { id: 'cyan',   name: 'Бирюзовый',hex: '#38d6c8', dark: '#0f6a63', light: '#a5fff6' },
    { id: 'pink',   name: 'Розовый',  hex: '#ff7bac', dark: '#8f2c52', light: '#ffc0d8' },
  ];

  const BOT_NAMES = [
    'Аня', 'Борис', 'Вера', 'Глеб', 'Даша', 'Егор', 'Женя', 'Зоя',
    'Игорь', 'Кира', 'Лев', 'Майя', 'Никита', 'Оля', 'Пётр', 'Рита',
    'Слава', 'Тома', 'Фёдор', 'Юна', 'Артём', 'Лиза', 'Марк', 'Нина',
    'Оскар', 'Полина', 'Тимур', 'Эля', 'Ян', 'Соня',
  ];

  const ROLE = {
    CREW: 'crew',
    ENGINEER: 'engineer',
    WATCH: 'watch',
    IMPOSTOR: 'impostor',
  };

  // Что призрак может делать: всё, кроме убийств и заданий.
  const GHOST_RULES = {
    canKill: false,
    canTask: false,
    canVote: false,
    canChat: false,
    canSabotage: false,
    canVent: false,
    canReport: false,
    canFly: true,
  };

  const ROLE_INFO = {
    engineer: {
      name: 'Инженер',
      title: 'ИНЖЕНЕР',
      color: '#ffd166',
      desc: 'Вы чините системы быстрее остальных: свет — мгновенно, панели реактора и кислорода — на 40% быстрее. Саботажники охотятся на инженеров первыми.',
    },
    watch: {
      name: 'Сторож',
      title: 'СТОРОЖ',
      color: '#6ad8ff',
      desc: 'Ваша камера видит одну комнату и тратит заряд. Наблюдать можно и за саботажником — но пока камера включена, вы не выполняете задания. Один сторож на команду.',
    },
    crew: {
      name: 'Экипаж',
      title: 'ЧЛЕН ЭКИПАЖА',
      color: '#63e0b0',
      desc: 'Выполняйте задания и вычислите саботажника. Голосуйте правильно — или окажитесь в вакууме.',
    },
    impostor: {
      name: 'Саботажник',
      title: 'САБОТАЖНИК',
      color: '#ff5a6e',
      desc: 'Убивайте экипаж, ломайте системы и оставайтесь незамеченным. Вентиляция — ваш друг.',
    },
  };

  // Названия уровней для профиля: их видят игроки в меню.
  // Индекс — ((уровень - 1) / 4), последний остаётся навсегда.
  const RANKS = [
    'НОВОБРАНЕЦ', 'СТАЖЁР', 'МАТРОС', 'БОРТИНЖЕНЕР', 'ШТУРМАН',
    'СТАРПОМ', 'КАПИТАН', 'ЛЕГЕНДА «ГЕЛИОС-7»',
  ];
  function rankName(level) {
    const i = Math.min(RANKS.length - 1, Math.floor((Math.max(1, level) - 1) / 4));
    return RANKS[i];
  }

  const BALANCE = {
    crewSpeed: 156,
    impostorSpeed: 168,
    ventSpeed: 260,
    playerRadius: 13,
    killDistance: 46,
    killCooldown: 14,
    killCooldownAfterMeeting: 12,
    // Множитель кулдауна убийства при двух и более саботажниках.
    killCooldownTwoImpsMul: 2.2,
    sabotageCooldown: 26,
    reportDistance: 62,
    taskDistance: 60,
    taskCount: 6,
    meetingTime: 34,
    discussTime: 6,
    emergencyCooldown: 22,
    emergencyButtonUses: 1,
    reactorTime: 42,
    lightsTime: 30,
    commsTime: 30,
    o2Time: 34,
    ventKillLockTime: 1.4,
    crewVision: 250,
    impostorVision: 340,
    // Призрак: после смерти игрок не замирает на трупе, а летает по кораблю.
    // Скорость чуть выше импостера, радиус меньше — пролезает в проёмы.
    ghostSpeed: 200,
    ghostRadius: 11,
    // Инженер: сколько секунд держит панель реактора/кислорода и как быстро
    // чинит свет. Обычный член экипажа делает то же медленнее.
    engineerHoldTime: 1.6,
    crewHoldTime: 3.0,
    // Гермодвери: сколько секунд заперт отсек и сколько открытых дверей
    // может держать саботажник одновременно.
    doorsTime: 18,
    doorsMaxClosed: 2,
    // Сторож: заряд камеры. Полный бак — 25 с наблюдения, восстановление
    // идёт только когда камера выключена (это и есть цена роли).
    watchChargeMax: 25,
    watchRegenPerSec: 5,
    watchRoom: 'cafeteria',
    botKillChance: 0.9,
    // Сколько секунд бот идёт к одной задаче, прежде чем признать её
    // недостижимой и взяться за следующую.
    taskRetryTime: 22,
  };

  const SABOTAGES = [
    {
      id: 'reactor',
      name: 'КРИТИЧЕСКИЙ РЕАКТОР',
      short: 'Реактор',
      icon: 'reactor',
      requiresTwo: true,
      time: BALANCE.reactorTime,
      desc: 'Удерживайте обе панели реактора одновременно.',
      color: '#ff4d6d',
    },
    {
      id: 'lights',
      name: 'СБОЙ ОСВЕЩЕНИЯ',
      short: 'Освещение',
      icon: 'lights',
      requiresTwo: false,
      time: BALANCE.lightsTime,
      desc: 'Почините электрощит, чтобы вернуть свет.',
      color: '#ffc454',
    },
    {
      id: 'doors',
      name: 'ГЕРМОДВЕРИ',
      short: 'Двери',
      icon: 'doors',
      requiresTwo: false,
      time: BALANCE.doorsTime || 18,
      desc: 'Заприте отсек: двери не пускают экипаж, пока не откроются.',
      color: '#9d8cff',
    },
    {
      id: 'comms',
      name: 'СБОЙ СВЯЗИ',
      short: 'Связь',
      icon: 'comms',
      requiresTwo: false,
      time: BALANCE.commsTime,
      desc: 'Почините панель связи в навигации, чтобы вернуть карту и список задач.',
      color: '#a55eea',
    },
    {
      id: 'o2',
      name: 'УТЕЧКА КИСЛОРОДА',
      short: 'Кислород',
      icon: 'o2',
      requiresTwo: true,
      time: BALANCE.o2Time,
      desc: 'Введите код в двух отсеках. Одному не успеть.',
      color: '#6ad8ff',
    },
  ];

  const TASK_META = {
    wires:     { name: 'Проводка',     hint: 'Соедините провода одного цвета' },
    swipe:     { name: 'Сканирование', hint: 'Проведите пальцем или мышью по контуру' },
    hold:      { name: 'Калибровка',   hint: 'Удерживайте кнопку до заполнения' },
    asteroids: { name: 'Турель',       hint: 'Сбейте все астероиды кликами' },
    simon:     { name: 'Коды',         hint: 'Повторите последовательность' },
    cleaning:  { name: 'Уборка вентиляции', hint: 'Кликните все пятна грязи в решётке' },
    lights:    { name: 'Электрощит',   hint: 'Щёлкните реле в порядке 1 → 2 → 3 → 4' },
  };

  const TIPS = [
    'Саботажники могут перемещаться по вентиляции — следите за решётками.',
    'При сбое освещения видимость падает до узкого конуса. Двигайтесь парами.',
    'Реактор взорвётся, если не удержать обе панели одновременно.',
    'Задания видны только вам. Прогресс команды — в левом верхнем углу.',
    'Саботажник видит других саботажников. Экипаж — нет.',
    'Отчёт о трупе включает собрание. Не отчитывайтесь на глазах у всех.',
    'Голосование решает большинство. Пропуск — тоже вариант.',
    'Если все задания выполнены, экипаж побеждает даже без голосования.',
  ];

  const QUOTES = {
    killCrew: ['{killer} устранил {victim}', 'Экипаж потерял {victim}', '{victim} отправился в вакуум'],
    ejected: ['{name} выброшен в открытый космос', 'Экипаж проголосовал против {name}'],
    noEject: ['Голосование не дало результата', 'Экипаж решил никого не выбрасывать'],
    vent: ['Шум из вентиляции...', 'Что-то шевельнулось в решётке'],
  };

  VP.data = { COLORS, BOT_NAMES, ROLE, ROLE_INFO, GHOST_RULES, RANKS, rankName, BALANCE, SABOTAGES, TASK_META, TIPS, QUOTES };
})(typeof window !== 'undefined' ? window : globalThis);
