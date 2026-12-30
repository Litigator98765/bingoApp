const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');
const { openDb } = require('./db');
const mailer = require('./mailer');
const { makeLimiter } = require('./limits');
const { defaultPhotoStore } = require('./photoStore');

// Viewing or adding one photo. A goal can have hundreds, so these have their own limits in photos.js.
const isPhotoRequest = (req) =>
  (req.method === 'GET' && /^\/photos\/\d+$/.test(req.path)) ||
  (req.method === 'POST' && /^\/(cards\/[^/]+\/)?squares\/\d+\/photos$/.test(req.path));

function createApp({ db = openDb(), sendResetEmail = mailer.sendResetEmail, rateLimits = true, now = () => Date.now(), photosDir, photoStore = defaultPhotoStore(photosDir) } = {}) {
  const app = express();
  app.set('trust proxy', 1); // behind Caddy
  app.disable('x-powered-by');

  // The browser may only run scripts, styles, and requests from this site.
  app.use((req, res, next) => {
    res.set('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob:", // blob: lets the browser shrink a picked photo before upload
      "connect-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '));
    next();
  });

  const secret = process.env.SESSION_SECRET || 'dev-only-secret-change-me';
  if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET must be set in production');
  }
  app.use(
    cookieSession({
      name: 'bingo',
      keys: [secret],
      maxAge: 365 * 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
    })
  );
  app.use(express.json({ limit: '20kb' }));

  // Every API call counts toward a per-IP limit: plenty for tapping around, too low for a flood.
  app.use('/api', makeLimiter(rateLimits)(300, 5, isPhotoRequest));

  // Writes must be JSON (or a JPEG for photo uploads): browsers can't send either cross-site
  // without a CORS preflight, which together with SameSite cookies blocks CSRF.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && !req.is('application/json') && !req.is('image/jpeg')) {
      return res.status(415).json({ error: 'Expected JSON' });
    }
    next();
  });

  // Load the signed-in user, if any.
  app.use('/api', (req, res, next) => {
    const uid = req.session && req.session.uid;
    if (uid) {
      const user = db
        .prepare('SELECT id, email, display_name, session_version FROM users WHERE id = ?')
        .get(uid);
      if (user && user.session_version === req.session.sv) req.user = user;
      else req.session = null;
    }
    next();
  });

  const ctx = { db, sendResetEmail, rateLimits, now, photoStore };
  app.use('/api', require('./routes/auth')(ctx));
  app.use('/api', require('./routes/groups')(ctx));
  app.use('/api', require('./routes/cards')(ctx));
  app.use('/api', require('./routes/profiles')(ctx));
  app.use('/api', require('./photos').photoRoutes(ctx));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  app.use(express.static(path.join(__dirname, '..', 'ui'), { index: 'index.html' }));

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });
  return app;
}

module.exports = { createApp };
