// The required API contract, exercised over real HTTP and WebSockets.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

let t;
let adminToken;
before(async () => {
  t = await startApp();
  adminToken = (await t.admin()).token;
});
after(() => t.app.stop());

const bowl = (count = 1) => t.call('/matches/demo/simulate', { token: adminToken, body: { count } });

describe('health and auth', () => {
  test('health', async () => {
    assert.deepEqual((await t.call('/health')).body, { status: 'ok' });
  });

  test('signup returns a token and always creates a fan', async () => {
    const res = await t.call('/auth/signup', { body: { email: 'sneaky@test.com', password: 'password123', name: 'S', role: 'admin' } });
    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    assert.equal(res.body.user.role, 'fan');
    assert.equal(res.body.user.password_hash, undefined);
  });

  test('duplicate email is 409, wrong password 401', async () => {
    const body = { email: 'dup@test.com', password: 'password123', name: 'D' };
    await t.call('/auth/signup', { body });
    assert.equal((await t.call('/auth/signup', { body })).status, 409);
    assert.equal((await t.call('/auth/login', { body: { ...body, password: 'nope-nope' } })).status, 401);
    assert.equal((await t.call('/auth/login', { body })).status, 200);
  });

  test('simulate is admin only', async () => {
    const { token } = await t.fan();
    assert.equal((await t.call('/matches/demo/simulate', { body: {} })).status, 401);
    assert.equal((await t.call('/matches/demo/simulate', { token, body: {} })).status, 403);
    assert.equal((await t.call('/matches/demo/simulate', { token: 'junk', body: {} })).status, 401);
    assert.equal((await bowl()).status, 200);
  });
});

describe('live feed', () => {
  test('balls have increasing seq and since returns only later ones', async () => {
    await bowl(10);
    const { balls } = (await t.call('/matches/demo/balls?since=0')).body;
    balls.forEach((b, i) => assert.equal(b.seq, i + 1));
    const later = (await t.call('/matches/demo/balls?since=5')).body.balls;
    assert.equal(later[0].seq, 6);
    assert.equal(later.length, balls.length - 5);
  });

  test('unknown match is 404', async () => {
    assert.equal((await t.call('/matches/nope/balls')).status, 404);
  });

  test('a reconnecting socket gets every missed ball before live ones, with no gaps', async () => {
    const first = t.socket('&since=0');
    await first.until((m) => m.some((x) => x.type === 'synced'));
    const lastSeen = first.balls().at(-1).seq;
    first.ws.close();

    await bowl(8); // missed while disconnected
    const second = t.socket(`&since=${lastSeen}`);
    const live = bowl(4); // bowled while the replay is in progress
    await second.until(() => second.balls().length >= 12);
    await live;
    assert.deepEqual(second.balls().map((b) => b.seq), Array.from({ length: 12 }, (_, i) => lastSeen + i + 1));
    second.ws.close();
  });

  test('every socket receives a new ball within a second', async () => {
    const sockets = Array.from({ length: 50 }, () => t.socket());
    await Promise.all(sockets.map((s) => s.until((m) => m.length > 0)));
    const started = Date.now();
    await bowl();
    await Promise.all(sockets.map((s) => s.until(() => s.balls().length === 1)));
    assert.ok(Date.now() - started < 1000);
    sockets.forEach((s) => s.ws.close());
  });
});

test('a malformed socket path is dropped without crashing the server', async () => {
  const { connect } = await import('node:net');
  await new Promise((resolve) => {
    const socket = connect(t.port, '127.0.0.1', () => socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'));
    socket.on('close', resolve);
    socket.on('error', resolve);
  });
  assert.equal((await t.call('/health')).status, 200);
});

describe('predictions', () => {
  const slot = async () => (await t.call('/matches/demo')).body.slot;

  test('one per over, locked once it starts, scored afterwards', async () => {
    const { token, user } = await t.fan('Predictor');
    const open = await slot();
    const body = { innings: open.innings, over: open.over, bucket: '6-10' };
    assert.equal((await t.call('/matches/demo/predictions', { token, body })).status, 201);
    assert.equal((await t.call('/matches/demo/predictions', { token, body })).status, 409);

    // Bowl until that over has started: it must now be locked.
    while ((await slot()).over === open.over) await bowl();
    const late = await t.fan();
    assert.equal((await t.call('/matches/demo/predictions', { token: late.token, body })).status, 409);

    await bowl(12); // finish the over
    const [mine] = (await t.call('/matches/demo/predictions/me', { token })).body.predictions;
    assert.ok([0, 3, 10].includes(mine.points));
    const row = (await t.call('/matches/demo/leaderboard')).body.leaderboard.find((l) => l.userId === user.id);
    assert.equal(row.points, mine.points);
  });

  test('rejects bad input and anonymous users', async () => {
    const { token } = await t.fan();
    assert.equal((await t.call('/matches/demo/predictions', { token, body: { innings: 1, over: 1, bucket: '99' } })).status, 400);
    assert.equal((await t.call('/matches/demo/predictions', { body: { innings: 1, over: 1, bucket: '0-5' } })).status, 401);
  });

  test('concurrent duplicates: exactly one succeeds', async () => {
    const { token } = await t.fan();
    const open = await slot();
    const body = { innings: open.innings, over: open.over, bucket: '0-5' };
    const results = await Promise.all(Array.from({ length: 5 }, () => t.call('/matches/demo/predictions', { token, body })));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
  });
});

describe('chat', () => {
  test('messages are broadcast; abuse is 422; the sixth in 10 seconds is 429', async () => {
    const { token } = await t.fan('Chatter');
    const socket = t.socket();
    await socket.until((m) => m.length > 0);
    const send = (text) => t.call('/matches/demo/chat', { token, body: { text } });

    assert.equal((await send('great shot')).status, 201);
    await socket.until((m) => m.some((x) => x.type === 'chat' && x.text === 'great shot'));
    assert.equal((await send('you absolute m0therfucker')).status, 422);
    for (let i = 0; i < 3; i += 1) assert.equal((await send(`hello ${i}`)).status, 201);
    assert.equal((await send('one too many')).status, 429);
    socket.ws.close();
  });
});

describe('ask the match', () => {
  test('answers from stored data and refuses the rest', async () => {
    const { token } = await t.fan();
    const ask = async (question) => (await t.call('/matches/demo/ask', { token, body: { question } })).body.answer;
    const { scorecard } = (await t.call('/matches/demo')).body;
    const inn = scorecard.innings.at(-1);
    assert.match(await ask('What is the score?'), new RegExp(`${inn.runs}/${inn.wickets} after`));
    const best = Math.max(...inn.batters.map((b) => b.runs));
    assert.match(await ask('Who is the top scorer?'), new RegExp(`with ${best} run`));
    for (const q of ['Who will win?', 'How many runs has Virat Kohli scored?', 'What is the weather?', 'Who scored most runs in the 2019 world cup?']) {
      assert.match(await ask(q), /can't answer/);
    }
  });
});

test('the looping match moves on to a new game and stays correct', async () => {
  const before = (await t.call('/matches/demo')).body;
  let card = before.scorecard;
  for (let i = 0; i < 12 && card.game === before.scorecard.game; i += 1) {
    await bowl(36);
    card = (await t.call('/matches/demo')).body.scorecard;
  }
  assert.equal(card.game, before.scorecard.game + 1);
  const { summaries } = (await t.call('/matches/demo')).body;
  assert.equal(summaries[0].highlights.length, 3);
});
