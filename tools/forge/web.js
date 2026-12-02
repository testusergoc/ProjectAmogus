/* ============================================================
 *  forge/web.js
 *  Веб-панель «VOID FORGE»: живые ИИ-агенты, которые пишут код.
 *
 *  Панель принимает задачу, запускает конвейер
 *  (Архитектор → Кодер → Ревьюер → Починщик → Тесты → Летописец),
 *  показывает план, журнал, диффы в реальном времени через SSE,
 *  даёт применить патч (commit/push) или откатить.
 *
 *  Запуск:  node tools/forge-web.js   →  http://localhost:8090
 *  Переменные: FORGE_PORT, FORGE_PROVIDER, FORGE_MODEL, FORGE_TOKEN
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const pipeline = require('./pipeline');
const providersMod = require('./providers');
const llm = require('./llm');
const { Sandbox } = require('./sandbox');

const ROOT = process.env.FORGE_ROOT ? path.resolve(process.env.FORGE_ROOT) : path.join(__dirname, '..', '..');
const PORT = Number(process.env.FORGE_PORT) || 8090;
const PUBLIC = path.join(__dirname, 'web');
const MAX_BODY = 200 * 1024;
const AUTH_TOKEN = process.env.FORGE_TOKEN || '';

/* =========================================================
 *  Задания и журнал
 * ========================================================= */
const jobs = new Map();
let jobSeq = 1;
let activeJobId = null;

class Emitter {
  constructor() { this.listeners = new Set(); this.log = []; }
  send(obj) {
    const ev = Object.assign({ at: Date.now() }, obj);
    this.log.push(ev);
    if (this.log.length > 5000) this.log.splice(0, 1500);
    for (const fn of this.listeners) { try { fn(ev); } catch (e) { /* ok */ } }
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}

function createJob(task, opts) {
  const job = {
    id: 'job-' + (jobSeq++),
    task,
    opts: opts || {},
    status: 'queued',
    createdAt: Date.now(),
    events: new Emitter(),
    result: null,
    error: null,
    pendingWrite: null,
    cancelled: false,
  };
  jobs.set(job.id, job);
  return job;
}

async function runJob(job) {
  activeJobId = job.id;
  job.status = 'running';
  const onEvent = (ev) => {
    if (job.cancelled) return;
    job.events.send(ev);
    if (ev.type === 'done') job.status = ev.data && ev.data.ok ? 'done' : 'done-with-issues';
  };
  try {
    job.result = await pipeline.run({
      root: ROOT,
      task: job.task,
      provider: job.opts.provider,
      model: job.opts.model,
      dryRun: !!job.opts.dryRun,
      keepOnFail: true,
      onEvent,
      onWrite: (rel, content) => confirmWrite(job, rel, content),
    });
    if (job.status === 'running') job.status = 'done';
  } catch (err) {
    job.error = err.message;
    job.status = 'failed';
    job.events.send({ type: 'error', message: err.message });
  } finally {
    activeJobId = null;
    job.events.send({ type: 'finished', status: job.status });
  }
}

/** Запись файла: спрашиваем подтверждение (если не autoApply). */
function confirmWrite(job, rel, content) {
  if (job.opts.autoApply) return Promise.resolve();
  job.events.send({ type: 'writeRequest', path: rel, preview: content.slice(0, 3000), bytes: Buffer.byteLength(content) });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (job.pendingWrite && job.pendingWrite.rel === rel) {
        job.pendingWrite = null;
        job.events.send({ type: 'writeDecision', path: rel, approved: false, by: 'таймаут 5 мин' });
        resolve(); // не валим конвейер: файл просто не запишется
      }
    }, 5 * 60 * 1000);
    timer.unref();
    job.pendingWrite = { rel, resolve, reject, timer };
  });
}

function decideWrite(job, approved) {
  if (!job.pendingWrite) return false;
  const pw = job.pendingWrite;
  clearTimeout(pw.timer);
  job.pendingWrite = null;
  job.events.send({ type: 'writeDecision', path: pw.rel, approved: !!approved });
  if (approved) pw.resolve();
  else pw.reject(new Error('запись отклонена пользователем'));
  return true;
}

function publicJob(job) {
  return {
    id: job.id,
    task: job.task,
    status: job.status,
    createdAt: job.createdAt,
    error: job.error,
    hasPendingWrite: !!job.pendingWrite,
    staged: job.result ? job.result.staged : null,
    chronicle: job.result ? job.result.chronicle : null,
    ctx: job.result ? job.result.ctx : null,
    plan: job.result ? job.result.plan : null,
    diff: job.result ? job.result.diff : null,
  };
}

/* =========================================================
 *  HTTP-помощники
 * ========================================================= */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Слишком большое тело запроса')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('Некорректный JSON')); }
    });
    req.on('error', reject);
  });
}

function authed(req) {
  if (!AUTH_TOKEN) return true;
  const h = req.headers['x-forge-token'] || (req.url && req.url.includes('token=' + AUTH_TOKEN) ? AUTH_TOKEN : '');
  return h === AUTH_TOKEN;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const abs = path.resolve(PUBLIC, rel);
  const publicPrefix = PUBLIC.endsWith(path.sep) ? PUBLIC : PUBLIC + path.sep;
  if (abs !== PUBLIC && !abs.startsWith(publicPrefix)) { res.writeHead(403); res.end('403'); return; }
  fs.readFile(abs, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 — файл не найден'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

/* =========================================================
 *  Git
 * ========================================================= */
function runCmd(cmd, args) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { cwd: ROOT });
    let out = '', err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
  });
}

async function gitCommit(message, push, branch) {
  const status = await runCmd('git', ['status', '--porcelain']);
  if (!status.out) return { ok: false, error: 'Нет изменений для коммита' };
  const add = await runCmd('git', ['add', '-A']);
  if (add.code !== 0) return { ok: false, error: add.err };
  const commit = await runCmd('git', ['commit', '-m', message]);
  if (commit.code !== 0) return { ok: false, error: commit.err || commit.out };
  const branchName = (await runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).out;
  const result = { ok: true, branch: branchName, commit: commit.out.split('\n')[0] };
  if (push) {
    const target = branch || branchName;
    const p = await runCmd('git', ['push', 'origin', 'HEAD:' + target]);
    result.pushed = p.code === 0;
    result.pushOutput = p.code === 0 ? (p.out || 'ok') : p.err;
  }
  return result;
}

async function gitRevert(paths) {
  if (!paths || !paths.length) return { ok: false, error: 'Не указаны файлы' };
  const r = await runCmd('git', ['checkout', '--'].concat(paths));
  return { ok: r.code === 0, output: r.code === 0 ? 'Изменения отменены' : r.err };
}

/* =========================================================
 *  SSE-поток событий задачи
 * ========================================================= */
const sseClients = new Set();

function handleStream(req, res, url) {
  const jobId = url.searchParams.get('job');
  const job = jobs.get(jobId);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': подключено\n\n');

  const from = Number(url.searchParams.get('from') || 0);
  if (job) {
    for (const ev of job.events.log.slice(from)) res.write('data: ' + JSON.stringify(ev) + '\n\n');
  } else {
    res.write('data: ' + JSON.stringify({ type: 'notice', message: 'Задача не найдена' }) + '\n\n');
  }

  const onEv = (ev) => { try { res.write('data: ' + JSON.stringify(ev) + '\n\n'); } catch (e) { /* ok */ } };
  const unsub = job ? job.events.on(onEv) : null;
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* ok */ } }, 15000);
  sseClients.add(res);

  req.on('close', () => {
    clearInterval(ping);
    if (unsub) unsub();
    sseClients.delete(res);
  });
}

/* =========================================================
 *  Роутер
 * ========================================================= */
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);

  if (p === '/api/stream') return handleStream(req, res, url);

  if (p.startsWith('/api/') && !authed(req)) return json(res, 401, { ok: false, error: 'Нужен токен FORGE_TOKEN' });

  if (p === '/api/status') {
    return json(res, 200, {
      ok: true,
      active: activeJobId,
      defaultProvider: providersMod.pick({}).id,
      jobs: Array.from(jobs.values()).slice(-30).map(publicJob),
      providers: Object.values(providersMod.PROVIDERS).map((x) => ({
        id: x.id, label: x.label, free: x.free, models: x.models, note: x.note, ready: !!(x.free || x.apiKey()),
      })),
    });
  }

  if (p === '/api/probe' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const r = await llm.probe(body.provider || undefined, { timeoutMs: 25000 });
      return json(res, 200, { ok: true, probe: r });
    } catch (err) {
      return json(res, 200, { ok: false, error: err.message });
    }
  }

  if (p === '/api/run' && req.method === 'POST') {
    const body = await readBody(req);
    const task = String(body.task || '').trim();
    if (task.length < 8) return json(res, 400, { ok: false, error: 'Опишите задачу подробнее (минимум 8 символов).' });
    if (activeJobId) return json(res, 409, { ok: false, error: 'Уже выполняется ' + activeJobId + '. Дождитесь завершения.' });
    const job = createJob(task, {
      provider: body.provider || undefined,
      model: body.model || undefined,
      dryRun: !!body.dryRun,
      autoApply: !!body.autoApply,
    });
    runJob(job).catch(() => { /* уже обработано внутри */ });
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  const mJob = /^\/api\/jobs\/([\w-]+)$/.exec(p);
  if (mJob && req.method === 'GET') {
    const job = jobs.get(mJob[1]);
    if (!job) return json(res, 404, { ok: false, error: 'Задача не найдена' });
    return json(res, 200, { ok: true, job: publicJob(job) });
  }

  if (p === '/api/approve' && req.method === 'POST') {
    const body = await readBody(req);
    const job = jobs.get(body.jobId);
    if (!job) return json(res, 404, { ok: false, error: 'Задача не найдена' });
    return json(res, 200, { ok: decideWrite(job, !!body.approved) });
  }

  if (p === '/api/cancel' && req.method === 'POST') {
    const body = await readBody(req);
    const job = jobs.get(body.jobId);
    if (!job) return json(res, 404, { ok: false, error: 'Задача не найдена' });
    job.cancelled = true;
    if (job.pendingWrite) decideWrite(job, false);
    job.events.send({ type: 'cancelled', message: 'Задача отменена' });
    return json(res, 200, { ok: true });
  }

  if (p === '/api/commit' && req.method === 'POST') {
    const body = await readBody(req);
    const message = String(body.message || '').trim();
    if (!message) return json(res, 400, { ok: false, error: 'Нужен текст коммита' });
    const out = await gitCommit(message, !!body.push, String(body.branch || ''));
    return json(res, 200, out);
  }

  if (p === '/api/revert' && req.method === 'POST') {
    const body = await readBody(req);
    const job = jobs.get(body.jobId);
    if (!job || !job.result) return json(res, 400, { ok: false, error: 'Нет результата для отката' });
    const out = await gitRevert(job.result.staged.map((s) => s.path));
    return json(res, 200, out);
  }

  if (p === '/api/files') {
    const sandbox = new Sandbox(ROOT);
    return json(res, 200, { ok: true, files: sandbox.list(url.searchParams.get('dir') || null).slice(0, 400) });
  }

  if (p === '/api/file') {
    const sandbox = new Sandbox(ROOT);
    try {
      return json(res, 200, { ok: true, path: url.searchParams.get('path'), content: sandbox.read(url.searchParams.get('path'), { force: true }).slice(0, 200000) });
    } catch (err) {
      return json(res, 400, { ok: false, error: err.message });
    }
  }

  if (p.startsWith('/api/')) return json(res, 404, { ok: false, error: 'Неизвестный маршрут' });
  return serveStatic(res, p);
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    try { json(res, 500, { ok: false, error: err.message }); } catch (e) { /* ok */ }
  });
});

/* =========================================================
 *  Запуск
 * ========================================================= */
server.listen(PORT, '0.0.0.0', () => {
  const line = '═'.repeat(52);
  console.log('');
  console.log('  ╔' + line + '╗');
  console.log('  ║  VOID FORGE · ИИ-разработчики проекта' + ' '.repeat(15) + '║');
  console.log('  ║  http://localhost:' + String(PORT).padEnd(34) + '║');
  console.log('  ╚' + line + '╝');
  console.log('');
  if (AUTH_TOKEN) console.log('  Токен доступа включён (FORGE_TOKEN). Откройте: /?token=' + AUTH_TOKEN);
  console.log('  Бесплатно без ключа: pollinations / Qwen-Coder.');
  console.log('  Локально без интернета: --provider ollama (qwen2.5-coder).');
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('Порт ' + PORT + ' занят. Задайте FORGE_PORT=8091');
    process.exit(1);
  }
  throw err;
});

module.exports = { server, jobs };
