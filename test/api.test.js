const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { createApp } = require('../server/app');
const { openDb } = require('../server/db');

function pick(card, pos) {
  const sq = card.squares.find((s) => s.position === pos);
  return { text: sq.text, private: sq.private };
}

function setup() {
  const db = openDb(':memory:');
  const mails = [];
  const app = createApp({ db, rateLimits: false, sendResetEmail: async (to, name, link) => mails.push({ to, link }) });
  return { app, db, mails };
}

async function signup(app, email, name = email.split('@')[0], password = 'password123') {
  const agent = request.agent(app);
  const res = await agent.post('/api/signup').send({ email, displayName: name, password });
  assert.equal(res.status, 201, res.text);
  return { agent, user: res.body.user };
}

test('signup, me, logout, login', async () => {
  const { app } = setup();
  const { agent, user } = await signup(app, 'ann@example.com', 'Ann');
  assert.equal((await agent.get('/api/me')).body.user.displayName, 'Ann');
  await agent.post('/api/logout').send({});
  assert.equal((await agent.get('/api/me')).body.user, null);

  const bad = await agent.post('/api/login').send({ email: 'ann@example.com', password: 'wrongpass' });
  assert.equal(bad.status, 401);
  const ok = await agent.post('/api/login').send({ email: 'ANN@example.com', password: 'password123' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.id, user.id);
});

test('signup validation and duplicate email', async () => {
  const { app } = setup();
  await signup(app, 'bob@example.com');
  const dup = await request(app).post('/api/signup').send({ email: 'Bob@Example.com', displayName: 'B', password: 'password123' });
  assert.equal(dup.status, 409);
  const short = await request(app).post('/api/signup').send({ email: 'c@example.com', displayName: 'C', password: 'short' });
  assert.equal(short.status, 400);
  const badEmail = await request(app).post('/api/signup').send({ email: 'nope', displayName: 'C', password: 'password123' });
  assert.equal(badEmail.status, 400);
});

test('writes must be JSON', async () => {
  const { app } = setup();
  const res = await request(app).post('/api/login').type('form').send('email=a&password=b');
  assert.equal(res.status, 415);
});

test('password reset flow', async () => {
  const { app, db, mails } = setup();
  const { agent: oldSession } = await signup(app, 'cat@example.com');

  const unknown = await request(app).post('/api/forgot-password').send({ email: 'nobody@example.com' });
  assert.equal(unknown.status, 200);
  assert.equal(mails.length, 0);

  await request(app).post('/api/forgot-password').send({ email: 'cat@example.com' });
  assert.equal(mails.length, 1);
  const token = new URL(mails[0].link.replace('/#/', '/')).searchParams.get('token');
  assert.ok(token);

  const reset = await request(app).post('/api/reset-password').send({ token, password: 'newpassword1' });
  assert.equal(reset.status, 200);

  const reuse = await request(app).post('/api/reset-password').send({ token, password: 'another12345' });
  assert.equal(reuse.status, 400);

  // Old session is signed out, old password no longer works, new one does.
  assert.equal((await oldSession.get('/api/me')).body.user, null);
  assert.equal((await request(app).post('/api/login').send({ email: 'cat@example.com', password: 'password123' })).status, 401);
  assert.equal((await request(app).post('/api/login').send({ email: 'cat@example.com', password: 'newpassword1' })).status, 200);

  // Expired token fails.
  await request(app).post('/api/forgot-password').send({ email: 'cat@example.com' });
  const token2 = new URL(mails[1].link.replace('/#/', '/')).searchParams.get('token');
  db.prepare('UPDATE password_resets SET expires_at = 0 WHERE used_at IS NULL').run();
  assert.equal((await request(app).post('/api/reset-password').send({ token: token2, password: 'newpassword2' })).status, 400);
});

test('forgot-password gives the same reply when sending fails', async () => {
  const db = openDb(':memory:');
  const app = createApp({ db, rateLimits: false, sendResetEmail: async () => { throw new Error('SES down'); } });
  await request(app).post('/api/signup').send({ email: 'dan@example.com', displayName: 'Dan', password: 'password123' });
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const known = await request(app).post('/api/forgot-password').send({ email: 'dan@example.com' });
    const unknown = await request(app).post('/api/forgot-password').send({ email: 'nobody@example.com' });
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(errors.length, 1);
  } finally {
    console.error = orig;
  }
});

test('groups, card privacy, editing, progress, leaderboard', async () => {
  const { app } = setup();
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const bob = await signup(app, 'bob@example.com', 'Bob');
  const eve = await signup(app, 'eve@example.com', 'Eve');

  assert.equal((await request(app).get('/api/groups')).status, 401);

  const created = await ann.agent.post('/api/groups').send({ name: 'Family' });
  assert.equal(created.status, 201);
  const { id, inviteCode } = created.body.group;
  assert.match(inviteCode, /^[A-Z2-9]{6}$/);

  // Before joining, Bob can't see the group. Cards are open to anyone signed in.
  assert.equal((await request(app).get(`/api/cards/${ann.user.id}`)).status, 401);
  assert.equal((await bob.agent.get(`/api/groups/${id}`)).status, 404);

  const join = await bob.agent.post('/api/groups/join').send({ code: inviteCode.toLowerCase() });
  assert.equal(join.status, 200);
  assert.equal((await bob.agent.get(`/api/cards/${ann.user.id}`)).status, 200);
  assert.equal((await eve.agent.get(`/api/cards/${ann.user.id}`)).status, 200);
  assert.equal((await bob.agent.post('/api/groups/join').send({ code: 'ZZZZZZ' })).status, 404);

  // Ann sets goals; free center can't be edited.
  assert.equal((await ann.agent.put('/api/squares/12').send({ text: 'x' })).status, 400);
  // Empty or whitespace-only goals are rejected.
  assert.equal((await ann.agent.put('/api/squares/0').send({ text: '' })).status, 400);
  assert.equal((await ann.agent.put('/api/squares/0').send({ text: '   ' })).status, 400);
  assert.equal((await ann.agent.put('/api/squares/0').send({})).status, 400);

  let res = await ann.agent.put('/api/squares/0').send({ text: 'Read 12 books', target: 12 });
  assert.equal(res.status, 200);
  assert.equal(res.body.card.squares.find((s) => s.position === 0).target, 12);

  res = await ann.agent.post('/api/squares/0/progress').send({ delta: 1 });
  assert.equal(res.body.card.squares[0].progress, 1);
  assert.equal(res.body.card.squares[0].completed_at, null);
  res = await ann.agent.post('/api/squares/0/progress').send({ value: 50 });
  assert.equal(res.body.card.squares[0].progress, 12, 'clamped to target');
  assert.ok(res.body.card.squares[0].completed_at);
  res = await ann.agent.post('/api/squares/0/progress').send({ delta: -1 });
  assert.equal(res.body.card.squares[0].completed_at, null);

  // Ann completes the top row: one bingo.
  for (const p of [0, 1, 2, 3, 4]) await ann.agent.post(`/api/squares/${p}/progress`).send({ done: true });
  // Bob completes 6 scattered squares, no lines.
  for (const p of [0, 1, 5, 6, 10, 23]) await bob.agent.post(`/api/squares/${p}/progress`).send({ done: true });

  const board = (await bob.agent.get(`/api/groups/${id}/leaderboard`)).body.group;
  assert.deepEqual(board.members.map((m) => [m.displayName, m.stats.completed, m.stats.bingos, m.rank]), [
    ['Ann', 5, 1, 1],
    ['Bob', 6, 0, 2],
  ]);

  // Groups list
  const list = (await bob.agent.get('/api/groups')).body.groups;
  assert.deepEqual(list.map((g) => [g.name, g.memberCount]), [['Family', 2]]);

  // Private goals: owner sees the text, group members see only that it's private and its status.
  res = await ann.agent.put('/api/squares/7').send({ text: 'Lose 10 lbs', target: 10, private: true });
  assert.equal(res.status, 200);
  assert.deepEqual(pick(res.body.card, 7), { text: 'Lose 10 lbs', private: true });
  await ann.agent.post('/api/squares/7/progress').send({ value: 4 });
  let seen = (await bob.agent.get(`/api/cards/${ann.user.id}`)).body.card.squares.find((s) => s.position === 7);
  assert.deepEqual([seen.text, seen.private, seen.progress, seen.target], ['', true, 4, 10]);
  assert.ok(!JSON.stringify((await bob.agent.get(`/api/groups/${id}`)).body).includes('Lose 10 lbs'));

  // Editing without the flag keeps it private; sending false makes it public.
  await ann.agent.put('/api/squares/7').send({ text: 'Lose 10 lbs', target: 10 });
  assert.equal(pick((await ann.agent.get('/api/cards/me')).body.card, 7).private, true);
  await ann.agent.put('/api/squares/7').send({ text: 'Lose 10 lbs', target: 10, private: false });
  seen = (await bob.agent.get(`/api/cards/${ann.user.id}`)).body.card.squares.find((s) => s.position === 7);
  assert.equal(seen.text, 'Lose 10 lbs');

  // Leaving removes access to the group.
  await bob.agent.post(`/api/groups/${id}/leave`).send({});
  assert.equal((await bob.agent.get(`/api/groups/${id}`)).status, 404);
});

test('reset emails: at most 5 per account per hour, same reply when limited', async () => {
  const { app, db, mails } = setup();
  await signup(app, 'eli@example.com');
  await signup(app, 'fay@example.com');
  const warn = console.warn;
  console.warn = () => {};
  try {
    const replies = [];
    for (let i = 0; i < 7; i++) {
      replies.push((await request(app).post('/api/forgot-password').send({ email: 'eli@example.com' })).body);
    }
    assert.equal(mails.length, 5);
    assert.ok(replies.every((r) => JSON.stringify(r) === JSON.stringify(replies[0])));

    // Another account isn't affected.
    await request(app).post('/api/forgot-password').send({ email: 'fay@example.com' });
    assert.equal(mails.length, 6);

    // Once the hour has passed, eli can get emails again.
    db.prepare('UPDATE password_resets SET created_at = created_at - 3600001, expires_at = expires_at - 3600001').run();
    await request(app).post('/api/forgot-password').send({ email: 'eli@example.com' });
    assert.equal(mails.length, 7);
  } finally {
    console.warn = warn;
  }
});

test('a person can create at most 20 groups', async () => {
  const { app } = setup();
  const { agent } = await signup(app, 'gus@example.com');
  for (let i = 0; i < 20; i++) {
    assert.equal((await agent.post('/api/groups').send({ name: `G${i}` })).status, 201);
  }
  const res = await agent.post('/api/groups').send({ name: 'One too many' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /20 groups/);
});

test('security headers and rate limits', async () => {
  const db = openDb(':memory:');
  const app = createApp({ db, rateLimits: true });
  const page = await request(app).get('/');
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);

  const { agent } = await signup(app, 'hal@example.com');
  let last;
  for (let i = 0; i < 11; i++) last = await agent.post('/api/groups/join').send({ code: 'ZZZZZZ' });
  assert.equal(last.status, 429, 'join attempts are limited to 10 per 15 minutes');
});

test('family cards: managed by one person, in all their groups', async () => {
  const { app, db, mails } = setup();
  const mom = await signup(app, 'sis@example.com', 'Sis');
  const uncle = await signup(app, 'max@example.com', 'Max');

  const fam = (await mom.agent.post('/api/groups').send({ name: 'Family' })).body.group;
  await uncle.agent.post('/api/groups/join').send({ code: fam.inviteCode });

  // Add Leo: he joins every group mom is in.
  let res = await mom.agent.post('/api/profiles').send({ displayName: 'Leo' });
  assert.equal(res.status, 201);
  const leo = res.body.profile.id;
  assert.deepEqual((await mom.agent.get('/api/me')).body.user.profiles, [{ id: leo, displayName: 'Leo' }]);
  let members = (await uncle.agent.get(`/api/groups/${fam.id}`)).body.group.members.map((m) => m.displayName).sort();
  assert.deepEqual(members, ['Leo', 'Max', 'Sis']);

  // Mom creates another group and joins a third: Leo follows.
  const school = (await mom.agent.post('/api/groups').send({ name: 'School' })).body.group;
  const friends = (await uncle.agent.post('/api/groups').send({ name: 'Friends' })).body.group;
  await mom.agent.post('/api/groups/join').send({ code: friends.inviteCode });
  const inGroup = (gid) => !!db.prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?').get(gid, leo);
  assert.ok(inGroup(school.id) && inGroup(friends.id));

  // Mom edits Leo's card, including a private goal only she can read.
  res = await mom.agent.put(`/api/cards/${leo}/squares/0`).send({ text: 'Learn to ride a bike', private: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.card.editable, true);
  assert.equal(res.body.card.squares[0].text, 'Learn to ride a bike');
  res = await mom.agent.post(`/api/cards/${leo}/squares/0/progress`).send({ done: true });
  assert.equal(res.body.card.stats.completed, 1);
  // Mom's own card is untouched.
  assert.equal((await mom.agent.get('/api/cards/me')).body.card.stats.completed, 0);

  // Max can see Leo's card but not edit it, and the private goal is hidden.
  const seen = (await uncle.agent.get(`/api/cards/${leo}`)).body.card;
  assert.equal(seen.editable, false);
  assert.equal(seen.squares[0].text, '');
  assert.equal((await uncle.agent.put(`/api/cards/${leo}/squares/1`).send({ text: 'x' })).status, 403);
  assert.equal((await uncle.agent.post(`/api/cards/${leo}/squares/0/progress`).send({ done: false })).status, 403);
  assert.equal((await uncle.agent.put(`/api/profiles/${leo}`).send({ displayName: 'Hacked' })).status, 404);
  assert.equal((await uncle.agent.delete(`/api/profiles/${leo}`).send({})).status, 404);

  // Mom leaves Friends: Leo leaves too. Friends still has Max, so it stays.
  await mom.agent.post(`/api/groups/${friends.id}/leave`).send({});
  assert.ok(!inGroup(friends.id));
  assert.ok(db.prepare('SELECT 1 FROM groups WHERE id = ?').get(friends.id));
  // Mom leaves School: only Leo would be left, so the group is deleted.
  await mom.agent.post(`/api/groups/${school.id}/leave`).send({});
  assert.ok(!db.prepare('SELECT 1 FROM groups WHERE id = ?').get(school.id));

  // A family card can't sign in or get reset emails.
  assert.equal((await request(app).post('/api/login').send({ email: '', password: '' })).status, 401);
  const before = mails.length;
  await request(app).post('/api/forgot-password').send({ email: '' });
  assert.equal(mails.length, before);

  // Rename, then remove: his card and memberships go with him.
  res = await mom.agent.put(`/api/profiles/${leo}`).send({ displayName: 'Leo J' });
  assert.equal(res.body.profiles[0].displayName, 'Leo J');
  res = await mom.agent.delete(`/api/profiles/${leo}`).send({});
  assert.deepEqual(res.body.profiles, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM squares WHERE user_id = ?').get(leo).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM group_members WHERE user_id = ?').get(leo).n, 0);
  assert.equal((await uncle.agent.get(`/api/cards/${leo}`)).status, 404);
});

test('everyone group: includes every user, and any card can be opened but not edited', async () => {
  const { app } = setup();
  assert.equal((await request(app).get('/api/groups/everyone')).status, 401);
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const bob = await signup(app, 'bob@example.com', 'Bob');
  const eve = await signup(app, 'eve@example.com', 'Eve');
  await bob.agent.post('/api/profiles').send({ displayName: 'Leo' });
  const fam = (await ann.agent.post('/api/groups').send({ name: 'Fam' })).body.group;
  await bob.agent.post('/api/groups/join').send({ code: fam.inviteCode });
  await bob.agent.put('/api/squares/0').send({ text: 'Secret plan' });
  await bob.agent.post('/api/squares/0/progress').send({ done: true });
  await bob.agent.put('/api/squares/1').send({ text: 'Hidden wish', private: true });

  const list = (await ann.agent.get('/api/groups')).body;
  assert.deepEqual(list.everyone, { id: 'everyone', name: 'Everyone', global: true, memberCount: 4 });
  assert.deepEqual(list.groups.map((g) => g.name), ['Fam']);

  const res = await ann.agent.get('/api/groups/everyone');
  assert.deepEqual(res.body.group.members.map((m) => [m.displayName, m.rank]),
    [['Bob', 1], ['Ann', 2], ['Eve', 3], ['Leo', 4]]);
  assert.ok(!res.text.includes('Secret plan') && !res.text.includes('@example.com'));

  // Eve shares no regular group with Bob: she can read his card, minus private goals, and can't change it.
  const seen = await eve.agent.get(`/api/cards/${bob.user.id}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.card.editable, false);
  assert.deepEqual(pick(seen.body.card, 0), { text: 'Secret plan', private: false });
  assert.deepEqual(pick(seen.body.card, 1), { text: '', private: true });
  assert.equal((await eve.agent.put(`/api/cards/${bob.user.id}/squares/0`).send({ text: 'x' })).status, 403);
  assert.equal((await eve.agent.get('/api/cards/9999')).status, 404);

  // Nobody can leave it.
  await ann.agent.post('/api/groups/everyone/leave').send({});
  assert.equal((await ann.agent.get('/api/groups/everyone')).body.group.members.length, 4);
  assert.equal((await ann.agent.get('/api/groups')).body.groups.length, 1);
});

test('at most 10 family cards per account', async () => {
  const { app } = setup();
  const { agent } = await signup(app, 'big@example.com');
  for (let i = 0; i < 10; i++) assert.equal((await agent.post('/api/profiles').send({ displayName: `Kid ${i}` })).status, 201);
  assert.equal((await agent.post('/api/profiles').send({ displayName: 'One more' })).status, 400);
});

test('migration keeps existing data from the old users table', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const Database = require('better-sqlite3');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-')), 'old.db');
  const old = new Database(file);
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL, session_version INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE groups (id INTEGER PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE group_members (group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, user_id));
    INSERT INTO users (id, email, display_name, password_hash) VALUES (7, 'a@example.com', 'Ann', 'h');
    INSERT INTO groups (id, name, invite_code, created_by) VALUES (3, 'Fam', 'ABCDEF', 7);
    INSERT INTO group_members (group_id, user_id) VALUES (3, 7);
  `);
  old.close();

  const db = openDb(file);
  assert.deepEqual(db.prepare('SELECT id, email, display_name, managed_by FROM users').all(),
    [{ id: 7, email: 'a@example.com', display_name: 'Ann', managed_by: null }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM group_members').get().n, 1);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  // Deleting the user still cascades to memberships (the foreign keys survived the rebuild).
  db.prepare('DELETE FROM groups').run();
  db.prepare('DELETE FROM users WHERE id = 7').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM group_members').get().n, 0);
  db.close();
});

test('shuffle moves goals around but keeps each goal with its progress', async () => {
  const app = createApp({ db: openDb(':memory:'), rateLimits: false, sendResetEmail: async () => {}, now: () => Date.UTC(2026, 10, 30) });
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const bob = await signup(app, 'bob@example.com', 'Bob');
  const group = (await ann.agent.post('/api/groups').send({ name: 'Fam' })).body.group;
  await bob.agent.post('/api/groups/join').send({ code: group.inviteCode });

  const positions = [...Array(25).keys()].filter((p) => p !== 12);
  for (const p of positions) {
    await ann.agent.put(`/api/squares/${p}`).send({ text: `Goal ${p}`, target: p + 1, private: p === 3 });
  }
  await ann.agent.post('/api/squares/3/progress').send({ done: true });
  await ann.agent.post('/api/squares/5/progress').send({ value: 2 });

  const summary = (card) => card.squares.filter((s) => s.position !== 12)
    .map((s) => `${s.text}|${s.target}|${s.progress}|${s.private}|${!!s.completed_at}`).sort();
  const before = (await ann.agent.get('/api/cards/me')).body.card;

  let moved = false;
  let after;
  for (let i = 0; i < 5 && !moved; i++) {
    const res = await ann.agent.post(`/api/cards/${ann.user.id}/shuffle`).send({});
    assert.equal(res.status, 200);
    after = res.body.card;
    moved = after.squares.some((s) => s.position !== 12 && s.text !== `Goal ${s.position}`);
  }
  assert.ok(moved, 'goals should move');
  assert.deepEqual(summary(after), summary(before));
  assert.equal(after.stats.completed, 1);

  // Only the owner can shuffle.
  assert.equal((await bob.agent.post(`/api/cards/${ann.user.id}/shuffle`).send({})).status, 403);
});

test('shuffle is closed once the year starts', async () => {
  const db = openDb(':memory:');
  let time = Date.UTC(2027, 0, 1, 11, 59);
  const app = createApp({ db, rateLimits: false, sendResetEmail: async () => {}, now: () => time });
  const ann = await signup(app, 'ann@example.com', 'Ann');
  assert.equal((await ann.agent.post('/api/squares/shuffle').send({})).status, 200);
  time = Date.UTC(2027, 0, 1, 12);
  assert.equal((await ann.agent.post('/api/squares/shuffle').send({})).status, 403);
});

test('manual reset links: longer-lived, one use, and outside the email limits', async () => {
  const { app, db, mails } = setup();
  const { user } = await signup(app, 'ivy@example.com', 'Ivy');
  const { createResetToken } = require('../server/resets');

  // Five emailed links use up the hourly limit...
  for (let i = 0; i < 5; i++) await request(app).post('/api/forgot-password').send({ email: 'ivy@example.com' });
  assert.equal(mails.length, 5);
  // ...but a hand-made 24-hour link still works.
  const token = createResetToken(db, user.id, { ttlMs: 24 * 3600 * 1000, manual: true });
  db.prepare('UPDATE password_resets SET created_at = created_at - 2 * 3600000 WHERE manual = 1').run(); // 2 hours later
  assert.equal((await request(app).post('/api/reset-password').send({ token, password: 'brand-new-pass' })).status, 200);
  assert.equal((await request(app).post('/api/reset-password').send({ token, password: 'another-pass1' })).status, 400);
  assert.equal((await request(app).post('/api/login').send({ email: 'ivy@example.com', password: 'brand-new-pass' })).status, 200);

  // Hand-made links don't count toward the emailed limit.
  const warn = console.warn; console.warn = () => {};
  try {
    db.prepare('UPDATE password_resets SET created_at = created_at - 3600001 WHERE manual = 0').run();
    for (let i = 0; i < 3; i++) createResetToken(db, user.id, { manual: true });
    await request(app).post('/api/forgot-password').send({ email: 'ivy@example.com' });
    assert.equal(mails.length, 6);
  } finally { console.warn = warn; }
});
