const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { makeLimiter } = require('../limits');
const { createCard } = require('../db');
const { listProfiles } = require('./profiles');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESET_TTL_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
// Reset emails: at most this many per account per hour, and across the whole site per day
// (SES allows 200/day; this keeps room to spare and limits damage if someone abuses the form).
const RESETS_PER_ACCOUNT_PER_HOUR = Number(process.env.RESETS_PER_ACCOUNT_PER_HOUR) || 5;
const RESETS_PER_DAY = Number(process.env.RESETS_PER_DAY) || 100;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function publicUser(u) {
  return { id: u.id, email: u.email, displayName: u.display_name };
}

module.exports = function authRoutes({ db, sendResetEmail, rateLimits }) {
  // What the app gets about the signed-in person, including family cards they manage.
  const userWithProfiles = (u) => ({ ...publicUser(u), profiles: listProfiles(db, u.id) });

  const router = express.Router();
  const limiter = makeLimiter(rateLimits);

  function signIn(req, user) {
    req.session = { uid: user.id, sv: user.session_version };
  }

  function validPassword(p) {
    return typeof p === 'string' && p.length >= 8 && p.length <= 200;
  }

  router.post('/signup', limiter(20), (req, res) => {
    const email = String(req.body.email || '').trim();
    const displayName = String(req.body.displayName || '').trim();
    const { password } = req.body;
    if (!EMAIL_RE.test(email) || email.length > 200) return res.status(400).json({ error: 'Please enter a valid email.' });
    if (!displayName || displayName.length > 40) return res.status(400).json({ error: 'Please enter your name (up to 40 characters).' });
    if (!validPassword(password)) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      return res.status(409).json({ error: 'An account with that email already exists. Try signing in.' });
    }
    const hash = bcrypt.hashSync(password, 10);
    const user = db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO users (email, display_name, password_hash) VALUES (?, ?, ?)')
        .run(email, displayName, hash);
      createCard(db, lastInsertRowid);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
    })();
    signIn(req, user);
    res.status(201).json({ user: userWithProfiles(user) });
  });

  router.post('/login', limiter(20), (req, res) => {
    const email = String(req.body.email || '').trim();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || typeof req.body.password !== 'string' || !bcrypt.compareSync(req.body.password, user.password_hash)) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    signIn(req, user);
    res.json({ user: userWithProfiles(user) });
  });

  router.post('/logout', (req, res) => {
    req.session = null;
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.user) return res.json({ user: null });
    res.json({ user: userWithProfiles(req.user) });
  });

  router.put('/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in' });
    const displayName = String(req.body.displayName || '').trim();
    if (!displayName || displayName.length > 40) return res.status(400).json({ error: 'Please enter your name (up to 40 characters).' });
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, req.user.id);
    res.json({ user: userWithProfiles({ ...req.user, display_name: displayName }) });
  });

  router.post('/forgot-password', limiter(5), async (req, res) => {
    const message = { ok: true, message: 'If that email has an account, we sent a reset link. Check your inbox.' };
    const email = String(req.body.email || '').trim();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) return res.json(message);

    // Each reset row expires RESET_TTL_MS after it was created, so creation time = expires_at - TTL.
    const sentSince = (ms) => Date.now() - ms + RESET_TTL_MS;
    const forAccount = db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND expires_at > ?')
      .get(user.id, sentSince(HOUR_MS)).n;
    const forSite = db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE expires_at > ?')
      .get(sentSince(24 * HOUR_MS)).n;
    if (forAccount >= RESETS_PER_ACCOUNT_PER_HOUR || forSite >= RESETS_PER_DAY) {
      console.warn(`[mailer] reset email for user ${user.id} skipped: limit reached (account ${forAccount}/h, site ${forSite}/day)`);
      return res.json(message); // same reply, so the limit doesn't reveal anything
    }

    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), user.id, Date.now() + RESET_TTL_MS);
    const base = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    try {
      await sendResetEmail(user.email, user.display_name, `${base}/#/reset?token=${token}`);
    } catch (err) {
      // Reply the same either way, so a failed send doesn't reveal the account exists.
      console.error(`[mailer] reset email to user ${user.id} failed:`, err.message);
    }
    res.json(message);
  });

  router.post('/reset-password', limiter(20), (req, res) => {
    const { token, password } = req.body;
    if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'This reset link is invalid.' });
    if (!validPassword(password)) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(token));
    if (!row || row.used_at || row.expires_at < Date.now()) {
      return res.status(400).json({ error: 'This reset link has expired or was already used. Please request a new one.' });
    }
    const user = db.transaction(() => {
      db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ?').run(Date.now(), row.token_hash);
      // Bumping session_version signs out every existing session for this user.
      db.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?')
        .run(bcrypt.hashSync(password, 10), row.user_id);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    })();
    signIn(req, user);
    res.json({ user: userWithProfiles(user) });
  });

  return router;
};
