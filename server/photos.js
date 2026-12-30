// Goal photos: the card's owner can add several photos to each goal, and anyone who can
// see the goal can view them. Photos on private goals are only visible to the owner.
//
// Everything about photos lives in this file, photoStore.js (where the files go) and ui/photos.js.
// The rest of the app only calls attachPhotos() (card data), movePhotos() (shuffle),
// cardPhotoFiles() + removeFiles() (deleting a family card) and mounts photoRoutes().
//
// Each photo has a small preview next to it (<name>.small.jpg), which the photo grid shows.
// Photos added before previews existed don't have one; the full photo is sent instead.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream');
const express = require('express');
const requireUser = require('./requireUser');
const { canEdit, YEAR, FREE_POSITION } = require('./db');
const { makeLimiter } = require('./limits');

const MAX_PER_GOAL = 400;
const MAX_PER_CARD_PER_DAY = 400;
// For each login: their own card plus the family cards they run. The page says nothing about this
// limit until someone reaches it.
const MAX_PER_LOGIN = 500;
// The browser shrinks photos to at most 1600px before sending (usually 200-600 KB).
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 500 * 1024; // usually 20-40 KB

const previewName = (file) => file.replace(/\.jpg$/, '.small.jpg');

// Deletes files in the background; the photo is already gone from the site, so a failure is only logged.
function removeFiles(store, files) {
  store.remove(files).catch((e) => console.error('[photos] could not delete files', files, e));
}

// Every file belonging to userId's photos. Read before deleting the card, which removes the rows.
function cardPhotoFiles(db, userId) {
  ensureSchema(db);
  return db.prepare('SELECT p.file FROM photos p JOIN squares s ON s.id = p.square_id WHERE s.user_id = ?')
    .all(userId).flatMap((r) => [r.file, previewName(r.file)]);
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

// Whether the person who runs cardId's card has all the photos they can have.
function photosFull(db, cardId) {
  ensureSchema(db);
  const { n } = db.prepare(
    `SELECT COUNT(*) AS n FROM photos p JOIN squares s ON s.id = p.square_id JOIN users u ON u.id = s.user_id
     WHERE COALESCE(u.managed_by, u.id) = (SELECT COALESCE(managed_by, id) FROM users WHERE id = ?)`
  ).get(cardId);
  return n >= MAX_PER_LOGIN;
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

function photoRoutes({ db, rateLimits, photoStore: store }) {
  ensureSchema(db);
  if (store.dir) sweepOrphans(db, store.dir);
  const router = express.Router();

  const photoInfo = (id) => db.prepare(
    `SELECT p.id, p.file, p.square_id, s.user_id, s.private, s.position FROM photos p
     JOIN squares s ON s.id = p.square_id WHERE p.id = ?`
  ).get(id);
  const photoIds = (squareId) => db.prepare('SELECT id FROM photos WHERE square_id = ? ORDER BY id').all(squareId).map((r) => r.id);

  const limitError = (squareId, cardId) => {
    if (photosFull(db, cardId)) return { status: 400, message: `You’ve reached the limit of ${MAX_PER_LOGIN} photos. Remove some to add more.`, photosFull: true };
    if (photoIds(squareId).length >= MAX_PER_GOAL) return { status: 400, message: `A goal can have up to ${MAX_PER_GOAL} photos. Remove one to add another.` };
    const today = db.prepare(
      `SELECT COUNT(*) AS n FROM photos p JOIN squares s ON s.id = p.square_id WHERE s.user_id = ? AND p.created_at > ?`
    ).get(cardId, Date.now() - 24 * 60 * 60 * 1000).n;
    if (today >= MAX_PER_CARD_PER_DAY) return { status: 429, message: 'That’s a lot of photos for one day. Please add more tomorrow.' };
    return null;
  };

  // Add a photo: the body is the JPEG itself (Content-Type: image/jpeg). With ?preview=N, the
  // last N bytes are a second, small JPEG of the same photo.
  router.post(['/squares/:position/photos', '/cards/:userId/squares/:position/photos'],
    makeLimiter(rateLimits)(500, 60), requireUser, // room for a full day's photos in one go
    express.raw({ type: 'image/jpeg', limit: MAX_BYTES + MAX_PREVIEW_BYTES }),
    async (req, res) => {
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
      const previewBytes = req.query.preview === undefined ? 0 : Number(req.query.preview);
      if (!Number.isInteger(previewBytes) || previewBytes < 0 || previewBytes >= req.body.length || previewBytes > MAX_PREVIEW_BYTES) {
        return res.status(400).json({ error: 'That photo couldn’t be read. Please try another.' });
      }
      const split = req.body.length - previewBytes;
      if (split > MAX_BYTES) return res.status(413).json({ error: 'That photo is too big. Please try another.' });
      const jpeg = stripJpegMetadata(req.body.subarray(0, split));
      const preview = previewBytes ? stripJpegMetadata(req.body.subarray(split)) : null;
      if (!jpeg || (previewBytes && !preview)) return res.status(400).json({ error: 'That doesn’t look like a photo. Please try another.' });
      const full = limitError(sq.id, cardId);
      if (full) return res.status(full.status).json({ error: full.message, photosFull: full.photosFull });

      const name = crypto.randomBytes(16).toString('hex') + '.jpg';
      const files = [name, previewName(name)];
      try {
        // Wait for both even if one fails, so the cleanup below can't miss a file still being stored.
        const stored = await Promise.allSettled([store.put(name, jpeg), preview && store.put(files[1], preview)]);
        const failed = stored.find((r) => r.status === 'rejected');
        if (failed) throw failed.reason;
        // Check again: other uploads may have finished while this one was being stored.
        const error = limitError(sq.id, cardId);
        if (error) {
          removeFiles(store, files);
          return res.status(error.status).json({ error: error.message, photosFull: error.photosFull });
        }
        db.prepare('INSERT INTO photos (square_id, file, created_at) VALUES (?, ?, ?)').run(sq.id, name, Date.now());
      } catch (e) {
        removeFiles(store, files);
        throw e;
      }
      res.status(201).json({ photos: photoIds(sq.id), photosFull: photosFull(db, cardId) });
    });

  // View a photo: anyone signed in, except photos on a private goal (owner only).
  // ?size=small sends the preview.
  router.get('/photos/:id', makeLimiter(rateLimits)(4000, 5), requireUser, async (req, res) => {
    const p = photoInfo(Number(req.params.id));
    if (!p || (p.private && !canEdit(db, req.user.id, p.user_id))) return res.status(404).json({ error: 'Photo not found' });
    const found = (req.query.size === 'small' && await store.get(previewName(p.file))) || await store.get(p.file);
    if (!found) return res.status(404).json({ error: 'Photo not found' });
    res.set('Cache-Control', 'private, max-age=31536000, immutable'); // a photo's id never points to other bytes
    res.type('image/jpeg');
    if (found.length != null) res.set('Content-Length', String(found.length));
    // Errors here mean the viewer left or the connection dropped partway; pipeline closes both ends.
    pipeline(found.stream, res, () => {});
  });

  // Remove a photo: the card's owner.
  router.delete('/photos/:id', requireUser, (req, res) => {
    const p = photoInfo(Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Photo not found' });
    if (!canEdit(db, req.user.id, p.user_id)) return res.status(403).json({ error: "You can't remove someone else's photo." });
    db.prepare('DELETE FROM photos WHERE id = ?').run(p.id);
    removeFiles(store, [p.file, previewName(p.file)]);
    res.json({ photos: photoIds(p.square_id), photosFull: photosFull(db, p.user_id) });
  });

  router.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That photo is too big. Please try another.' });
    next(err);
  });
  return router;
}

// Removes leftover files with no photo row at startup. Only for a local folder: a bucket is never
// swept, so starting the app with the wrong or an older database can't delete anyone's photos.
function sweepOrphans(db, photosDir) {
  let files;
  try { files = fs.readdirSync(photosDir); } catch { return; }
  const known = new Set(db.prepare('SELECT file FROM photos').all().map((r) => r.file));
  // Only files this module made (32 hex chars + .jpg), so a misconfigured folder loses nothing else.
  for (const f of files) {
    if (/^[0-9a-f]{32}(\.small)?\.jpg(\.tmp)?$/.test(f) && !known.has(f.replace('.small.jpg', '.jpg'))) fs.rmSync(path.join(photosDir, f), { force: true });
  }
}

module.exports = { photoRoutes, attachPhotos, movePhotos, photosFull, cardPhotoFiles, removeFiles, stripJpegMetadata, MAX_PER_GOAL, MAX_PER_LOGIN };
