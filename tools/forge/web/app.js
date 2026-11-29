/* VOID FORGE — клиент панели: SSE-журнал, план, дифф, подтверждения. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const state = { jobId: null, es: null, from: 0, provider: null, commitJob: null };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const time = (ts) => new Date(ts || Date.now()).toLocaleTimeString('ru-RU', { hour12: false });

  /* ---------- журнал ---------- */
  function logLine(html, cls) {
    const box = $('log');
    const ev = document.createElement('div');
    ev.className = 'ev';
    ev.innerHTML = `<span class="t">${time()}</span><span class="m ${cls || ''}">${html}</span>`;
    box.appendChild(ev);
    box.scrollTop = box.scrollHeight;
    while (box.children.length > 900) box.firstChild.remove();
  }

  function agentRow(id, status, text) {
    const li = document.querySelector(`.agents li[data-a="${id}"]`);
    if (!li) return;
    li.classList.remove('active', 'done', 'fail');
    if (status) li.classList.add(status);
    li.querySelector('i').textContent = text || '';
  }

  function welcome() {
    $('log').innerHTML = `<div class="welcome">
      <b>VOID FORGE</b> — команда ИИ-агентов пишет код этого проекта.<br>
      Опишите задачу слева и нажмите <b>ЗАПУСТИТЬ АГЕНТОВ</b>.<br><br>
      Как это работает: <b>Архитектор</b> строит план → <b>Кодер</b> пишет файлы →
      <b>Ревьюер</b> ищет баги → <b>Починщик</b> исправляет → прогоняются <b>тесты</b> →
      <b>Летописец</b> пишет текст коммита.<br>
      Каждую запись файла можно разрешить или отклонить. Модель по умолчанию —
      бесплатная (Qwen-Coder через Pollinations), также доступна локальная Ollama.
    </div>`;
  }

  /* ---------- события конвейера ---------- */
  function onEvent(ev) {
    const t = time(ev.at);
    switch (ev.type) {
      case 'start': logLine('🚀 ' + esc(ev.message)); break;
      case 'context': logLine(esc(ev.message), 'dim'); break;
      case 'agentStart':
        agentRow(ev.agent, 'active', '');
        logLine(`<span class="agent">${ev.emoji || ''} ${esc(ev.name)}</span> <span class="dim">${esc(ev.message || '')}</span>`);
        break;
      case 'agentDone':
        agentRow(ev.agent, 'done', '');
        logLine(`<span class="dim">   ${ev.ms ? (ev.ms / 1000).toFixed(1) + ' c · ' : ''}${esc(ev.model || '')}</span>`);
        break;
      case 'plan': renderPlan(ev.data); logLine(`📋 План: ${(ev.data.steps || []).length} шаг(ов). Вкладка «ПЛАН».`, 'ok'); break;
      case 'stepStart':
        logLine(`<span class="step">▸ Шаг ${ev.index}/${ev.total} — ${esc(ev.message)}</span>`);
        break;
      case 'applied':
        if (ev.message) logLine('✓ ' + esc(ev.message), 'ok');
        if (ev.data) for (const a of ev.data) logLine(`   ${a.op === 'write' ? 'запись' : 'правка'} ${esc(a.path)}${a.error ? ' — ошибка: ' + esc(a.error) : ''}`, a.error ? 'warn' : 'dim');
        break;
      case 'review': logLine('🔍 Ревью: ' + esc(ev.message), 'warn'); break;
      case 'tests':
        agentRow('tests', ev.ok ? 'done' : 'fail', '');
        logLine((ev.ok ? '✓ ' : '✗ ') + 'Тесты: ' + esc(ev.message || ''), ev.ok ? 'ok' : 'bad');
        break;
      case 'warn': logLine('⚠ ' + esc(ev.message), 'warn'); break;
      case 'error': logLine('✗ ' + esc(ev.message), 'bad'); break;
      case 'stepFail': logLine('✗ ' + esc(ev.message), 'bad'); break;
      case 'writeRequest':
        showAsk(ev);
        logLine(`💾 Агент просит записать <code>${esc(ev.path)}</code> (${Math.ceil(ev.bytes / 1024)} КБ) — подтвердите ниже.`, 'warn');
        break;
      case 'writeDecision':
        $('ask').classList.add('hidden');
        logLine((ev.approved ? '✓ запись разрешена: ' : '✗ запись отклонена: ') + esc(ev.path), ev.approved ? 'ok' : 'bad');
        break;
      case 'chronicle':
        if (ev.data) {
          $('commitMsg').value = (ev.data.commitTitle || '') + (ev.data.commitBody ? '\n\n' + ev.data.commitBody : '');
          logLine('📜 Текст коммита готов (кнопка «ЗАКОММИТИТЬ»).', 'ok');
        }
        break;
      case 'done':
        if (ev.data) {
          renderDiff(ev.data.diff, ev.data.staged);
          const ctx = ev.data.ctx || {};
          $('stats').textContent = `${ctx.provider || ''} ${ctx.model || ''} · ${ctx.calls || 0} вызовов · ~${ctx.tokens || 0} ток.`;
          for (const id of ['architect', 'coder', 'reviewer', 'explainer']) agentRow(id, 'done', '');
        }
        logLine(ev.data && ev.data.ok ? '✔ Готово. Проверьте дифф и закоммитьте.' : 'Готово частично — смотрите журнал.', ev.data && ev.data.ok ? 'ok' : 'warn');
        break;
      case 'finished':
        setRunning(false);
        if (ev.status === 'failed') $('status').className = 'status err', $('status').textContent = 'ошибка';
        break;
      case 'cancelled': logLine('⏹ Задача отменена', 'warn'); setRunning(false); break;
      default:
        if (ev.message) logLine(esc(ev.message), 'dim');
    }
  }

  /* ---------- подтверждение записи ---------- */
  let currentAsk = null;
  function showAsk(ev) {
    currentAsk = ev;
    $('ask').classList.remove('hidden');
    $('askPath').textContent = ev.path;
    $('askBytes').textContent = Math.ceil(ev.bytes / 1024) + ' КБ';
    $('askPreview').textContent = ev.preview || '';
  }
  async function decide(approved) {
    if (!state.jobId) return;
    await fetch('/api/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: state.jobId, approved }),
    });
    $('ask').classList.add('hidden');
    currentAsk = null;
  }
  $('askYes').onclick = () => decide(true);
  $('askNo').onclick = () => decide(false);
  $('askAll').onclick = () => { $('autoApply').checked = true; decide(true); };

  /* ---------- план ---------- */
  function renderPlan(plan) {
    const box = $('planBody');
    box.innerHTML = '';
    if (!plan) { box.innerHTML = '<div class="empty">Плана пока нет</div>'; return; }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<span>Понимание: ${esc(plan.understanding || '—')}</span>`;
    box.appendChild(meta);
    (plan.risks || []).forEach((r) => {
      const d = document.createElement('div');
      d.className = 'risk';
      d.textContent = '⚠ ' + r;
      box.appendChild(d);
    });
    (plan.steps || []).forEach((s, i) => {
      const d = document.createElement('div');
      d.className = 'step';
      d.innerHTML = `<h4>${i + 1}. ${esc(s.title)}</h4>
        <p>${esc(s.detail || '')}</p>
        ${s.files && s.files.length ? `<div class="files">${s.files.map(esc).join('<br>')}</div>` : ''}
        ${s.acceptance ? `<p class="meta">приёмка: ${esc(s.acceptance)}</p>` : ''}`;
      box.appendChild(d);
    });
  }

  /* ---------- дифф ---------- */
  function colorizeDiff(text) {
    return String(text || '').split('\n').map((l) => {
      if (l.startsWith('+++') || l.startsWith('---')) return `<span class="hdr">${esc(l)}</span>`;
      if (l.startsWith('@@')) return `<span class="hunk">${esc(l)}</span>`;
      if (l.startsWith('+')) return `<span class="add">${esc(l)}</span>`;
      if (l.startsWith('-')) return `<span class="del">${esc(l)}</span>`;
      return esc(l);
    }).join('\n');
  }
  function renderDiff(diff, staged) {
    if (diff) $('diffBody').innerHTML = colorizeDiff(diff);
    if (staged) {
      $('diffFiles').textContent = staged.length + ' файл(ов) изменено';
      $('btnCommit').classList.remove('hidden');
      $('btnRevert').classList.remove('hidden');
      if (!$('pane-diff').classList.contains('active')) switchTab('diff');
    }
  }

  /* ---------- вкладки ---------- */
  function switchTab(name) {
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('active', p.id === 'pane-' + name);
  }
  for (const t of document.querySelectorAll('.tab')) t.onclick = () => switchTab(t.dataset.tab);

  /* ---------- запуск ---------- */
  function setRunning(run) {
    $('btnRun').disabled = run;
    $('btnCancel').classList.toggle('hidden', !run);
    $('status').className = 'status' + (run ? ' run' : '');
    $('status').textContent = run ? 'агенты работают…' : 'готов к работе';
    if (!run) for (const li of document.querySelectorAll('.agents li')) li.classList.remove('active');
  }

  async function loadProviders() {
    const r = await fetch('/api/status').then((x) => x.json()).catch(() => null);
    const sel = $('provider');
    sel.innerHTML = '';
    if (!r || !r.providers) { sel.innerHTML = '<option value="">pollinations</option>'; return; }
    for (const p of r.providers) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.label + (p.ready ? '' : ' — нужен ключ');
      if (p.id === r.defaultProvider) o.selected = true;
      sel.appendChild(o);
    }
    loadFiles();
  }

  $('btnRun').onclick = async () => {
    const task = $('task').value.trim();
    if (task.length < 8) { $('status').className = 'status err'; $('status').textContent = 'Опишите задачу подробнее'; return; }
    welcome();
    for (const li of document.querySelectorAll('.agents li')) { li.classList.remove('active', 'done', 'fail'); li.querySelector('i').textContent = ''; }
    $('stats').textContent = '';
    $('btnCommit').classList.add('hidden');
    $('btnRevert').classList.add('hidden');
    setRunning(true);
    const body = {
      task,
      provider: $('provider').value || undefined,
      model: $('model').value.trim() || undefined,
      dryRun: $('dryRun').checked,
      autoApply: $('autoApply').checked,
    };
    const r = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((x) => x.json()).catch((e) => ({ ok: false, error: String(e) }));
    if (!r.ok) {
      $('status').className = 'status err';
      $('status').textContent = r.error || 'Не удалось запустить';
      logLine('✗ ' + esc(r.error || 'ошибка'), 'bad');
      setRunning(false);
      return;
    }
    state.jobId = r.job.id;
    logLine('Задача <code>' + esc(r.job.id) + '</code> создана', 'dim');
    connectStream(r.job.id);
  };

  function connectStream(jobId) {
    if (state.es) state.es.close();
    const es = new EventSource('/api/stream?job=' + encodeURIComponent(jobId));
    state.es = es;
    es.onmessage = (e) => {
      try { onEvent(JSON.parse(e.data)); } catch (err) { /* ok */ }
    };
    es.onerror = () => {
      // Соединение закрылось — подтягиваем итоговое состояние.
      es.close();
      refreshJob(jobId);
    };
  }

  async function refreshJob(jobId) {
    const r = await fetch('/api/jobs/' + jobId).then((x) => x.json()).catch(() => null);
    if (r && r.job) {
      if (r.job.diff) renderDiff(r.job.diff, r.job.staged);
      setRunning(r.job.status === 'running' || r.job.status === 'queued');
    }
  }

  $('btnCancel').onclick = async () => {
    if (!state.jobId) return;
    await fetch('/api/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: state.jobId }) });
  };

  $('btnProbe').onclick = async () => {
    const id = $('provider').value;
    $('status').className = 'status run';
    $('status').textContent = 'проверяю ' + id + '…';
    const r = await fetch('/api/probe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: id }) })
      .then((x) => x.json()).catch((e) => ({ ok: false, error: String(e) }));
    if (r.ok) {
      $('status').className = 'status okc';
      $('status').textContent = '✓ ' + r.probe.provider + ' / ' + r.probe.model + ' · ' + r.probe.ms + ' мс';
      logLine(`✓ Модель отвечает: <b>${esc(r.probe.model)}</b> (${esc(r.probe.provider)}), ${r.probe.ms} мс`, 'ok');
    } else {
      $('status').className = 'status err';
      $('status').textContent = '✗ нет связи';
      logLine('✗ Модель недоступна: ' + esc(r.error || ''), 'bad');
    }
  };

  /* ---------- файлы ---------- */
  async function loadFiles() {
    const r = await fetch('/api/files').then((x) => x.json()).catch(() => null);
    const box = $('files');
    box.innerHTML = '';
    if (!r || !r.ok) { box.innerHTML = '<div class="dir">не удалось загрузить</div>'; return; }
    for (const f of r.files) {
      const d = document.createElement('div');
      if (f.type === 'dir') {
        d.className = 'dir';
        d.textContent = '▸ ' + f.path;
      } else {
        d.textContent = '  ' + f.path;
        d.onclick = () => openFile(f.path);
      }
      box.appendChild(d);
    }
  }

  async function openFile(rel) {
    switchTab('file');
    $('filePath').textContent = rel;
    $('fileBody').textContent = 'загрузка…';
    const r = await fetch('/api/file?path=' + encodeURIComponent(rel)).then((x) => x.json()).catch(() => null);
    $('fileBody').textContent = r && r.ok ? r.content : ('Ошибка: ' + (r && r.error || 'нет ответа'));
  }

  /* ---------- коммит ---------- */
  $('btnCommit').onclick = () => {
    $('commitModal').classList.remove('hidden');
    $('commitOut').textContent = '';
  };
  $('commitCancel').onclick = () => $('commitModal').classList.add('hidden');
  $('commitGo').onclick = async () => {
    const msg = $('commitMsg').value.trim();
    if (!msg) { $('commitOut').textContent = 'Нужен текст коммита'; return; }
    $('commitOut').textContent = 'выполняется…';
    const r = await fetch('/api/commit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, push: $('commitPush').checked, branch: $('commitBranch').value.trim() }),
    }).then((x) => x.json()).catch((e) => ({ ok: false, error: String(e) }));
    $('commitOut').textContent = r.ok
      ? `✓ коммит создан (${r.branch})\n${r.commit}` + (r.pushOutput ? `\n${r.pushOutput}` : '')
      : '✗ ' + (r.error || 'ошибка');
    if (r.ok) logLine('✓ изменения закоммичены: ' + esc(r.commit), 'ok');
    loadFiles();
  };

  $('btnRevert').onclick = async () => {
    if (!state.jobId) return;
    if (!confirm('Откатить изменения этой задачи?')) return;
    const r = await fetch('/api/revert', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId: state.jobId }) })
      .then((x) => x.json()).catch(() => null);
    logLine(r && r.ok ? '↺ ' + esc(r.output || 'откат выполнен') : '✗ откат не удался', r && r.ok ? 'warn' : 'bad');
    $('diffBody').textContent = '';
    $('btnCommit').classList.add('hidden');
    $('btnRevert').classList.add('hidden');
    loadFiles();
  };

  welcome();
  loadProviders();
})();
