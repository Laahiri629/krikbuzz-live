import { useState } from 'react';
import { useMatch } from './useMatch.js';
import { storage } from './api.js';
import { Ask, AuthDialog, Chat, Feed, Predict, Scoreboard, Scorecard, WicketAlerts } from './components.jsx';

const TABS = ['Live', 'Scorecard', 'Predict', 'Chat', 'Ask'];
const STATUS = { connecting: 'Connecting…', live: 'Live', reconnecting: 'Reconnecting…', offline: 'Offline' };

export default function App() {
  const { data, error, connection, retry, addChat } = useMatch('demo');
  const [session, setSession] = useState(() => storage.get('session'));
  const [showAuth, setShowAuth] = useState(false);
  const [tab, setTab] = useState('Live');
  const token = session?.token;
  const needLogin = () => setShowAuth(true);

  const changeSession = (value) => {
    storage.set('session', value);
    setSession(value);
    setShowAuth(false);
  };

  // Arrow keys move between tabs, as screen reader users expect.
  function onKeyDown(event) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length];
    setTab(next);
    document.getElementById(`tab-${next}`).focus();
  }

  return (
    <>
      <header>
        <h1>Krikbuzz Live</h1>
        <span className={`status ${connection}`} role="status">{STATUS[connection]}</span>
        {session ? (
          <button className="ghost" onClick={() => changeSession(null)}>Log out {session.user.name}</button>
        ) : (
          <button className="ghost" onClick={needLogin}>Log in</button>
        )}
      </header>

      <main>
        {!data && !error && <p className="empty" role="status">Loading the match…</p>}
        {!data && error && (
          <div className="card" role="alert">
            <p>Could not load the match: {error}</p>
            <button onClick={retry}>Try again</button>
          </div>
        )}
        {data && (
          <>
              <Scoreboard card={data.scorecard} balls={data.balls} />
              <WicketAlerts token={token} />
              <div role="tablist" aria-label="Match sections" onKeyDown={onKeyDown}>
                {TABS.map((name) => (
                  <button key={name} id={`tab-${name}`} role="tab" aria-selected={tab === name} aria-controls="panel" tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}>
                    {name}
                  </button>
                ))}
              </div>
              <div id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                {tab === 'Live' && <Feed balls={data.balls} summaries={data.summaries} />}
                {tab === 'Scorecard' && <Scorecard card={data.scorecard} />}
                {tab === 'Predict' && <Predict matchId="demo" slot={data.slot} token={token} version={data.leaderboardVersion} pushed={data.leaderboard} onNeedLogin={needLogin} />}
                {tab === 'Chat' && <Chat matchId="demo" messages={data.chat} token={token} onSent={addChat} onNeedLogin={needLogin} />}
                {tab === 'Ask' && <Ask matchId="demo" token={token} onNeedLogin={needLogin} />}
              </div>
          </>
        )}
      </main>
      {showAuth && <AuthDialog onClose={() => setShowAuth(false)} onAuth={changeSession} />}
    </>
  );
}
