// Web Push notifications for wickets. Disabled unless VAPID keys are configured.
import * as webpush from 'web-push';

const MIN_GAP_MS = 120_000; // the demo match loses wickets often; do not spam fans

export function createPush({ db, config }) {
  const enabled = Boolean(config.vapidPublicKey && config.vapidPrivateKey);
  if (enabled) webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  let lastSent = 0;

  return {
    enabled,
    publicKey: enabled ? config.vapidPublicKey : null,
    save: (userId, sub) =>
      db.query(
        `INSERT INTO push_subscriptions (endpoint, user_id, data) VALUES ($1,$2,$3)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = $2, data = $3`,
        [sub.endpoint, userId, JSON.stringify(sub)],
      ),
    async wicket(ball) {
      if (!enabled || Date.now() - lastSent < MIN_GAP_MS) return;
      lastSent = Date.now();
      const { rows } = await db.query('SELECT endpoint, data FROM push_subscriptions');
      const payload = JSON.stringify({ title: `Wicket! ${ball.battingTeam}`, body: `${ball.wicket.player} ${ball.wicket.kind}, bowled by ${ball.bowler}` });
      await Promise.allSettled(
        rows.map((row) =>
          webpush.sendNotification(row.data, payload, { TTL: 60 }).catch(async (err) => {
            if (err.statusCode === 404 || err.statusCode === 410) await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint]);
          }),
        ),
      );
    },
  };
}
