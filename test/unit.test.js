import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketFor, computeScorecard, openSlot, pointsFor } from '../server/src/cricket.js';
import { nextBall } from '../server/src/simulator.js';
import { isGrounded, templateLine } from '../server/src/commentary.js';
import { blockedByList } from '../server/src/moderation.js';
import { answerFrom, askMatch, parseQuestion, REFUSAL } from '../server/src/ask.js';
import { createLlm } from '../server/src/llm.js';

const ball = (extra) => ({
  game: 1, innings: 1, over: 1, ball: 1, battingTeam: 'Mumbai Mariners', striker: 'Aarav Sharma', nonStriker: 'Vihaan Patil',
  bowler: 'Deepak Raj', runsBat: 0, extras: 0, extraType: null, legal: true, wicket: null, runs: 0, ...extra,
});
const card = (...balls) => computeScorecard(balls, 1);

test('wides and no balls add runs but do not count as balls of the over', () => {
  const inn = card(ball({ extraType: 'wide', extras: 1, runs: 1, legal: false }), ball({ runsBat: 4, runs: 4 })).innings[0];
  assert.equal(inn.runs, 5);
  assert.equal(inn.overs, '0.1');
  assert.equal(inn.runRate, 30);
  assert.equal(inn.batters[0].balls, 1);
});

test('byes are not charged to the bowler, run outs are not credited', () => {
  const inn = card(
    ball({ extraType: 'bye', extras: 1, runs: 1 }),
    ball({ ball: 2, striker: 'Vihaan Patil', nonStriker: 'Aarav Sharma', wicket: { kind: 'run out', player: 'Vihaan Patil', fielder: 'x' } }),
  ).innings[0];
  assert.equal(inn.wickets, 1);
  assert.deepEqual([inn.bowlers[0].runs, inn.bowlers[0].wickets], [0, 0]);
  assert.equal(inn.crease.striker, 'Kabir Nair');
});

test('strike rotates on odd runs and at the end of the over', () => {
  assert.equal(card(ball({ runsBat: 1, runs: 1 })).innings[0].crease.striker, 'Vihaan Patil');
  const over = Array.from({ length: 6 }, (_, i) => ball({ ball: i + 1 }));
  assert.equal(card(...over).innings[0].crease.striker, 'Vihaan Patil');
});

test('prediction buckets and points', () => {
  assert.deepEqual([0, 5, 6, 10, 11].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+']);
  assert.equal(pointsFor('6-10', 8), 10);
  assert.equal(pointsFor('0-5', 8), 3);
  assert.equal(pointsFor('0-5', 14), 0);
});

test('only the next unstarted over is open', () => {
  assert.deepEqual(openSlot(card()), { game: 1, innings: 1, over: 1 });
  assert.deepEqual(openSlot(card(ball())), { game: 1, innings: 1, over: 2 });
});

test('a full simulated match obeys the rules', () => {
  const balls = [];
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (;;) {
    const next = nextBall(balls, 1, random);
    if (next.game !== 1) break;
    balls.push(next);
  }
  const result = computeScorecard(balls, 1);
  assert.equal(result.status, 'complete');
  for (const inn of result.innings) {
    assert.ok(inn.wickets <= 10 && inn.legalBalls <= 120);
    assert.equal(inn.runs, inn.batters.reduce((s, b) => s + b.runs, 0) + inn.extras);
  }
});

test('AI commentary is rejected when it invents something', () => {
  const b = ball({ runsBat: 1, runs: 1 });
  assert.ok(isGrounded('Deepak Raj to Aarav Sharma, a tidy single.', b));
  assert.ok(isGrounded(templateLine(b), b));
  for (const lie of ['Sharma moves to 50!', 'SIX over long on!', 'Raj has him bowled!', 'Karthik Raman fields it.', 'That brings up his fifty.']) {
    assert.equal(isGrounded(lie, b), false, lie);
  }
});

test('word list catches disguised abuse but not ordinary words', () => {
  for (const bad of ['f u c k off', 'sh1t', 'you chutiyaaaa', 'kys']) assert.ok(blockedByList(bad), bad);
  for (const fine of ['class batting', 'what a skyscraper six', 'go India go']) assert.ok(!blockedByList(fine), fine);
});

test('the parser declines questions with conditions it cannot honour', () => {
  for (const q of ['runs in the powerplay', 'how many runs will Sharma score', 'how many sixes did Kohli hit']) assert.equal(parseQuestion(q), null, q);
  assert.equal(parseQuestion('how many runs has Aarav Sharma scored').intent, 'player_runs');
  assert.equal(parseQuestion('runs in over 3').over, 3);
  assert.equal(parseQuestion("what's Chennai's score?").innings, 2);
});

test('answers come from the scorecard', () => {
  const c = card(ball({ runsBat: 6, runs: 6 }));
  assert.equal(answerFrom(c, parseQuestion('who is the top scorer?')), 'Top scorer for Mumbai Mariners: Aarav Sharma (1 ball) with 6 runs.');
  assert.equal(answerFrom(c, parseQuestion('how many sixes?')), 'Mumbai Mariners have hit 1 six.');
});

test('an LLM route cannot introduce a player the fan never mentioned', async () => {
  const llm = { enabled: true, complete: async () => '{"intent":"player_runs","player":"Aarav Sharma"}' };
  const { answer } = await askMatch(llm, card(ball()), 'how did Kohli go');
  assert.equal(answer, REFUSAL);
});

test('the LLM client falls over to the next provider and never throws', async () => {
  const config = { llmProviders: [{ name: 'a', key: 'k', url: 'http://a', model: 'm' }, { name: 'b', key: 'k', url: 'http://b', model: 'm' }] };
  const fake = async (url) => (url.startsWith('http://a') ? { ok: false, status: 429 } : { ok: true, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) });
  assert.equal(await createLlm(config, fake).complete('s', 'u'), 'hi');
  assert.equal(await createLlm(config, async () => { throw new Error('down'); }).complete('s', 'u'), null);
});
