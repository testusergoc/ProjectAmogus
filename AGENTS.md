# AGENTS.md

## Что в репозитории

Четыре независимых проекта без npm-зависимостей:

- **VOID PROTOCOL** — Among Us-подобная игра: `src/`, `public/`, `server/`, `tools/forge*`.
- **AMOGUS: Cosmic Protocol** — отдельный Canvas-шутер: `index.html`, `style.css`, `game.js`.
- **DEEP SIGNAL // ECHO-9** — одиночная игра про настройку сигналов: `deep-signal/` (ядро `core.js`, клиент `game.js`).
- **ORBITAL DRIFT // HELIOS RING** — гравитационный слалом со стыковкой: `orbital-drift/` (ядро `core.js`, клиент `game.js`).

## Команды

```bash
node --test tests/*.test.js          # полный набор тестов (включая deep-signal и orbital-drift)
PORT=8080 node server/index.js       # VOID PROTOCOL → http://localhost:8080
node tools/forge-web.js              # панель ИИ-фабрики → http://localhost:8090
node tools/forgeforge.js "задача"    # CLI-конвейер агентов
node tools/forgeforge.js --providers # доступные LLM-провайдеры
```

Синтаксис всех модулей: `node --check <file>` (в CI проверяются `src public/js server tools tests deep-signal orbital-drift`).

## Архитектура VOID PROTOCOL

- `src/core/util.js` — математика, ГПСЧ, геометрия.
- `src/world/ship.js` — карта, комнаты, коллизии, видимость.
- `src/world/nav.js` — сетка проходимости + A*.
- `src/game/data.js` — цвета, роли, баланс.
- `src/game/minigames.js` — мини-игры без DOM.
- `src/game/match.js` — детерминированное ядро матча, боты, саботаж, собрания.
- `src/game/serialize.js` — снапшоты с учётом зрителя.
- `public/js/` — клиент: `main.js` (цикл/сеть), `hud.js`, `render.js`, `input.js`, `net.js`, `audio.js`.
- `server/` — HTTP, самописный WebSocket, комнаты и авторитетный тик.

Все модули `src/` — UMD/IIFE, экспортируют в `window.VP` / `globalThis.VP`.

## Инварианты

- Онлайн: сервер авторитетен, клиент отправляет только intents; снапшоты рассылаются 30 Гц.
- Роли, вентиляция, убийца и сырые голоса не должны попадать в снапшоты и события чужим клиентам. В собрании клиент получает только `tally`, `votedCount` и свой `myVote`.
- Мёртвые игроки не пишут в общий чат и чат собрания и не чинят саботаж/не выполняют задания: действия проверяют `alive`.
- Онлайн-ресинк: при обрыве сервер держит место 30 с (`RESUME_GRACE_MS`), клиент присылает `{type:'resume', token}`; сессия пересаживается на новый сокет, старый закрывается. `gameStart.resumed=true` не показывает карточку роли повторно.
- WebSocket: клиентские фреймы обязаны быть маскированы, control-фреймы — не больше 125 байт и не фрагментированы, суммарный fragmented message ограничен `MAX_MESSAGE`.
- При разрешении голосования живые игроки без голоса получают `skip`; иначе меньшинство изгоняет при молчании большинства.
- Имена игроков очищаются на сервере (`cleanName`) и экранируются при выводе в HTML; не вставлять `p.name` в `innerHTML` без `escapeHtml`.
- Meeting-снапшот содержит `youId` и `youAlive`; HUD восстанавливает `myVote` и не даёт мёртвому голосовать/писать в чат собрания.
- `buildSnapshot` отдаёт `result` (`winner`/`reason`); экран итогов без `gameOver` восстанавливается по нему, а `reveal` уходит до `gameOver`.
- `tickRoom` в `server/rooms.js` тоже кладёт `result` в живой снапшот; иначе `showEndFromSnap` не сработает.
- Победа по заданиям считается только по живым членам экипажа: `countTasksDone`/`countTasksTotal` не учитывают мёртвых и саботажников.
- `startRoom` переназначает роли своим RNG мимо `assignRoles`: инвариант «1..n-1 саботажников» нужно держать и там, иначе комната из одного человека получает роль импостера.
- Лимит саботажников один для настроек и `startRoom` (`maxImpostors`); при изменении ботов существующий выбор пересчитывается.
- `completeTask` проверяет `STATE.PLAY` и дистанцию в ядре; сервер использует тот же радиус и отправляет `taskAccepted` только при `res.ok`.
- Починка саботажа в ядре тоже проверяет `STATE.PLAY` и дистанцию: `fixLights`, `enterO2`, `solveO2`, `setReactorPad`.
- Онлайн-клиенту не нужен `seed`: роли и задания назначает сервер.
- Новые события ядра нужно и обработать в `handleEvent` (`server/rooms.js`), и добавить case в `processOnlineEvents` (`public/js/main.js`), иначе они потеряются.
- `meeting` передаётся в снапшоте; клиент показывает его через `showOnlineMeeting`.
- `tryMove` скользит по одной оси: при блокировке одной координаты вторая не должна применяться.
- Локальная игра должна выставлять `ui.localId`, иначе UI не знает своего игрока.
- Входящий ввод санитизируется на сервере: `finiteIn`/`cleanAxis` отбрасывают `Infinity`/`NaN` (у `Number(x) || 0` Infinity остаётся Infinity), `mx/my/faceX/faceY` зажаты в `[-1, 1]`.
- `renderer.resize()` вызывается и по `resize`/`orientationchange` (с дебаунсом 80/150 мс), а не только в `boot()`; `quality` пересчитывается внутри `resize()`.
- `VP.net.close()` отменяет таймер переподключения и очищает очередь `pending`; `disconnected` в `main.js` сбрасывает онлайн-режим до меню, потому что сервер уже убрал клиента из комнаты.
- Временные кадры `requestAnimationFrame` в клиенте должны отменяться при закрытии оверлея (`cancelAnimationFrame` + снятие слушателей); иначе цикл планирует сам себя до перезагрузки вкладки.
- `tickRoom(room, now)` догоняет отставание реального времени: до `MAX_CATCHUP_STEPS` шагов ядра, а пауза больше `MAX_LAG_SECONDS` честно сдвигает `match.time`/`roundTimer`. План считается до перезаписи `room.lastTickAt`.
- История чата — скользящее окно `CHAT_WINDOW` (30 строк) и токен-бакет на клиента; без них цикл `send({type:'chat'})` съедает память комнаты.

## Тесты

`tests/rooms.test.js` проверяет серверный старт комнаты и приватность событий. Клиентский цикл браузера юнит-тестами не покрыт — при правках `public/js/main.js` нужна ручная проверка в браузере.
