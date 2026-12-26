import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { httpError } from './errors.js';

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function createAuth({ db, config }) {
  const issue = (user) => ({
    token: jwt.sign({ sub: String(user.id) }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' }),
    user: publicUser(user),
  });
  const byEmail = async (email) => (await db.query('SELECT * FROM users WHERE email = $1', [email])).rows[0];

  return {
    async signup({ email, password, name } = {}) {
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw httpError(400, 'A valid email is required');
      if (typeof password !== 'string' || password.length < 6 || password.length > 72) throw httpError(400, 'Password must be 6 to 72 characters');
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw httpError(400, 'Name must be 1 to 40 characters');
      const hash = await bcrypt.hash(password, 10);
      // The role is never read from the request: everyone who signs up is a fan.
      const { rows } = await db.query(
        'INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING *',
        [email.toLowerCase(), name.trim(), hash],
      );
      if (!rows.length) throw httpError(409, 'That email is already registered');
      return issue(rows[0]);
    },

    async login({ email, password } = {}) {
      const user = typeof email === 'string' ? await byEmail(email.toLowerCase()) : null;
      if (!user || typeof password !== 'string' || !(await bcrypt.compare(password, user.password_hash))) {
        throw httpError(401, 'Wrong email or password');
      }
      return issue(user);
    },

    async seedAdmin() {
      if (!config.adminEmail || !config.adminPassword) return;
      await db.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1,'Admin',$2,'admin')
         ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = $2`,
        [config.adminEmail, await bcrypt.hash(config.adminPassword, 10)],
      );
    },

    /** Express middleware. The role is read from the database, not trusted from the token. */
    require: (role) => async (req, _res, next) => {
      try {
        const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
        let id;
        try {
          id = Number(jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }).sub);
        } catch {
          throw httpError(401, 'Please log in');
        }
        const user = (await db.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
        if (!user) throw httpError(401, 'Please log in');
        if (role && user.role !== role) throw httpError(403, `${role} only`);
        req.user = publicUser(user);
        next();
      } catch (err) {
        next(err);
      }
    },
  };
}
