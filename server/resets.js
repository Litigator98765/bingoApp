// Password-reset links: used by "Forgot password" (emailed) and by scripts/reset-link.js (sent by hand).
const crypto = require('crypto');

const RESET_TTL_MS = 60 * 60 * 1000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Creates a one-time reset token for userId and returns it. Only its hash is stored.
// manual = made by the site owner with scripts/reset-link.js; those don't count toward email limits.
function createResetToken(db, userId, { ttlMs = RESET_TTL_MS, manual = false } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, manual) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), userId, now, now + ttlMs, manual ? 1 : 0);
  return token;
}

function resetLink(base, token) {
  return `${base}/#/reset?token=${token}`;
}

module.exports = { RESET_TTL_MS, sha256, createResetToken, resetLink };
