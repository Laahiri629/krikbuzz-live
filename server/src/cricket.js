// Pure cricket rules. Everything shown on screen is derived from the list of balls,
// so the scorecard can never drift away from the ball-by-ball record.

export const OVERS_PER_INNINGS = 20;
export const BUCKETS = ['0-5', '6-10', '11+'];

export const TEAMS = [
  {
    name: 'Mumbai Mariners',
    short: 'MUM',
    players: ['Aarav Sharma', 'Vihaan Patil', 'Kabir Nair', 'Ishaan Mehta', 'Rohan Desai', 'Arjun Kulkarni', 'Dev Menon', 'Yash Thakur', 'Nikhil Rane', 'Sameer Khan', 'Pranav Joshi'],
  },
  {
    name: 'Chennai Chargers',
    short: 'CHE',
    players: ['Karthik Raman', 'Aditya Iyer', 'Surya Prakash', 'Manoj Kumar', 'Vikram Selvan', 'Harish Babu', 'Ravi Chandran', 'Ajay Murugan', 'Deepak Raj', 'Farhan Ali', 'Gokul Krishnan'],
  },
];

/** Cricket notation: over 1, ball 3 is shown as "0.3". */
export const overLabel = (ball) => `${ball.over - 1}.${ball.ball}`;
export const oversText = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const runRate = (runs, legalBalls) => (legalBalls ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0);

export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 points for the right bucket, 3 for the neighbouring one, otherwise 0. */
export function pointsFor(predicted, actualRuns) {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(actualRuns)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

function newInnings(number) {
  const batting = TEAMS[number - 1];
  const bowling = TEAMS[2 - number];
  return {
    number,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    overRuns: {},
    batters: new Map(),
    bowlers: new Map(),
    crease: { striker: batting.players[0], nonStriker: batting.players[1], next: 2 },
    lastWicket: null,
    partnership: { runs: 0, balls: 0 },
    complete: false,
  };
}

function batter(innings, name) {
  if (!innings.batters.has(name)) innings.batters.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });
  return innings.batters.get(name);
}

function bowler(innings, name) {
  if (!innings.bowlers.has(name)) innings.bowlers.set(name, { name, legalBalls: 0, runs: 0, wickets: 0 });
  return innings.bowlers.get(name);
}

function applyBall(innings, ball) {
  const striker = batter(innings, ball.striker);
  batter(innings, ball.nonStriker);
  const bowl = bowler(innings, ball.bowler);

  innings.runs += ball.runs;
  innings.extras += ball.extras;
  innings.overRuns[ball.over] = (innings.overRuns[ball.over] || 0) + ball.runs;
  innings.partnership.runs += ball.runs;

  striker.runs += ball.runsBat;
  if (ball.extraType !== 'wide') striker.balls += 1;
  if (ball.runsBat === 4) striker.fours += 1;
  if (ball.runsBat === 6) striker.sixes += 1;

  // Byes and leg byes are not charged to the bowler.
  if (ball.extraType !== 'bye' && ball.extraType !== 'legbye') bowl.runs += ball.runs;
  if (ball.legal) {
    innings.legalBalls += 1;
    bowl.legalBalls += 1;
    innings.partnership.balls += 1;
  }

  // Runs physically run decide who is on strike next. A wide includes a 1-run penalty.
  const crease = innings.crease;
  const ran = ball.extraType === 'wide' ? ball.runs - 1 : ball.extraType === 'noball' ? ball.runsBat : ball.runs;
  if (ran % 2 === 1) [crease.striker, crease.nonStriker] = [crease.nonStriker, crease.striker];

  if (ball.wicket) {
    innings.wickets += 1;
    const out = batter(innings, ball.wicket.player);
    out.out = { kind: ball.wicket.kind, bowler: ball.bowler, fielder: ball.wicket.fielder };
    if (ball.wicket.kind !== 'run out') bowl.wickets += 1;
    innings.lastWicket = { player: out.name, kind: ball.wicket.kind, bowler: ball.bowler, runs: out.runs, balls: out.balls, over: overLabel(ball) };
    innings.partnership = { runs: 0, balls: 0 };
    const incoming = TEAMS[innings.number - 1].players[crease.next];
    crease.next += 1;
    if (crease.striker === ball.wicket.player) crease.striker = incoming;
    else crease.nonStriker = incoming;
  }

  if (ball.legal && innings.legalBalls % 6 === 0) {
    [crease.striker, crease.nonStriker] = [crease.nonStriker, crease.striker];
  }
}

/** Replays one game's balls (ordered by seq) into a scorecard. */
export function computeScorecard(balls, game = balls[0]?.game ?? 1) {
  const innings = [];
  for (const ball of balls) {
    if (!innings[ball.innings - 1]) innings[ball.innings - 1] = newInnings(ball.innings);
    applyBall(innings[ball.innings - 1], ball);
  }

  const target = innings[0] ? innings[0].runs + 1 : null;
  for (const inn of innings) {
    const allOut = inn.wickets >= 10;
    const oversDone = inn.legalBalls >= OVERS_PER_INNINGS * 6;
    const chased = inn.number === 2 && inn.runs >= target;
    inn.complete = allOut || oversDone || chased;
  }

  let result = null;
  const [first, second] = innings;
  if (second?.complete) {
    if (second.runs >= target) result = `${second.battingTeam} won by ${10 - second.wickets} wickets`;
    else if (second.runs === first.runs) result = 'Match tied';
    else result = `${first.battingTeam} won by ${first.runs - second.runs} runs`;
  }

  return {
    game,
    target: first?.complete ? target : null,
    result,
    status: result ? 'complete' : balls.length ? 'live' : 'starting',
    innings: innings.map((inn) => ({
      number: inn.number,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: oversText(inn.legalBalls),
      legalBalls: inn.legalBalls,
      runRate: runRate(inn.runs, inn.legalBalls),
      extras: inn.extras,
      overRuns: inn.overRuns,
      batters: [...inn.batters.values()],
      bowlers: [...inn.bowlers.values()].map((b) => ({ ...b, overs: oversText(b.legalBalls) })),
      crease: inn.crease,
      lastWicket: inn.lastWicket,
      partnership: inn.partnership,
      complete: inn.complete,
    })),
  };
}

/**
 * The only over a fan can predict right now: the next one that has not started.
 * An over "starts" when its first delivery is recorded.
 */
export function openSlot(card) {
  const current = card.innings.at(-1);
  if (!current) return { game: card.game, innings: 1, over: 1 };
  const lastStartedOver = Math.max(...Object.keys(current.overRuns).map(Number));
  if (!current.complete && lastStartedOver < OVERS_PER_INNINGS) {
    return { game: card.game, innings: current.number, over: lastStartedOver + 1 };
  }
  if (current.number === 1) return { game: card.game, innings: 2, over: 1 };
  return { game: card.game + 1, innings: 1, over: 1 };
}

/** True when the given over will receive no more deliveries. */
export function overFinished(card, inningsNo, over) {
  const inn = card.innings[inningsNo - 1];
  if (!inn) return false;
  return inn.complete || inn.legalBalls >= over * 6;
}
