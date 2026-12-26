import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from './db.js';
import { createBus } from './bus.js';
import { createStore } from './store.js';
import { createAuth } from './auth.js';
import { createLlm } from './llm.js';
import { createCommentator } from './commentary.js';
import { createPredictions } from './predictions.js';
import { createPush } from './push.js';
import { createEngine } from './engine.js';
import { createHub } from './hub.js';
import { moderate } from './moderation.js';
import { askMatch } from './ask.js';
import { TEAMS, computeScorecard, openSlot } from './cricket.js';
import { httpError } from './errors.js';

const WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

/** Builds the whole application. Tests call this with their own config. */
export async function createApp(config, { fetchImpl } = {}) {
  const db = await createDb(config);
  const bus = await createBus(config);
  const store = createStore(db);
  const auth = createAuth({ db, config });
  const llm = createLlm(config, fetchImpl);
  const matches = new Map([['demo', { id: 'demo', title: `${TEAMS[0].name} vs ${TEAMS[1].name}`, format: 'T20', teams: TEAMS.map((t) => ({ name: t.name, short: t.short })) }]]);
  const hub = createHub({ store, matches });
  const predictions = createPredictions({ db, bus, store });
  const push = createPush({ db, config });
  const commentator = createCommentator({ llm, store, config, publish: (e) => bus.publish(e), hasViewers: (id) => hub.viewers(id) > 0 || Boolean(config.redisUrl) });
  const engine = createEngine({ db, bus, store, predictions, commentator, push, llm, config });

  // Every instance receives every event, keeps its cache warm and serves its own sockets.
  let queue = Promise.resolve();
  bus.subscribe((event) => {
    queue = queue.then(() => store.remember(event)).catch((err) => console.error('cache:', err.message));
    hub.broadcast(event);
  });
  await auth.seedAdmin();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use((_req, res, next) => {
    res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
    next();
  });

  const limit = (name, max, windowMs, keyOf) => async (req, _res, next) => {
    const ok = await bus.allow(`${name}:${keyOf(req)}`, max, windowMs);
    next(ok ? undefined : httpError(429, 'Too many requests, slow down'));
  };
  const byIp = (req) => req.ip;
  const byUser = (req) => req.user.id;
  const fan = auth.require();

  const api = express.Router();
  api.get('/health', (_req, res) => res.json({ status: 'ok' }));
  api.post('/auth/signup', limit('signup', 100, 60_000, byIp), async (req, res) => res.status(201).json(await auth.signup(req.body)));
  api.post('/auth/login', limit('login', 60, 60_000, byIp), async (req, res) => res.json(await auth.login(req.body)));
  api.get('/auth/me', fan, (req, res) => res.json({ user: req.user }));
  api.get('/matches', (_req, res) => res.json({ matches: [...matches.values()].map((m) => ({ ...m, status: 'live' })) }));

  api.param('id', (req, _res, next, id) => next(matches.has(id) ? undefined : httpError(404, 'No such match')));

  /** Everything a screen needs on first load. */
  api.get('/matches/:id', async (req, res) => {
    const { id } = req.params;
    const balls = await store.currentGame(id);
    const card = computeScorecard(balls);
    const chat = await db.query('SELECT id, user_id AS "userId", name, text, created_at AS "createdAt" FROM chat_messages WHERE match_id = $1 ORDER BY id DESC LIMIT 50', [id]);
    const summaries = await db.query('SELECT game, innings, data FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 2', [id]);
    res.json({
      match: matches.get(id),
      scorecard: card,
      slot: openSlot(card),
      balls: balls.slice(-30),
      lastSeq: balls.at(-1)?.seq ?? 0,
      chat: chat.rows.reverse(),
      summaries: summaries.rows.map((r) => ({ game: r.game, innings: r.innings, ...r.data })),
    });
  });

  api.get('/matches/:id/balls', async (req, res) => {
    const since = Number(req.query.since ?? 0);
    if (!Number.isInteger(since) || since < 0) throw httpError(400, 'since must be a non-negative integer');
    res.json({ balls: await store.since(req.params.id, since) });
  });

  api.post('/matches/:id/predictions', fan, async (req, res) => res.status(201).json({ prediction: await predictions.predict(req.params.id, req.user.id, req.body) }));
  api.get('/matches/:id/predictions/me', fan, async (req, res) => res.json({ predictions: await predictions.mine(req.params.id, req.user.id) }));
  api.get('/matches/:id/leaderboard', async (req, res) => res.json({ leaderboard: await predictions.leaderboard(req.params.id) }));

  api.post('/matches/:id/chat', fan, limit('chat', 5, 10_000, byUser), async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 280) throw httpError(400, 'Message must be 1 to 280 characters');
    if (!(await moderate(llm, text))) throw httpError(422, 'Message blocked: keep it friendly');
    const { rows } = await db.query(
      'INSERT INTO chat_messages (match_id, user_id, name, text) VALUES ($1,$2,$3,$4) RETURNING id, created_at',
      [req.params.id, req.user.id, req.user.name, text],
    );
    const message = { id: rows[0].id, userId: req.user.id, name: req.user.name, text, createdAt: rows[0].created_at };
    await bus.publish({ type: 'chat', matchId: req.params.id, ...message });
    res.status(201).json({ message });
  });

  api.post('/matches/:id/ask', fan, limit('ask', 10, 60_000, byUser), async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 200) throw httpError(400, 'Question must be 1 to 200 characters');
    const card = computeScorecard(await store.currentGame(req.params.id));
    res.json(await askMatch(llm, card, question));
  });

  api.post('/matches/:id/simulate', auth.require('admin'), async (req, res) => {
    const count = Math.min(Math.max(Number.parseInt(req.body?.count ?? 1, 10) || 1, 1), 36);
    const balls = [];
    for (let i = 0; i < count; i += 1) balls.push(await engine.bowl(req.params.id));
    res.json({ balls });
  });

  api.get('/push/key', (_req, res) => res.json({ key: push.publicKey }));
  api.post('/push/subscribe', fan, async (req, res) => {
    const sub = req.body;
    if (!push.enabled) throw httpError(503, 'Notifications are not configured');
    if (typeof sub?.endpoint !== 'string' || !sub.endpoint.startsWith('https://') || !sub.keys) throw httpError(400, 'Invalid subscription');
    await push.save(req.user.id, sub);
    res.status(201).json({ ok: true });
  });

  api.use((_req, _res, next) => next(httpError(404, 'Not found')));
  app.use('/api', api);

  if (existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST));
    app.get('/{*path}', (_req, res) => res.sendFile(`${WEB_DIST}/index.html`));
  }

  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message, ...err.extra });
  });

  const server = createServer(app);
  hub.attach(server);

  return {
    server,
    engine,
    async start(port = config.port) {
      await new Promise((resolve) => server.listen(port, resolve));
      if (config.simulate) await engine.start();
      return server.address().port;
    },
    async stop() {
      engine.stop();
      hub.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await bus.close();
      await db.close();
    },
  };
}
