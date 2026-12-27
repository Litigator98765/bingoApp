// Makes a password-reset link for someone, for the site owner to send by text or chat.
// Runs on the server (deploy/reset-link.sh does this for you):
//   node scripts/reset-link.js someone@example.com [hours valid, default 24, max 72]
const { openDb } = require('../server/db');
const { createResetToken, resetLink } = require('../server/resets');

const [email, hoursArg] = process.argv.slice(2);
const hours = hoursArg === undefined ? 24 : Number(hoursArg);
if (!email) {
  console.error('Usage: node scripts/reset-link.js someone@example.com [hours]');
  process.exit(2);
}
if (!Number.isFinite(hours) || hours <= 0 || hours > 72) {
  console.error('Hours must be between 1 and 72.');
  process.exit(2);
}

const db = openDb();
const user = db.prepare('SELECT id, email, display_name FROM users WHERE email = ? AND managed_by IS NULL').get(email.trim());
if (!user) {
  console.error(`No account with the email ${email}. (Family cards have no login, so they can't be reset.)`);
  process.exit(1);
}
const token = createResetToken(db, user.id, { ttlMs: hours * 60 * 60 * 1000, manual: true });
const base = process.env.APP_URL || 'https://bingo-goals.com';
console.log(`Reset link for ${user.display_name} <${user.email}>, works once, for ${hours} hours:\n`);
console.log(resetLink(base, token));
