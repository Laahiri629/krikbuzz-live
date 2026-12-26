// Loads a snapshot, then follows the WebSocket from the last seq it has. After any drop it
// reconnects with that seq, so no ball is missed and none is shown twice.
import { useEffect, useRef, useState, useCallback } from 'react';
import { api } from './api.js';

export function useMatch(matchId) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('connecting');
  const [attempt, setAttempt] = useState(0);
  const lastSeq = useRef(0);

  const refresh = useCallback(async () => {
    const snapshot = await api(`/matches/${matchId}`);
    setData((old) => {
      if (!old) return { ...snapshot, leaderboardVersion: 0 };
      const balls = old.balls.at(-1)?.seq > snapshot.lastSeq ? old.balls : snapshot.balls;
      return { ...old, scorecard: snapshot.scorecard, slot: snapshot.slot, chat: snapshot.chat, summaries: snapshot.summaries, balls };
    });
    return snapshot;
  }, [matchId]);

  useEffect(() => {
    let socket;
    let retryTimer;
    let delay = 500;
    let closed = false;

    function onEvent(event) {
      if (event.type === 'synced') {
        setConnection('live');
        refresh().catch(() => {}); // score and chat may have moved while we were away
      } else if (event.type === 'score') {
        setData((d) => ({ ...d, scorecard: event.scorecard, slot: event.slot }));
      } else if (event.type === 'ball') {
        if (event.seq <= lastSeq.current) return;
        lastSeq.current = event.seq;
        setData((d) => ({ ...d, balls: [...d.balls, event].slice(-60) }));
      } else if (event.type === 'commentary') {
        setData((d) => ({ ...d, balls: d.balls.map((b) => (b.seq === event.seq ? { ...b, commentary: event.text, commentarySource: event.source } : b)) }));
      } else if (event.type === 'chat') {
        setData((d) => (d.chat.some((m) => m.id === event.id) ? d : { ...d, chat: [...d.chat, event].slice(-100) }));
      } else if (event.type === 'leaderboard') {
        setData((d) => ({ ...d, leaderboard: event.leaderboard, leaderboardVersion: d.leaderboardVersion + 1 }));
      } else if (event.type === 'summary') {
        setData((d) => ({ ...d, summaries: [event, ...d.summaries].slice(0, 2) }));
      }
    }

    function connect() {
      if (closed) return;
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${protocol}://${location.host}/ws?matchId=${matchId}&since=${lastSeq.current}`);
      socket.onopen = () => (delay = 500);
      socket.onmessage = (message) => onEvent(JSON.parse(message.data));
      socket.onclose = () => {
        if (closed) return;
        setConnection(navigator.onLine ? 'reconnecting' : 'offline');
        retryTimer = setTimeout(connect, delay + Math.random() * 500); // jitter avoids a stampede
        delay = Math.min(delay * 2, 8000);
      };
    }

    const goOffline = () => socket?.close();
    window.addEventListener('offline', goOffline);

    (async () => {
      try {
        setError('');
        const snapshot = await refresh();
        lastSeq.current = snapshot.lastSeq;
        connect();
      } catch (err) {
        setError(err.message);
        retryTimer = setTimeout(() => setAttempt((n) => n + 1), 5000);
      }
    })();

    return () => {
      closed = true;
      clearTimeout(retryTimer);
      window.removeEventListener('offline', goOffline);
      socket?.close();
    };
  }, [matchId, attempt, refresh]);

  return { data, error, connection, retry: () => setAttempt((n) => n + 1), addChat: (m) => setData((d) => (d.chat.some((x) => x.id === m.id) ? d : { ...d, chat: [...d.chat, m] })) };
}
