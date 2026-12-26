// Pub/sub, locks and rate limits. In-memory for one instance; Redis when REDIS_URL is set,
// which lets several instances share one live match.
import { randomUUID } from 'node:crypto';

const CHANNEL = 'krikbuzz:events';

function memoryBus() {
  const handlers = [];
  const chains = new Map();
  const hits = new Map();
  return {
    subscribe: (fn) => handlers.push(fn),
    publish: async (event) => handlers.forEach((fn) => fn(event)),
    withLock(key, fn) {
      const run = (chains.get(key) || Promise.resolve()).then(fn);
      chains.set(key, run.catch(() => {}));
      return run;
    },
    isLeader: async () => true,
    async allow(key, limit, windowMs) {
      const now = Date.now();
      const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
      const ok = recent.length < limit;
      if (ok) recent.push(now);
      hits.set(key, recent);
      return ok;
    },
    close: async () => {},
  };
}

async function redisBus(url) {
  const { default: Redis } = await import('ioredis');
  const redis = new Redis(url);
  const sub = new Redis(url);
  const id = randomUUID();
  const handlers = [];
  for (const client of [redis, sub]) client.on('error', (err) => console.error('redis:', err.message));
  await sub.subscribe(CHANNEL);
  sub.on('message', (_channel, message) => {
    const event = JSON.parse(message);
    handlers.forEach((fn) => fn(event));
  });

  // Delete a lock only if we still own it.
  const release = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
  // Sliding-window rate limit, atomic inside Redis.
  const window = `redis.call('zremrangebyscore', KEYS[1], 0, ARGV[1] - ARGV[3])
    if redis.call('zcard', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
    redis.call('zadd', KEYS[1], ARGV[1], ARGV[4]) redis.call('pexpire', KEYS[1], ARGV[3]) return 1`;

  return {
    subscribe: (fn) => handlers.push(fn),
    publish: (event) => redis.publish(CHANNEL, JSON.stringify(event)),
    async withLock(key, fn) {
      const lock = `krikbuzz:lock:${key}`;
      const token = randomUUID();
      const deadline = Date.now() + 5000;
      while (!(await redis.set(lock, token, 'PX', 5000, 'NX'))) {
        if (Date.now() > deadline) throw new Error('lock timeout');
        await new Promise((r) => setTimeout(r, 25));
      }
      try {
        return await fn();
      } finally {
        await redis.eval(release, 1, lock, token);
      }
    },
    /** Only one instance runs the simulator. If it dies, another takes over within 8s. */
    async isLeader() {
      if (await redis.set('krikbuzz:leader', id, 'PX', 8000, 'NX')) return true;
      if ((await redis.get('krikbuzz:leader')) !== id) return false;
      await redis.pexpire('krikbuzz:leader', 8000);
      return true;
    },
    allow: async (key, limit, windowMs) =>
      (await redis.eval(window, 1, `krikbuzz:rate:${key}`, Date.now(), limit, windowMs, randomUUID())) === 1,
    async close() {
      redis.disconnect();
      sub.disconnect();
    },
  };
}

export const createBus = (config) => (config.redisUrl ? redisBus(config.redisUrl) : memoryBus());
