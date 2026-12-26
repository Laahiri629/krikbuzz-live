import { createApp } from '../server/src/app.js';
import { loadConfig } from '../server/src/config.js';

export async function startApp(overrides = {}, options) {
  const config = loadConfig({
    simulate: false,
    databaseUrl: '',
    pgliteDir: '',
    redisUrl: '',
    llmProviders: [],
    adminEmail: 'admin@test.com',
    adminPassword: 'admin-password',
    ...overrides,
  });
  const app = await createApp(config, options);
  const port = await app.start(0);
  const base = `http://127.0.0.1:${port}`;

  async function call(path, { token, body } = {}) {
    const res = await fetch(`${base}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  let n = 0;
  const fan = async (name = 'Fan') => (await call('/auth/signup', { body: { email: `fan${(n += 1)}-${port}@test.com`, password: 'password123', name } })).body;
  const admin = async () => (await call('/auth/login', { body: { email: 'admin@test.com', password: 'admin-password' } })).body;

  /** Opens a socket and collects messages; `until` resolves once the predicate is true. */
  function socket(query = '') {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo${query}`);
    const messages = [];
    const waiters = [];
    ws.onmessage = (m) => {
      messages.push(JSON.parse(m.data));
      for (const w of waiters) if (w.test(messages)) w.resolve();
    };
    const until = (test) =>
      new Promise((resolve, reject) => {
        if (test(messages)) return resolve();
        const timer = setTimeout(() => reject(new Error('timed out waiting for messages')), 3000);
        waiters.push({ test, resolve: () => (clearTimeout(timer), resolve()) });
      });
    return { ws, messages, until, balls: () => messages.filter((m) => m.type === 'ball') };
  }

  return { app, base, port, call, fan, admin, socket };
}
