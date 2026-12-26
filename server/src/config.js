// All settings come from environment variables, with defaults that work locally.
const env = process.env;
const int = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

/** LLM providers are tried in this order. Each one is skipped if it has no key. */
function providers() {
  const list = [
    { name: 'gemini', key: env.GEMINI_API_KEY, url: 'https://generativelanguage.googleapis.com/v1beta/openai', models: env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite' },
    { name: 'groq', key: env.GROQ_API_KEY, url: 'https://api.groq.com/openai/v1', models: env.GROQ_MODELS || 'openai/gpt-oss-20b' },
    { name: 'openrouter', key: env.OPENROUTER_API_KEY, url: 'https://openrouter.ai/api/v1', models: env.OPENROUTER_MODELS || 'openrouter/free' },
  ];
  return list
    .filter((p) => p.key)
    .flatMap((p) => p.models.split(',').map((model) => ({ name: p.name, key: p.key, url: p.url, model: model.trim() })));
}

export function loadConfig(overrides = {}) {
  const production = env.NODE_ENV === 'production';
  if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET must be set in production');
  return {
    port: int(env.PORT, 3000),
    jwtSecret: env.JWT_SECRET || 'dev-only-secret',
    databaseUrl: env.DATABASE_URL || '',
    pgliteDir: env.PGLITE_DIR || '',
    redisUrl: env.REDIS_URL || '',
    adminEmail: (env.ADMIN_EMAIL || '').toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || '',
    ballIntervalMs: int(env.BALL_INTERVAL_MS, 2500),
    simulate: env.SIMULATE !== 'off',
    keepBalls: int(env.KEEP_BALLS, 5000),
    commentaryBatch: int(env.COMMENTARY_BATCH, 5),
    commentaryDailyBudget: int(env.COMMENTARY_DAILY_BUDGET, 700),
    llmProviders: providers(),
    vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || '',
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
    ...overrides,
  };
}
