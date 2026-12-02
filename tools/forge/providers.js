/* ============================================================
 *  forge/providers.js
 *  Реестр «мозгов» для агентов-разработчиков.
 *
 *  Все провайдеры говорят на одном языке — OpenAI Chat Completions,
 *  поэтому код LLM-клиента один, а переключение — строкой конфига.
 *
 *  Бесплатные варианты (по умолчанию):
 *    pollinations — без ключа, https://text.pollinations.ai
 *    ollama       — локально, qwen2.5-coder (нужен Ollama)
 *    groq         — бесплатный тир, ключ бесплатно
 *    gemini       — бесплатный тир Google AI Studio
 *    openrouter   — модели с суффиксом :free
 *    openai       — свой ключ / совместимый прокси
 *    mock         — без сети, для тестов
 * ============================================================ */
'use strict';

const ENV = process.env;

/**
 * Каждый провайдер:
 *  - baseUrl: куда слать POST (полный путь /chat/completions)
 *  - apiKey(): ключ из окружения или локального конфига (может быть null)
 *  - models: порядок предпочтения
 *  - headers(): дополнительные заголовки
 *  - free: работает без платного ключа
 */
const PROVIDERS = {
  /* ---------- бесплатно, без ключа ---------- */
  pollinations: {
    id: 'pollinations',
    label: 'Pollinations (бесплатно, без ключа)',
    free: true,
    baseUrl: ENV.FORGE_BASE_URL || 'https://text.pollinations.ai/openai',
    apiKey: () => ENV.POLLINATIONS_API_KEY || null,
    models: [
      'qwen-coder',
      'openai',
      'openai-fast',
      'mistral',
      'llama',
      'deepseek',
    ],
    headers: () => ({ 'Referer': 'https://github.com/testusergoc/ProjectAmogus' }),
    note: 'Бесплатный прокси к реальным LLM (Qwen-Coder, GPT, Mistral). Без регистрации.',
  },

  /* ---------- локально, полностью бесплатно ---------- */
  ollama: {
    id: 'ollama',
    label: 'Ollama (локально, 100% бесплатно)',
    free: true,
    baseUrl: (ENV.OLLAMA_HOST || 'http://localhost:11434') + '/v1/chat/completions',
    apiKey: () => null,
    models: [
      'qwen2.5-coder:7b',
      'qwen2.5-coder:3b',
      'qwen2.5-coder:1.5b',
      'qwen2.5:7b',
      'llama3.1:8b',
      'deepseek-coder-v2',
    ],
    headers: () => ({}),
    note: 'Открытые веса у вас на диске: `ollama pull qwen2.5-coder:7b`. Работает без интернета.',
  },

  /* ---------- бесплатный тир с ключом ---------- */
  groq: {
    id: 'groq',
    label: 'Groq Cloud (бесплатный тир)',
    free: false,
    baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey: () => ENV.GROQ_API_KEY || null,
    models: ['qwen/qwen3-32b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    headers: () => ({ Authorization: 'Bearer ' + (ENV.GROQ_API_KEY || '') }),
    note: 'Ключ бесплатно на console.groq.com. Очень быстрый инференс.',
  },

  gemini: {
    id: 'gemini',
    label: 'Google AI Studio (бесплатный тир)',
    free: false,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    apiKey: () => ENV.GEMINI_API_KEY || null,
    models: ['gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash'],
    headers: () => ({ Authorization: 'Bearer ' + (ENV.GEMINI_API_KEY || '') }),
    note: 'Бесплатный тир Flash-моделей: aistudio.google.com/apikey.',
  },

  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (модели :free)',
    free: false,
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    apiKey: () => ENV.OPENROUTER_API_KEY || null,
    models: [
      'qwen/qwen3-coder:free',
      'deepseek/deepseek-chat-v3-0324:free',
      'meta-llama/llama-3.3-70b-instruct:free',
    ],
    headers: () => ({
      Authorization: 'Bearer ' + (ENV.OPENROUTER_API_KEY || ''),
      'HTTP-Referer': 'https://github.com/testusergoc/ProjectAmogus',
      'X-Title': 'Void Protocol Forge',
    }),
    note: 'Один ключ ко многим моделям. Смотрите бесплатные с суффиксом :free.',
  },

  /* ---------- свой прокси / OpenAI ---------- */
  openai: {
    id: 'openai',
    label: 'OpenAI / совместимый прокси',
    free: false,
    baseUrl: (ENV.OPENAI_BASE_URL || ENV.FORGE_BASE_URL || 'https://api.openai.com/v1') + '/chat/completions',
    apiKey: () => ENV.OPENAI_API_KEY || null,
    models: [ENV.FORGE_MODEL || 'gpt-4o-mini'],
    headers: () => ({ Authorization: 'Bearer ' + (ENV.OPENAI_API_KEY || '') }),
    note: 'Любой OpenAI-совместимый сервер: vLLM, LM Studio, Together, DeepSeek.',
  },

  /* ---------- офлайн, для тестов ---------- */
  mock: {
    id: 'mock',
    label: 'Mock (без сети, тесты)',
    free: true,
    baseUrl: ENV.FORGE_MOCK_URL || 'http://localhost:18080/chat/completions',
    apiKey: () => null,
    models: ['mock'],
    headers: () => ({}),
    note: 'Детерминированные ответы для автотестов пайплайна.',
  },
};

function get(id) {
  const p = PROVIDERS[id];
  if (!p) throw new Error('Неизвестный провайдер: ' + id + '. Доступны: ' + Object.keys(PROVIDERS).join(', '));
  return p;
}

/** Провайдеры, к которым есть доступ прямо сейчас (по наличию ключа). */
function available(opts) {
  const out = [];
  for (const p of Object.values(PROVIDERS)) {
    if (p.id === 'mock' && !(opts && opts.includeMock)) continue;
    if (p.free || p.apiKey()) out.push(p.id);
  }
  return out;
}

/**
 * Выбор провайдера по приоритету:
 *  1. --provider в CLI / FORGE_PROVIDER в окружении
 *  2. pollinations (не требует ключа — работает «из коробки»)
 *  3. ollama (если FORGE_PREFER_OLLAMA=1)
 *  4. любой с ключом
 *  5. mock (если явно разрешён)
 */
function pick(opts) {
  opts = opts || {};
  const explicit = opts.provider || ENV.FORGE_PROVIDER;
  if (explicit) return get(explicit);
  const chain = [];
  if (ENV.FORGE_PREFER_OLLAMA === '1') chain.push('ollama');
  chain.push('pollinations');
  for (const p of Object.values(PROVIDERS)) {
    if (p.apiKey() && p.id !== 'openai') chain.push(p.id);
  }
  if (ENV.OPENAI_API_KEY) chain.push('openai');
  if (opts.includeMock) chain.push('mock');
  for (const id of chain) {
    const p = PROVIDERS[id];
    if (!p) continue;
    if (p.free || p.apiKey()) return p;
  }
  return PROVIDERS.pollinations;
}

module.exports = { PROVIDERS, get, available, pick };
