// Postgres when DATABASE_URL is set; otherwise PGlite (Postgres compiled to WASM),
// so local development and tests need no database server.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin'))
);
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  game INTEGER NOT NULL,
  data JSONB NOT NULL,
  commentary TEXT,
  commentary_source TEXT,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_game ON balls (match_id, game, seq);
CREATE TABLE IF NOT EXISTS predictions (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  game INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  actual_runs INTEGER,
  points INTEGER,
  UNIQUE (match_id, user_id, game, innings, over_no)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL,
  game INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (match_id, game, innings)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  data JSONB NOT NULL
);
`;

export async function createDb(config) {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
    pool.on('error', (err) => console.error('postgres pool error:', err.message));
    await pool.query(SCHEMA);
    return { query: (sql, params) => pool.query(sql, params), close: () => pool.end() };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(config.pgliteDir || undefined);
  await lite.exec(SCHEMA);
  return { query: (sql, params) => lite.query(sql, params), close: () => lite.close() };
}
