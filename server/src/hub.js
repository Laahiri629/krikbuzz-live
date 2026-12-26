// WebSocket fan-out. A reconnecting client gets every missed ball, in order, before live ones:
//   1. join the room, but queue live messages
//   2. read balls after `since` from the database and send them
//   3. send the queued messages, skipping balls already sent
import { WebSocketServer } from 'ws';

// Must be larger than a full replay (about 5,000 balls is under 3 MB).
const MAX_BUFFERED = 8_000_000; // bytes; a client this far behind is dropped and replays on reconnect

export function createHub({ store, matches }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const rooms = new Map();

  const room = (matchId) => {
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    return rooms.get(matchId);
  };

  const send = (ws, text) => {
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
    ws.send(text);
  };

  async function join(ws, matchId, since) {
    ws.queue = [];
    room(matchId).add(ws);
    ws.on('close', () => room(matchId).delete(ws));
    ws.on('error', () => ws.terminate());
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));

    let sent = since ?? 0;
    if (since !== null) {
      for (const ball of await store.since(matchId, since)) {
        ws.send(JSON.stringify(ball));
        sent = ball.seq;
      }
    }
    for (const event of ws.queue) {
      if (event.type !== 'ball' || event.seq > sent) send(ws, JSON.stringify(event));
    }
    ws.queue = null;
    send(ws, JSON.stringify({ type: 'synced' }));
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else {
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, 30_000);

  return {
    attach(server) {
      server.on('upgrade', (req, socket, head) => {
        // A malformed path such as "//" must not crash the process.
        const url = URL.parse(req.url, 'http://localhost');
        if (!url) return socket.destroy();
        const matchId = url.searchParams.get('matchId');
        if (url.pathname !== '/ws' || !matches.has(matchId)) return socket.destroy();
        const raw = url.searchParams.get('since');
        const since = raw === null || raw === '' ? null : Math.max(0, Number.parseInt(raw, 10) || 0);
        wss.handleUpgrade(req, socket, head, (ws) => {
          join(ws, matchId, since).catch((err) => {
            console.error('ws join:', err.message);
            ws.close(1011);
          });
        });
      });
    },
    broadcast(event) {
      const text = JSON.stringify(event);
      for (const ws of room(event.matchId)) {
        if (ws.queue) ws.queue.push(event);
        else send(ws, text);
      }
    },
    viewers: (matchId) => room(matchId).size,
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
