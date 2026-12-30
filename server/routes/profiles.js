// Cards for family members without their own login (e.g. a child). The person who adds a
// profile manages it: they edit its card, and it's in exactly the groups they're in.
const express = require('express');
const requireUser = require('../requireUser');
const { createCard, syncManagedMemberships } = require('../db');
const { cardPhotoFiles, removeFiles } = require('../photos');

const MAX_PROFILES = 10;

function listProfiles(db, userId) {
  return db
    .prepare('SELECT id, display_name AS displayName FROM users WHERE managed_by = ? ORDER BY id')
    .all(userId);
}

function profileRoutes({ db, photoStore }) {
  const router = express.Router();
  router.use('/profiles', requireUser);

  function cleanName(req, res) {
    const name = String(req.body.displayName || '').trim();
    if (!name || name.length > 40) {
      res.status(400).json({ error: 'Please enter a name (up to 40 characters).' });
      return null;
    }
    return name;
  }

  function ownProfile(req, res) {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) && db.prepare('SELECT id FROM users WHERE id = ? AND managed_by = ?').get(id, req.user.id);
    if (!row) res.status(404).json({ error: 'Card not found' });
    return row ? id : null;
  }

  router.get('/profiles', (req, res) => {
    res.json({ profiles: listProfiles(db, req.user.id) });
  });

  router.post('/profiles', (req, res) => {
    const name = cleanName(req, res);
    if (name === null) return;
    if (listProfiles(db, req.user.id).length >= MAX_PROFILES) {
      return res.status(400).json({ error: `You can add up to ${MAX_PROFILES} family cards.` });
    }
    const id = db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO users (display_name, managed_by) VALUES (?, ?)')
        .run(name, req.user.id);
      createCard(db, lastInsertRowid);
      syncManagedMemberships(db, req.user.id);
      return Number(lastInsertRowid);
    })();
    res.status(201).json({ profile: { id, displayName: name }, profiles: listProfiles(db, req.user.id) });
  });

  router.put('/profiles/:id', (req, res) => {
    const id = ownProfile(req, res);
    if (id === null) return;
    const name = cleanName(req, res);
    if (name === null) return;
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, id);
    res.json({ profiles: listProfiles(db, req.user.id) });
  });

  router.delete('/profiles/:id', (req, res) => {
    const id = ownProfile(req, res);
    if (id === null) return;
    const files = cardPhotoFiles(db, id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id); // cascades to squares, photos and memberships
    removeFiles(photoStore, files);
    res.json({ profiles: listProfiles(db, req.user.id) });
  });

  return router;
}

module.exports = profileRoutes;
module.exports.listProfiles = listProfiles;
