/* ============================================================
 *  forge/sandbox.js
 *  Безопасный доступ агентов к репозиторию:
 *   - только внутри корня проекта, без выхода через ../
 *   - чёрный список (.git, node_modules, бинарники)
 *   - лимит на размер файла
 *   - операции: read / list / write / search / diff / apply / rollback
 * ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_FILE_BYTES = 512 * 1024;
const MAX_LIST = 400;

const BLOCKED_DIRS = ['.git', 'node_modules', '.cache', '.npm', 'dist', 'build', 'coverage'];
const BLOCKED_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf',
  '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.pdf', '.zip', '.gz', '.tar', '.exe', '.bin',
]);
const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.json', '.html', '.htm', '.css', '.md',
  '.txt', '.yml', '.yaml', '.svg', '.xml', '.sh', '.bat', '.ps1', '.py', '.toml', '.ini',
]);

class Sandbox {
  constructor(rootDir, opts) {
    this.root = path.resolve(rootDir || process.cwd());
    this.opts = opts || {};
    this.allowBlocked = !!this.opts.allowBlocked;
    this.onWrite = this.opts.onWrite || null; // async (rel, content) => void, вызывается ДО записи
    this.staged = new Map(); // relPath -> {before, after, meta}
  }

  /** Абсолютный путь только внутри корня. */
  resolve(rel) {
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) throw new Error('Пустой путь');
    if (clean.split('/').some((seg) => seg === '..')) throw new Error('Выход за пределы проекта запрещён: ' + rel);
    const abs = path.resolve(this.root, clean);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
      throw new Error('Путь вне проекта: ' + rel);
    }
    const relNorm = path.relative(this.root, abs).replace(/\\/g, '/');
    const segs = relNorm.split('/');
    if (!this.allowBlocked) {
      for (const s of segs) if (BLOCKED_DIRS.includes(s)) throw new Error('Запрещённая папка: ' + s);
      const ext = path.extname(relNorm).toLowerCase();
      if (BLOCKED_EXT.has(ext)) throw new Error('Бинарный/запрещённый тип файла: ' + ext);
    }
    return { abs, rel: relNorm };
  }

  exists(rel) {
    try { return fs.existsSync(this.resolve(rel).abs); } catch (e) { return false; }
  }

  read(rel, opts) {
    const { abs, rel: r } = this.resolve(rel);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error('Не файл: ' + r);
    if (st.size > MAX_FILE_BYTES && !(opts && opts.force)) {
      throw new Error('Файл слишком большой (' + Math.round(st.size / 1024) + ' КБ): ' + r);
    }
    return fs.readFileSync(abs, 'utf8');
  }

  /** Дерево файлов (с уважением к .gitignore-подобному списку). */
  list(dir, opts) {
    const start = dir ? this.resolve(dir).abs : this.root;
    const out = [];
    const walk = (d) => {
      if (out.length >= MAX_LIST) return;
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
      for (const e of entries) {
        if (out.length >= MAX_LIST) return;
        if (BLOCKED_DIRS.includes(e.name) && !this.allowBlocked) continue;
        if (e.name === '.DS_Store') continue;
        const full = path.join(d, e.name);
        const rel = path.relative(this.root, full).replace(/\\/g, '/');
        if (e.isDirectory()) {
          out.push({ type: 'dir', path: rel + '/' });
          walk(full);
        } else {
          if (BLOCKED_EXT.has(path.extname(e.name).toLowerCase())) continue;
          let size = 0;
          try { size = fs.statSync(full).size; } catch (err) { /* skip */ }
          out.push({ type: 'file', path: rel, size });
        }
      }
    };
    walk(start);
    return out;
  }

  /** Полнотекстовый поиск. */
  search(query, opts) {
    opts = opts || {};
    const needle = String(query || '').toLowerCase();
    if (!needle) return [];
    const maxHits = opts.maxHits || 40;
    const hits = [];
    const files = this.list(opts.dir || null).filter((f) => f.type === 'file' && TEXT_EXT.has(path.extname(f.path).toLowerCase()));
    for (const f of files) {
      if (hits.length >= maxHits) break;
      if (f.size > 220 * 1024) continue;
      let text;
      try { text = this.read(f.path); } catch (e) { continue; }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(needle)) {
          hits.push({ path: f.path, line: i + 1, text: lines[i].slice(0, 220) });
          if (hits.length >= maxHits) break;
        }
      }
    }
    return hits;
  }

  /** Записывает файл и запоминает «до» для отката. Может быть асинхронным через onWrite. */
  write(rel, content) {
    const { abs, rel: r } = this.resolve(rel);
    const before = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    const rec = this.staged.get(r) || { before, after: content, meta: {} };
    rec.after = content;
    this.staged.set(r, rec);
    const info = { path: r, bytes: Buffer.byteLength(content), created: before === null };
    if (this.onWrite) {
      const self = this;
      return Promise.resolve(this.onWrite(r, content)).then(
        () => {
          rec.confirmed = true;
          self._flush(r, abs, content);
          return info;
        },
        (err) => {
          // Запись отклонена — убираем файл из staged, чтобы он не попал в дифф.
          if (self.staged.get(r) === rec) self.staged.delete(r);
          throw err;
        }
      );
    }
    this._flush(r, abs, content);
    return info;
  }

  _flush(r, abs, content) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }

  /** Патч-стиль: замена блока по точному совпадению. */
  replace(rel, oldText, newText) {
    const before = this.read(rel);
    const idx = before.indexOf(oldText);
    if (idx === -1) throw new Error('Фрагмент не найден в ' + rel + ' (модель ошиблась в контексте)');
    if (before.indexOf(oldText, idx + 1) !== -1) throw new Error('Фрагмент встречается несколько раз в ' + rel + ' — нужна уникальная правка');
    const after = before.slice(0, idx) + newText + before.slice(idx + oldText.length);
    return this.write(rel, after);
  }

  /** Дифф в формате, который можно показать человеку. */
  diff(rel) {
    const rec = this.staged.get(rel);
    if (!rec) return '';
    return makeUnifiedDiff(rec.before == null ? '' : rec.before, rec.after, rel);
  }

  diffAll() {
    const parts = [];
    for (const rel of this.staged.keys()) parts.push(this.diff(rel));
    return parts.join('\n');
  }

  listStaged() {
    return Array.from(this.staged.entries()).map(([p, r]) => ({
      path: p,
      created: r.before === null,
      added: countLines(r.after) - countLines(r.before || ''),
    }));
  }

  /** Снимок состояния перед шагом (для точного отката именно шага). */
  checkpoint() {
    return {
      staged: new Map(Array.from(this.staged.entries()).map(([k, v]) => [k, {
        before: v.before, after: v.after, meta: Object.assign({}, v.meta), confirmed: v.confirmed,
      }])),
    };
  }

  /**
   * Возврат к чекпоинту:
   *  - файлы, изменённые только в этом шаге, откатываются к своему «до»
   *    (новые — удаляются);
   *  - файлы, существовавшие до шага, возвращаются к версии чекпоинта.
   */
  restoreCheckpoint(cp) {
    for (const [rel, rec] of this.staged.entries()) {
      try {
        const abs = this.resolve(rel).abs;
        if (cp.staged.has(rel)) {
          fs.writeFileSync(abs, cp.staged.get(rel).after, 'utf8');
        } else if (rec.before === null) {
          if (fs.existsSync(abs)) fs.unlinkSync(abs);
        } else {
          fs.writeFileSync(abs, rec.before, 'utf8');
        }
      } catch (e) { /* файл мог быть уже удалён */ }
    }
    this.staged = new Map(cp.staged);
  }

  /** Откат всех изменений (агент не справился). */
  rollback() {
    const undone = [];
    for (const [rel, rec] of this.staged.entries()) {
      if (rec.confirmed === false) { undone.push(rel); continue; }
      const { abs } = this.resolve(rel);
      if (rec.before === null) {
        try { fs.unlinkSync(abs); } catch (e) { /* ok */ }
      } else {
        fs.writeFileSync(abs, rec.before, 'utf8');
      }
      undone.push(rel);
    }
    this.staged.clear();
    return undone;
  }

  /** Подтверждение (после успешных тестов изменения остаются на диске). */
  commit() {
    const list = this.listStaged();
    this.staged.clear();
    return list;
  }
}

function countLines(s) { return s ? s.split('\n').length : 0; }

/** Простой построчный unified diff (контекст 2 строки). */
function makeUnifiedDiff(before, after, file, context) {
  const ctx = context == null ? 2 : context;
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length, m = b.length;
  const ops = [];
  // LCS через динамику (файлы у нас небольшие)
  const limit = 2200;
  if (n <= limit && m <= limit) {
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { ops.push({ t: ' ', line: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', line: a[i] }); i++; }
      else { ops.push({ t: '+', line: b[j] }); j++; }
    }
    while (i < n) ops.push({ t: '-', line: a[i++] });
    while (j < m) ops.push({ t: '+', line: b[j++] });
  } else {
    // Огромные файлы — показываем «весь файл заменён»
    for (const l of a) ops.push({ t: '-', line: l });
    for (const l of b) ops.push({ t: '+', line: l });
  }

  // Сворачиваем неизменённые участки
  const out = ['--- a/' + file, '+++ b/' + file];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].t === ' ') { k++; continue; }
    const start = Math.max(0, k - ctx);
    let end = k;
    while (end < ops.length) {
      if (ops[end].t !== ' ') { end++; continue; }
      // сколько подряд unchanged
      let run = 0;
      while (end + run < ops.length && ops[end + run].t === ' ') run++;
      if (run > ctx * 2) { end += ctx; break; }
      end += run;
    }
    const chunk = ops.slice(start, Math.min(end, ops.length));
    out.push('@@ -' + start + ' +' + start + ' @@');
    for (const op of chunk) out.push(op.t + op.line);
    k = end;
  }
  return out.join('\n');
}

module.exports = { Sandbox, makeUnifiedDiff };
