/* ============================================================
 *  forge/llm.js
 *  Клиент LLM: OpenAI-совместимый Chat Completions.
 *  Умеет: стримить, переключать модель при сбое, ретраить,
 *  считать токены, работать через прокси песочницы.
 * ============================================================ */
'use strict';

const { pick, PROVIDERS } = require('./providers');

/**
 * Низкоуровневый запрос к /chat/completions.
 * @param {object} opts {provider, model, messages, temperature, maxTokens, json, signal, timeoutMs}
 * @returns {Promise<{text:string, model:string, provider:string, usage:object}>}
 */
async function chat(opts) {
  const provider = opts.provider ? PROVIDERS[opts.provider] || pick({ provider: opts.provider }) : pick(opts);
  const models = opts.model ? [opts.model].concat(provider.models) : provider.models.slice();
  let lastErr = null;

  for (const model of models) {
    try {
      return await request(provider, model, opts);
    } catch (err) {
      lastErr = err;
      // 400/404 — модель не та, пробуем следующую. Прочие — тоже следующую,
      // но сохраняем последнюю ошибку.
    }
  }
  const e = new Error(
    'Не удалось получить ответ ни от одной модели провайдера ' + provider.id + '.\n' +
    'Последняя ошибка: ' + (lastErr && lastErr.message)
  );
  e.cause = lastErr;
  throw e;
}

async function request(provider, model, opts) {
  const url = provider.baseUrl;
  const headers = Object.assign({ 'Content-Type': 'application/json' }, provider.headers());
  const key = provider.apiKey();
  if (key && !headers.Authorization) headers.Authorization = 'Bearer ' + key;

  const body = {
    model,
    messages: opts.messages,
    temperature: opts.temperature == null ? 0.25 : opts.temperature,
    max_tokens: opts.maxTokens || 2200,
    stream: false,
  };
  if (opts.json) body.response_format = { type: 'json_object' };

  const timeoutMs = opts.timeoutMs || 120000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    throw new Error('Сеть недоступна (' + provider.id + '): ' + err.message);
  } finally {
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }

  if (!res.ok) {
    clearTimeout(timer);
    const text = await res.text().catch(() => '');
    throw new Error('HTTP ' + res.status + ' от ' + provider.id + '/' + model + ': ' + text.slice(0, 300));
  }

  let data;
  try {
    data = await res.json();
  } catch (err) {
    clearTimeout(timer);
    throw new Error('Некорректный JSON от ' + provider.id + ': ' + err.message);
  }
  clearTimeout(timer);

  const choice = data.choices && data.choices[0];
  if (!choice) throw new Error('Пустой ответ от ' + provider.id + ': ' + JSON.stringify(data).slice(0, 300));
  let text = choice.message && choice.message.content;
  if (Array.isArray(text)) text = text.map((c) => (typeof c === 'string' ? c : c.text || '')).join('');
  if (!text) throw new Error('Модель вернула пустой текст');

  return {
    text: String(text),
    model: data.model || model,
    provider: provider.id,
    usage: data.usage || null,
  };
}

/**
 * Вытаскивает код из ответа модели:
 *  - блок ```lang ... ``` (первый, если их несколько — по lang)
 *  - или весь текст, если блоков нет
 */
function extractCode(text, lang) {
  const fence = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  const blocks = [];
  let m;
  while ((m = fence.exec(text))) blocks.push({ lang: m[1].toLowerCase(), code: m[2] });
  if (!blocks.length) return clean(text);
  if (lang) {
    const wanted = blocks.find((b) => b.lang === lang || (lang === 'js' && (b.lang === 'javascript' || b.lang === 'node')));
    if (wanted) return clean(wanted.code);
  }
  // Предпочитаем JS/JSON, иначе самый большой блок.
  const pref = blocks.find((b) => ['js', 'javascript', 'json', 'diff', 'python'].includes(b.lang));
  if (pref) return clean(pref.code);
  blocks.sort((a, b) => b.code.length - a.code.length);
  return clean(blocks[0].code);
}

function clean(code) {
  // Убираем нулевые символы и лишние пустые строки по краям.
  return String(code).replace(/\u0000/g, '').replace(/^\n+|\n+$/g, '');
}

/**
 * Вытаскивает JSON из ответа (модели любят добавлять текст вокруг).
 */
function extractJson(text) {
  const trimmed = String(text).trim();
  try { return JSON.parse(trimmed); } catch (e) { /* продолжаем */ }
  const fence = /```(?:json)?\n([\s\S]*?)```/.exec(trimmed);
  if (fence) {
    try { return JSON.parse(fence[1]); } catch (e) { /* продолжаем */ }
  }
  // Ищем первый сбалансированный объект/массив.
  const start = trimmed.search(/[[{]/);
  if (start >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          const slice = trimmed.slice(start, i + 1);
          try { return JSON.parse(slice); } catch (e) { break; }
        }
      }
    }
  }
  throw new Error('Не удалось распарсить JSON из ответа модели:\n' + trimmed.slice(0, 500));
}

/** Проверка доступности провайдера (быстрый пробный запрос). */
async function probe(providerId, opts) {
  const t0 = Date.now();
  const res = await chat({
    provider: providerId,
    messages: [{ role: 'user', content: 'Ответь одним словом: ok' }],
    maxTokens: 16,
    temperature: 0,
    timeoutMs: (opts && opts.timeoutMs) || 20000,
  });
  return { ok: true, provider: res.provider, model: res.model, ms: Date.now() - t0, text: res.text.trim().slice(0, 40) };
}

module.exports = { chat, extractCode, extractJson, probe };
