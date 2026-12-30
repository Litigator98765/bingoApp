const express = require('express');
const requireUser = require('../requireUser');
const { getSquares, canEdit, YEAR, FREE_POSITION } = require('../db');
const { computeStats } = require('../bingo');
const { attachPhotos, movePhotos, photosFull } = require('../photos');

const MAX_TARGET = 1000;
// Shuffling stops once the year starts: noon UTC on Jan 1 is just after midnight Jan 1 in every time zone.
const SHUFFLE_ENDS = Date.UTC(YEAR, 0, 1, 12);

module.exports = function cardRoutes({ db, now = () => Date.now() }) {
  const router = express.Router();
  router.use(['/cards', '/squares'], requireUser);

  // Everyone is in the global group, so any signed-in user can open any card.
  function userExists(id) {
    return Number.isInteger(id) && !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
  }

  // viewerId is who is looking. Anyone who can't edit the card gets private goals without their text.
  function cardFor(userId, viewerId = userId) {
    const user = db.prepare('SELECT id, display_name, managed_by FROM users WHERE id = ?').get(userId);
    const editable = canEdit(db, viewerId, userId);
    let squares = getSquares(db, userId);
    if (!editable) {
      squares = squares.map((sq) => (sq.private ? { ...sq, text: '' } : sq));
    }
    squares = attachPhotos(db, userId, squares, editable);
    return { userId: user.id, displayName: user.display_name, year: YEAR, freePosition: FREE_POSITION,
      editable, managed: user.managed_by != null, ...(editable && { photosFull: photosFull(db, userId) }), squares, stats: computeStats(squares) };
  }

  // Which card a write goes to: /cards/:userId/... (yours or a profile you manage), or /squares/... = yours.
  // Sends the error response and returns null if not allowed.
  function editableCardId(req, res) {
    const raw = req.params.userId;
    const userId = raw === undefined || raw === 'me' ? req.user.id : Number(raw);
    if (!userExists(userId)) {
      res.status(404).json({ error: 'Card not found' });
      return null;
    }
    if (!canEdit(db, req.user.id, userId)) {
      res.status(403).json({ error: "You can't change someone else's card." });
      return null;
    }
    return userId;
  }

  function parsePosition(req, res) {
    const pos = Number(req.params.position);
    if (!Number.isInteger(pos) || pos < 0 || pos > 24 || pos === FREE_POSITION) {
      res.status(400).json({ error: 'Invalid square' });
      return null;
    }
    return pos;
  }

  function saveProgress(userId, pos, progress, target) {
    const clamped = Math.max(0, Math.min(progress, target));
    db.prepare(
      `UPDATE squares SET progress = ?, target = ?,
         completed_at = CASE WHEN ? >= ? THEN COALESCE(completed_at, datetime('now')) ELSE NULL END
       WHERE user_id = ? AND year = ? AND position = ?`
    ).run(clamped, target, clamped, target, userId, YEAR, pos);
  }

  function getSquare(userId, pos) {
    return db.prepare('SELECT * FROM squares WHERE user_id = ? AND year = ? AND position = ?').get(userId, YEAR, pos);
  }

  router.get('/cards/:userId', (req, res) => {
    const userId = req.params.userId === 'me' ? req.user.id : Number(req.params.userId);
    if (!userExists(userId)) {
      return res.status(404).json({ error: 'Card not found' });
    }
    res.json({ card: cardFor(userId, req.user.id) });
  });

  // Owner edits goal text, target, and whether it's private.
  router.put(['/squares/:position', '/cards/:userId/squares/:position'], (req, res) => {
    const cardId = editableCardId(req, res);
    if (cardId === null) return;
    const pos = parsePosition(req, res);
    if (pos === null) return;
    const text = String(req.body.text ?? '').trim();
    const target = req.body.target === undefined ? 1 : Number(req.body.target);
    if (!text) return res.status(400).json({ error: 'Please type a goal.' });
    if (text.length > 80) return res.status(400).json({ error: 'Keep goals to 80 characters or fewer.' });
    if (!Number.isInteger(target) || target < 1 || target > MAX_TARGET) {
      return res.status(400).json({ error: `Target must be a whole number from 1 to ${MAX_TARGET}.` });
    }
    const sq = getSquare(cardId, pos);
    const isPrivate = req.body.private === undefined ? !!sq.private : req.body.private === true;
    db.prepare('UPDATE squares SET text = ?, private = ? WHERE id = ?').run(text, isPrivate ? 1 : 0, sq.id);
    saveProgress(cardId, pos, sq.progress, target);
    res.json({ card: cardFor(cardId, req.user.id) });
  });

  // Owner updates progress: {delta: +1/-1} or {value: n} or {done: true/false}.
  router.post(['/squares/:position/progress', '/cards/:userId/squares/:position/progress'], (req, res) => {
    const cardId = editableCardId(req, res);
    if (cardId === null) return;
    const pos = parsePosition(req, res);
    if (pos === null) return;
    const sq = getSquare(cardId, pos);
    let progress;
    if (typeof req.body.done === 'boolean') progress = req.body.done ? sq.target : 0;
    else if (Number.isInteger(req.body.value)) progress = req.body.value;
    else if (Number.isInteger(req.body.delta)) progress = sq.progress + req.body.delta;
    else return res.status(400).json({ error: 'Send delta, value, or done.' });
    saveProgress(cardId, pos, progress, sq.target);
    res.json({ card: cardFor(cardId, req.user.id) });
  });

  // Owner shuffles where goals sit on the card. Each goal keeps its progress; the free center stays put.
  router.post(['/squares/shuffle', '/cards/:userId/shuffle'], (req, res) => {
    const cardId = editableCardId(req, res);
    if (cardId === null) return;
    if (now() >= SHUFFLE_ENDS) return res.status(403).json({ error: `Cards can't be randomized once ${YEAR} has started.` });
    const squares = db.prepare('SELECT * FROM squares WHERE user_id = ? AND year = ? AND position != ? ORDER BY position')
      .all(cardId, YEAR, FREE_POSITION);
    const contents = squares.map(({ id, text, target, progress, completed_at, private: p }) => ({ from: id, text, target, progress, completed_at, p }));
    for (let i = contents.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [contents[i], contents[j]] = [contents[j], contents[i]];
    }
    const update = db.prepare('UPDATE squares SET text = ?, target = ?, progress = ?, completed_at = ?, private = ? WHERE id = ?');
    db.transaction(() => {
      squares.forEach((sq, i) => {
        const c = contents[i];
        update.run(c.text, c.target, c.progress, c.completed_at, c.p, sq.id);
      });
      movePhotos(db, squares.map((sq, i) => [contents[i].from, sq.id]));
    })();
    res.json({ card: cardFor(cardId, req.user.id) });
  });

  return router;
};
