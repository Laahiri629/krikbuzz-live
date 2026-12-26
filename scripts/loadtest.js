// The evaluation scenario: N clients on one deployment, every ball to every client within 1s.
// Usage: npm run loadtest -- https://your-app.onrender.com [clients] [seconds]
// Latency is "slowest client minus fastest client" plus, on the same machine, time since the ball was made.
import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const clients = Number(process.argv[3] || 50);
const seconds = Number(process.argv[4] || 30);
const local = /localhost|127\.0\.0\.1/.test(base);

const arrivals = new Map(); // seq -> receive times
const perClient = [];
const sockets = [];

await Promise.all(
  Array.from({ length: clients }, () => new Promise((resolve, reject) => {
    const seen = [];
    perClient.push(seen);
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo`);
    sockets.push(ws);
    ws.on('open', resolve);
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const event = JSON.parse(raw);
      if (event.type !== 'ball') return;
      seen.push(event.seq);
      if (!arrivals.has(event.seq)) arrivals.set(event.seq, []);
      arrivals.get(event.seq).push({ at: Date.now(), made: event.ts });
    });
  })),
);
console.log(`${clients} clients connected to ${base}, listening for ${seconds}s…`);
await new Promise((r) => setTimeout(r, seconds * 1000));
sockets.forEach((s) => s.close());

// Ignore the first and last balls, which some clients may see only partly.
const seqs = [...arrivals.keys()].sort((a, b) => a - b).slice(1, -1);
const spread = seqs.map((s) => Math.max(...arrivals.get(s).map((a) => a.at)) - Math.min(...arrivals.get(s).map((a) => a.at)));
const missed = seqs.reduce((n, s) => n + (clients - arrivals.get(s).length), 0);
const gaps = perClient.filter((seen) => seen.some((s, i) => i && s !== seen[i - 1] + 1)).length;
console.log(`balls: ${seqs.length}, missed deliveries: ${missed}, clients with gaps: ${gaps}`);
console.log(`fan-out spread: max ${Math.max(...spread)} ms`);
if (local) console.log(`ball-to-client latency: max ${Math.max(...seqs.flatMap((s) => arrivals.get(s).map((a) => a.at - a.made)))} ms`);
process.exit(seqs.length && !missed && !gaps && Math.max(...spread) < 1000 ? 0 : 1);
