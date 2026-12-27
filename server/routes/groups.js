const crypto = require('crypto');
const express = require('express');
const requireUser = require('../requireUser');
const { getSquares, sharesGroup, syncManagedMemberships } = require('../db');
const { computeStats, rankMembers } = require('../bingo');
const { makeLimiter } = require('../limits');

const MAX_GROUPS_CREATED = 20;

// The global group. It isn't stored: every user is in it, so there's nothing to join, leave, or delete.
// Being in it together doesn't count as sharing a group, so it never opens up anyone's goals.
const EVERYONE = { id: 'everyone', name: 'Everyone', global: true };

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

function newInviteCode(db) {
  for (;;) {
    let code = '';
    for (const b of crypto.randomBytes(6)) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!db.prepare('SELECT 1 FROM groups WHERE invite_code = ?').get(code)) return code;
  }
}

module.exports = function groupRoutes({ db, rateLimits }) {
  const router = express.Router();
  const limiter = makeLimiter(rateLimits);
  router.use('/groups', requireUser);

  function memberOf(groupId, userId) {
    return !!db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId);
  }

  function ranked(users) {
    return rankMembers(
      users.map((u) => ({ userId: u.id, displayName: u.display_name, stats: computeStats(getSquares(db, u.id)) }))
    ).map((m, i) => ({ ...m, rank: i + 1 }));
  }

  function groupDetail(groupId) {
    const group = db.prepare('SELECT id, name, invite_code FROM groups WHERE id = ?').get(groupId);
    const users = db
      .prepare(
        `SELECT u.id, u.display_name FROM group_members m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ?`
      )
      .all(groupId);
    return { id: group.id, name: group.name, inviteCode: group.invite_code, members: ranked(users) };
  }

  // canOpen: whether the viewer may open that person's card (they share a regular group).
  function everyoneDetail(viewerId) {
    const users = db.prepare('SELECT id, display_name FROM users').all();
    const members = ranked(users).map((m) => ({ ...m, canOpen: sharesGroup(db, viewerId, m.userId) }));
    return { ...EVERYONE, members };
  }

  router.get('/groups', (req, res) => {
    const groups = db
      .prepare(
        `SELECT g.id, g.name, g.invite_code AS inviteCode,
                (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS memberCount
         FROM groups g JOIN group_members m ON m.group_id = g.id
         WHERE m.user_id = ? ORDER BY g.name`
      )
      .all(req.user.id);
    const memberCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    res.json({ everyone: { ...EVERYONE, memberCount }, groups });
  });

  router.post('/groups', (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name || name.length > 50) return res.status(400).json({ error: 'Please give the group a name (up to 50 characters).' });
    const created = db.prepare('SELECT COUNT(*) AS n FROM groups WHERE created_by = ?').get(req.user.id).n;
    if (created >= MAX_GROUPS_CREATED) {
      return res.status(400).json({ error: `You can create up to ${MAX_GROUPS_CREATED} groups.` });
    }
    const id = db.transaction(() => {
      const { lastInsertRowid } = db
        .prepare('INSERT INTO groups (name, invite_code, created_by) VALUES (?, ?, ?)')
        .run(name, newInviteCode(db), req.user.id);
      db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)').run(lastInsertRowid, req.user.id);
      syncManagedMemberships(db, req.user.id);
      return lastInsertRowid;
    })();
    res.status(201).json({ group: groupDetail(id) });
  });

  // Tight limit so invite codes can't be guessed by trying lots of them.
  router.post('/groups/join', limiter(10), (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const group = db.prepare('SELECT id FROM groups WHERE invite_code = ?').get(code);
    if (!group) return res.status(404).json({ error: "We couldn't find a group with that code." });
    db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(group.id, req.user.id);
    syncManagedMemberships(db, req.user.id);
    res.json({ group: groupDetail(group.id) });
  });

  router.get(['/groups/everyone', '/groups/everyone/leaderboard'], (req, res) => {
    res.json({ group: everyoneDetail(req.user.id) });
  });

  router.get(['/groups/:id', '/groups/:id/leaderboard'], (req, res) => {
    const id = Number(req.params.id);
    if (!memberOf(id, req.user.id)) return res.status(404).json({ error: 'Group not found' });
    res.json({ group: groupDetail(id) });
  });

  router.post('/groups/:id/leave', (req, res) => {
    const id = Number(req.params.id);
    db.transaction(() => {
      db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(id, req.user.id);
      syncManagedMemberships(db, req.user.id); // their family cards leave too
      // A group with only family cards left (no one who can sign in) is deleted.
      const left = db.prepare(
        `SELECT COUNT(*) AS n FROM group_members m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ? AND u.managed_by IS NULL`
      ).get(id);
      if (left.n === 0) db.prepare('DELETE FROM groups WHERE id = ?').run(id);
    })();
    res.json({ ok: true });
  });

  return router;
};
