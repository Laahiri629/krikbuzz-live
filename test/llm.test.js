// The AI paths, with a fake LLM so tests are free and repeatable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

const reply = (content) => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });

async function fakeLlm(_url, { body }) {
  const [system, user] = JSON.parse(body).messages.map((m) => m.content);
  if (system.startsWith('You moderate')) return reply(`{"allowed": ${!user.includes('subtle insult')}}`);
  if (system.startsWith('You write live cricket')) {
    const balls = JSON.parse(user);
    // First line is honest, the others invent a score.
    return reply(JSON.stringify(balls.map((b, i) => ({ seq: b.seq, line: i === 0 ? `${b.bowler} keeps at ${b.batter}.` : `${b.batter} races to 99!` }))));
  }
  return reply('{"intent": "unsupported"}');
}

const provider = { name: 'fake', key: 'k', url: 'http://fake', model: 'm' };

test('AI moderation blocks with 422, and grounded commentary replaces only honest lines', async () => {
  const t = await startApp({ llmProviders: [provider], commentaryBatch: 3 }, { fetchImpl: fakeLlm });
  try {
    const { token } = await t.fan();
    assert.equal((await t.call('/matches/demo/chat', { token, body: { text: 'a subtle insult' } })).status, 422);

    const viewer = t.socket();
    await viewer.until((m) => m.length > 0);
    await t.call('/matches/demo/simulate', { token: (await t.admin()).token, body: { count: 3 } });
    await viewer.until((m) => m.some((x) => x.type === 'commentary'));

    const { balls } = (await t.call('/matches/demo/balls?since=0')).body;
    assert.deepEqual(balls.map((b) => b.commentarySource), ['ai', 'auto', 'auto']);
    assert.ok(!balls.some((b) => b.commentary.includes('99')));
    viewer.ws.close();
  } finally {
    await t.app.stop();
  }
});

test('a dead LLM never delays or breaks the feed', async () => {
  const hang = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('timeout'))));
  const t = await startApp({ llmProviders: [provider], commentaryBatch: 1 }, { fetchImpl: hang });
  try {
    const viewer = t.socket();
    await viewer.until((m) => m.length > 0);
    const started = Date.now();
    await t.call('/matches/demo/simulate', { token: (await t.admin()).token, body: { count: 3 } });
    await viewer.until(() => viewer.balls().length === 3);
    assert.ok(Date.now() - started < 1000);
    viewer.ws.close();
  } finally {
    await t.app.stop();
  }
});
