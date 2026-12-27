// Goal photos: the card's owner can add several photos to each goal, and anyone who can
// see the goal can view them. Photos on private goals are only visible to the owner.
//
// Everything about photos lives in this file and ui/photos.js. The rest of the app only
// calls attachPhotos() (card data), movePhotos() (shuffle) and mounts photoRoutes().
// To remove the feature: revert its commit. The photos table and photo files can stay or be
// deleted (DROP TABLE photos; rm -r /var/lib/bingo/photos); nothing else uses them.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const requireUser = require('./requireUser');
const { canEdit, YEAR, FREE_POSITION } = require('./db');
const { makeLimiter } = require('./limits');

const MAX_PER_GOAL = 6;
const MAX_PER_CARD_PER_DAY = 40;
// The browser shrinks photos to at most 1600px before sending (usually 200-600 KB).
const MAX_BYTES = 2 * 1024 * 1024;

function defaultPhotosDir() {
  if (process.env.PHOTOS_DIR) return process.env.PHOTOS_DIR;
  return process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), 'photos') : 'photos';
}

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY,
      square_id INTEGER NOT NULL REFERENCES squares(id) ON DELETE CASCADE,
      file TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photos_square ON photos(square_id);
  `);
}

// Adds photos: [ids] to each square of userId's card. Private goals show no photos to
// anyone who can't edit the card.
function attachPhotos(db, userId, squares, editable) {
  ensureSchema(db);
  const rows = db.prepare(
    `SELECT p.id, s.position FROM photos p JOIN squares s ON s.id = p.square_id
     WHERE s.user_id = ? AND s.year = ? ORDER BY p.id`
  ).all(userId, YEAR);
  const byPos = new Map();
  for (const r of rows) {
    if (!byPos.has(r.position)) byPos.set(r.position, []);
    byPos.get(r.position).push(r.id);
  }
  return squares.map((sq) => ({ ...sq, photos: sq.private && !editable ? [] : byPos.get(sq.position) || [] }));
}

// Shuffle moves goals between squares; photos go with their goal. moves = [[fromSquareId, toSquareId], ...]
function movePhotos(db, moves) {
  ensureSchema(db);
  const ids = db.prepare('SELECT id FROM photos WHERE square_id = ?');
  const planned = moves.map(([from, to]) => [ids.all(from).map((r) => r.id), to]); // read all before writing
  const move = db.prepare('UPDATE photos SET square_id = ? WHERE id = ?');
  for (const [photoIds, to] of planned) for (const id of photoIds) move.run(to, id);
}

// Copies a JPEG without its metadata segments (EXIF/XMP, which can hold GPS location, and IPTC).
// Returns null if the bytes aren't a well-formed JPEG.
function stripJpegMetadata(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); } // image data: copy the rest
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    if (marker !== 0xe1 && marker !== 0xed) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return null;
}

function photoRoutes({ db, rateLimits, photosDir = defaultPhotosDir() }) {
  ensureSchema(db);
  sweepOrphans(db, photosDir);
  const router = express.Router();
  router.use('/photos', requireUser);
  const fileFor = (name) => path.join(photosDir, name);

  const photoInfo = (id) => db.prepare(
    `SELECT p.id, p.file, p.square_id, s.user_id, s.private, s.position FROM photos p
     JOIN squares s ON s.id = p.square_id WHERE p.id = ?`
  ).get(id);
  const photoIds = (squareId) => db.prepare('SELECT id FROM photos WHERE square_id = ? ORDER BY id').all(squareId).map((r) => r.id);

  // Add a photo: the body is the JPEG itself (Content-Type: image/jpeg).
  router.post(['/squares/:position/photos', '/cards/:userId/squares/:position/photos'],
    requireUser, makeLimiter(rateLimits)(60, 60),
    express.raw({ type: 'image/jpeg', limit: MAX_BYTES }),
    (req, res) => {
      const raw = req.params.userId;
      const cardId = raw === undefined || raw === 'me' ? req.user.id : Number(raw);
      const owner = Number.isInteger(cardId) && db.prepare('SELECT id FROM users WHERE id = ?').get(cardId);
      if (!owner) return res.status(404).json({ error: 'Card not found' });
      if (!canEdit(db, req.user.id, cardId)) return res.status(403).json({ error: "You can't add photos to someone else's card." });
      const pos = Number(req.params.position);
      if (!Number.isInteger(pos) || pos < 0 || pos > 24 || pos === FREE_POSITION) return res.status(400).json({ error: 'Invalid square' });
      const sq = db.prepare('SELECT id, text FROM squares WHERE user_id = ? AND year = ? AND position = ?').get(cardId, YEAR, pos);
      if (!sq || !sq.text) return res.status(400).json({ error: 'Add a goal to this square first.' });
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send the photo as a JPEG.' });
      const jpeg = stripJpegMetadata(req.body);
      if (!jpeg) return res.status(400).json({ error: 'That doesn’t look like a photo. Please try another.' });
      if (photoIds(sq.id).length >= MAX_PER_GOAL) return res.status(400).json({ error: `A goal can have up to ${MAX_PER_GOAL} photos. Remove one to add another.` });
      const today = db.prepare(
        `SELECT COUNT(*) AS n FROM photos p JOIN squares s ON s.id = p.square_id WHERE s.user_id = ? AND p.created_at > ?`
      ).get(cardId, Date.now() - 24 * 60 * 60 * 1000).n;
      if (today >= MAX_PER_CARD_PER_DAY) return res.status(429).json({ error: 'That’s a lot of photos for one day. Please add more tomorrow.' });

      const name = crypto.randomBytes(16).toString('hex') + '.jpg';
      fs.mkdirSync(photosDir, { recursive: true });
      const tmp = fileFor(name + '.tmp');
      fs.writeFileSync(tmp, jpeg);
      fs.renameSync(tmp, fileFor(name));
      db.prepare('INSERT INTO photos (square_id, file, created_at) VALUES (?, ?, ?)').run(sq.id, name, Date.now());
      res.status(201).json({ photos: photoIds(sq.id) });
    });

  // View a photo: anyone signed in, except photos on a private goal (owner only).
  router.get('/photos/:id', (req, res) => {
    const p = photoInfo(Number(req.params.id));
    if (!p || (p.private && !canEdit(db, req.user.id, p.user_id))) return res.status(404).json({ error: 'Photo not found' });
    res.set('Cache-Control', 'private, max-age=31536000, immutable'); // a photo's id never points to other bytes
    res.type('image/jpeg');
    fs.createReadStream(fileFor(p.file))
      .on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'Photo not found' }); })
      .pipe(res);
  });

  // Remove a photo: the card's owner.
  router.delete('/photos/:id', (req, res) => {
    const p = photoInfo(Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Photo not found' });
    if (!canEdit(db, req.user.id, p.user_id)) return res.status(403).json({ error: "You can't remove someone else's photo." });
    db.prepare('DELETE FROM photos WHERE id = ?').run(p.id);
    fs.rm(fileFor(p.file), { force: true }, () => {});
    res.json({ photos: photoIds(p.square_id) });
  });

  router.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That photo is too big. Please try another.' });
    next(err);
  });
  return router;
}

// Deleting a family card removes its photo rows (cascade); this removes their files at startup.
function sweepOrphans(db, photosDir) {
  let files;
  try { files = fs.readdirSync(photosDir); } catch { return; }
  const known = new Set(db.prepare('SELECT file FROM photos').all().map((r) => r.file));
  // Only files this module made (32 hex chars + .jpg), so a misconfigured folder loses nothing else.
  for (const f of files) {
    if (/^[0-9a-f]{32}\.jpg(\.tmp)?$/.test(f) && !known.has(f)) fs.rmSync(path.join(photosDir, f), { force: true });
  }
}

module.exports = { photoRoutes, attachPhotos, movePhotos, stripJpegMetadata, MAX_PER_GOAL };
