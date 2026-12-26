import { useEffect, useRef, useState } from 'react';
import { api, storage } from './api.js';

const overLabel = (b) => `${b.over - 1}.${b.ball}`;
const chip = (b) => {
  if (b.wicket) return ['W', 'wicket'];
  if (b.extraType === 'wide') return [`${b.runs}wd`, 'extra'];
  if (b.extraType === 'noball') return [`${b.runs}nb`, 'extra'];
  if (b.extraType) return [`${b.runs}${b.extraType === 'bye' ? 'b' : 'lb'}`, 'extra'];
  return [String(b.runs), b.runsBat === 4 ? 'four' : b.runsBat === 6 ? 'six' : ''];
};

export function Scoreboard({ card, balls }) {
  const inn = card.innings.at(-1);
  if (!inn) return <section className="board"><p>The match is about to start…</p></section>;
  const first = card.innings.length === 2 ? card.innings[0] : null;
  const thisOver = balls.filter((b) => b.game === card.game && b.innings === inn.number && b.over === balls.at(-1)?.over);
  const at = (name) => inn.batters.find((b) => b.name === name);
  return (
    <section className="board" aria-label="Scoreboard">
      <div aria-live="polite" aria-atomic="true">
        <h2>{inn.battingTeam}</h2>
        <p className="score">
          {inn.runs}/{inn.wickets} <span>({inn.overs} ov)</span>
        </p>
      </div>
      <p>
        Run rate {inn.runRate}
        {card.target && inn.number === 2 && !card.result && ` · Need ${Math.max(card.target - inn.runs, 0)} from ${120 - inn.legalBalls} balls`}
        {first && ` · ${first.battingTeam} ${first.runs}/${first.wickets}`}
      </p>
      {card.result && <p className="result">{card.result}. A new match starts now.</p>}
      {!inn.complete && (
        <p className="crease">
          {[inn.crease.striker, inn.crease.nonStriker].map((name, i) => (
            <span key={name}>{name}{i === 0 ? '*' : ''} {at(name)?.runs ?? 0} ({at(name)?.balls ?? 0})</span>
          ))}
        </p>
      )}
      <ol className="chips" aria-label="This over">
        {thisOver.map((b) => <li key={b.seq} className={chip(b)[1]}>{chip(b)[0]}</li>)}
      </ol>
    </section>
  );
}

export function Feed({ balls, summaries }) {
  return (
    <>
      {summaries.map((s) => (
        <article key={`${s.game}-${s.innings}`} className="card">
          <h3>Innings summary {s.source === 'ai' && <span className="tag">AI</span>}</h3>
          <p>{s.summary}</p>
          <ul>{s.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        </article>
      ))}
      {balls.length === 0 && <p className="empty">No balls yet. The first delivery will appear here.</p>}
      <ol className="feed">
        {[...balls].reverse().map((b) => (
          <li key={b.seq}>
            <span className={`dot ${chip(b)[1]}`}>{chip(b)[0]}</span>
            <div>
              <strong>{overLabel(b)}</strong> {b.commentary} {b.commentarySource === 'ai' && <span className="tag">AI</span>}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

export function Scorecard({ card }) {
  if (!card.innings.length) return <p className="empty">The scorecard fills in once play starts.</p>;
  return card.innings.map((inn) => (
    <article key={inn.number} className="card">
      <h3>{inn.battingTeam} {inn.runs}/{inn.wickets} ({inn.overs})</h3>
      <table>
        <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th></tr></thead>
        <tbody>
          {inn.batters.map((b) => (
            <tr key={b.name}>
              <th scope="row">{b.name}<small>{b.out ? `${b.out.kind} b ${b.out.bowler}` : 'not out'}</small></th>
              <td>{b.runs}</td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Extras {inn.extras}</p>
      <table>
        <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th></tr></thead>
        <tbody>
          {inn.bowlers.map((b) => (
            <tr key={b.name}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td>{b.wickets}</td></tr>
          ))}
        </tbody>
      </table>
    </article>
  ));
}

export function Predict({ matchId, slot, token, version, pushed, onNeedLogin }) {
  const [leaders, setLeaders] = useState(null);
  const [mine, setMine] = useState([]);
  const [message, setMessage] = useState('');
  const key = slot && `${slot.game}-${slot.innings}-${slot.over}`;

  useEffect(() => {
    // After an over the new table arrives over the socket, so fans do not all fetch it at once.
    if (pushed) setLeaders(pushed);
    else api(`/matches/${matchId}/leaderboard`).then((r) => setLeaders(r.leaderboard)).catch((e) => setMessage(e.message));
    if (token) api(`/matches/${matchId}/predictions/me`, { token }).then((r) => setMine(r.predictions)).catch(() => {});
  }, [matchId, token, version]);

  async function predict(bucket) {
    if (!token) return onNeedLogin();
    try {
      const { prediction } = await api(`/matches/${matchId}/predictions`, { token, body: { innings: slot.innings, over: slot.over, bucket } });
      setMine((m) => [{ ...prediction, points: null }, ...m]);
      setMessage(`Locked in ${bucket} runs for over ${prediction.over}.`);
      setLeaders((await api(`/matches/${matchId}/leaderboard`)).leaderboard);
    } catch (e) {
      setMessage(e.message);
    }
  }

  const picked = mine.find((p) => `${p.game}-${p.innings}-${p.over}` === key);
  return (
    <>
      <article className="card">
        <h3>How many runs in over {slot.over}? <small>Innings {slot.innings}</small></h3>
        <p>Locks when the over starts. Right bucket: 10 points. Neighbouring bucket: 3.</p>
        <div className="buckets">
          {['0-5', '6-10', '11+'].map((bucket) => (
            <button key={bucket} onClick={() => predict(bucket)} disabled={Boolean(picked)} aria-pressed={picked?.bucket === bucket}>{bucket}</button>
          ))}
        </div>
        <p role="status">{message}</p>
      </article>
      {mine.length > 0 && (
        <article className="card">
          <h3>Your picks</h3>
          <ul>
            {mine.map((p) => (
              <li key={`${p.game}-${p.innings}-${p.over}`}>
                Innings {p.innings}, over {p.over}: {p.bucket} · {p.points === null ? 'waiting' : `${p.actualRuns} runs, ${p.points} points`}
              </li>
            ))}
          </ul>
        </article>
      )}
      <article className="card">
        <h3>Leaderboard</h3>
        {leaders === null ? <p>Loading…</p> : leaders.length === 0 ? <p className="empty">No predictions yet. Be the first.</p> : (
          <table>
            <thead><tr><th scope="col">Fan</th><th scope="col">Exact</th><th scope="col">Points</th></tr></thead>
            <tbody>{leaders.map((l) => <tr key={l.userId}><th scope="row">{l.rank}. {l.name}</th><td>{l.correct}</td><td>{l.points}</td></tr>)}</tbody>
          </table>
        )}
      </article>
    </>
  );
}

export function Chat({ matchId, messages, token, onSent, onNeedLogin }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef(null);
  useEffect(() => {
    list.current.scrollTop = list.current.scrollHeight;
  }, [messages.length]);

  async function submit(event) {
    event.preventDefault();
    if (!token) return onNeedLogin();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const { message } = await api(`/matches/${matchId}/chat`, { token, body: { text } });
      onSent(message);
      setText('');
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card">
      <h3>Fan chat</h3>
      <ul className="chat" ref={list} role="log" aria-label="Chat messages" tabIndex={0}>
        {messages.length === 0 && <li className="empty">Quiet so far. Say something about the match.</li>}
        {messages.map((m) => <li key={m.id}><strong>{m.name}</strong> {m.text}</li>)}
      </ul>
      <form onSubmit={submit} className="row">
        <label htmlFor="chat-input" className="sr-only">Your message</label>
        <input id="chat-input" value={text} onChange={(e) => setText(e.target.value)} maxLength={280} placeholder="Message the stands" autoComplete="off" />
        <button disabled={busy}>Send</button>
      </form>
      <p role="alert" className="error">{error}</p>
    </article>
  );
}

const Recognition = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);

export function Ask({ matchId, token, onNeedLogin }) {
  const [question, setQuestion] = useState('');
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);

  async function ask(q, speak = false) {
    if (!token) return onNeedLogin();
    if (!q.trim()) return;
    setBusy(true);
    let answer;
    try {
      answer = (await api(`/matches/${matchId}/ask`, { token, body: { question: q } })).answer;
      setQuestion('');
    } catch (e) {
      answer = e.message;
    }
    setLog((l) => [{ id: Date.now(), q, answer }, ...l].slice(0, 10));
    setBusy(false);
    if (speak && window.speechSynthesis) window.speechSynthesis.speak(new SpeechSynthesisUtterance(answer));
  }

  function listen() {
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.onresult = (e) => ask(e.results[0][0].transcript, true);
    recognition.onend = () => setListening(false);
    recognition.onerror = () => setListening(false);
    setListening(true);
    recognition.start();
  }

  return (
    <article className="card">
      <h3>Ask the match</h3>
      <div className="suggestions">
        {['What is the score?', 'Who is the top scorer?', 'Who has most wickets?', 'What was the last wicket?'].map((s) => (
          <button key={s} className="ghost" onClick={() => ask(s)} disabled={busy}>{s}</button>
        ))}
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <label htmlFor="ask-input" className="sr-only">Your question about the match</label>
        <input id="ask-input" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={200} placeholder="Ask about this match" />
        <button disabled={busy}>{busy ? '…' : 'Ask'}</button>
        {Recognition && <button type="button" onClick={listen} disabled={listening || busy} aria-label="Ask by voice">{listening ? '●' : '🎤'}</button>}
      </form>
      <ul className="answers" aria-live="polite">
        {log.map((item) => <li key={item.id}><small>{item.q}</small>{item.answer}</li>)}
      </ul>
    </article>
  );
}

export function AuthDialog({ onClose, onAuth }) {
  const [mode, setMode] = useState('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  useEffect(() => dialog.current.showModal(), []);

  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.target));
    setBusy(true);
    try {
      onAuth(await api(`/auth/${mode}`, { body }));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="auth-title">
      <h2 id="auth-title">{mode === 'login' ? 'Log in' : 'Create account'}</h2>
      <form onSubmit={submit}>
        {mode === 'signup' && <label>Name<input name="name" required maxLength={40} autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={6} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
        <p role="alert" className="error">{error}</p>
        <button disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}</button>
      </form>
      <button className="ghost" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>
        {mode === 'login' ? 'New here? Sign up' : 'Have an account? Log in'}
      </button>
      <button className="ghost" onClick={() => dialog.current.close()}>Cancel</button>
    </dialog>
  );
}

const toBytes = (base64) => Uint8Array.from(atob(base64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function WicketAlerts({ token }) {
  const [key, setKey] = useState(null);
  const [state, setState] = useState(storage.get('alerts') ? 'Wicket alerts on' : 'Get wicket alerts');
  useEffect(() => {
    api('/push/key').then((r) => setKey(r.key)).catch(() => {});
  }, []);
  if (!token || !key || !('PushManager' in window)) return null;

  async function enable() {
    try {
      if ((await Notification.requestPermission()) !== 'granted') return setState('Alerts blocked');
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
      await api('/push/subscribe', { token, body: sub.toJSON() });
      storage.set('alerts', true);
      setState('Wicket alerts on');
    } catch {
      setState('Alerts unavailable');
    }
  }
  return <button className="ghost" onClick={enable}>{state}</button>;
}
