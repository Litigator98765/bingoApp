const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createApp } = require('../server/app');
const { openDb } = require('../server/db');
const { stripJpegMetadata, MAX_PER_GOAL } = require('../server/photos');

// A tiny JPEG-shaped file: start, an EXIF segment holding "GPS", a JFIF segment, then image data.
const seg = (marker, payload) => {
  const b = Buffer.alloc(4);
  b[0] = 0xff; b[1] = marker; b.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([b, payload]);
};
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  seg(0xe1, Buffer.from('Exif\0\0GPS 40.7N 74.0W')),
  seg(0xe0, Buffer.from('JFIF\0')),
  Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]),
]);

function setup() {
  const db = openDb(':memory:');
  const photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-photos-'));
  // Fixed clock before Jan 1, so shuffling is still open.
  const app = createApp({ db, rateLimits: false, sendResetEmail: async () => {}, photosDir, now: () => Date.UTC(2026, 11, 1) });
  return { app, db, photosDir };
}

async function signup(app, email, name) {
  const agent = request.agent(app);
  const res = await agent.post('/api/signup').send({ email, displayName: name, password: 'password123' });
  assert.equal(res.status, 201, res.text);
  return { agent, user: res.body.user };
}

const upload = (agent, url, body = JPEG) => agent.post(url).set('Content-Type', 'image/jpeg').send(body);
const photosAt = async (agent, userId, pos) =>
  (await agent.get(`/api/cards/${userId}`)).body.card.squares.find((s) => s.position === pos).photos;

test('metadata is stripped and non-JPEGs are refused', () => {
  const out = stripJpegMetadata(JPEG);
  assert.ok(!out.includes('GPS') && out.includes('JFIF'));
  assert.equal(stripJpegMetadata(Buffer.from('<svg></svg>')), null);
  assert.equal(stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0])), null); // segment runs past the end
});

test('owner adds and removes photos; others can view but not change them', async () => {
  const { app, photosDir } = setup();
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const bob = await signup(app, 'bob@example.com', 'Bob');

  assert.equal((await upload(ann.agent, '/api/squares/0/photos')).status, 400); // no goal yet
  await ann.agent.put('/api/squares/0').send({ text: 'Run a 5K' });
  const added = await upload(ann.agent, '/api/squares/0/photos');
  assert.equal(added.status, 201, added.text);
  const [id] = added.body.photos;
  assert.deepEqual(await photosAt(ann.agent, ann.user.id, 0), [id]);
  assert.deepEqual(await photosAt(bob.agent, ann.user.id, 0), [id]);

  // Stored and served without the location data.
  const seen = await bob.agent.get(`/api/photos/${id}`).buffer(true).parse((res, cb) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  assert.equal(seen.status, 200);
  assert.equal(seen.headers['content-type'], 'image/jpeg');
  assert.ok(!seen.body.includes('GPS') && seen.body.includes('JFIF'));
  assert.equal(fs.readdirSync(photosDir).length, 1);

  // Bob can't add to or remove from Ann's card; signed-out people see nothing.
  assert.equal((await upload(bob.agent, `/api/cards/${ann.user.id}/squares/0/photos`)).status, 403);
  assert.equal((await bob.agent.delete(`/api/photos/${id}`).send({})).status, 403);
  assert.equal((await request(app).get(`/api/photos/${id}`)).status, 401);

  // Not a JPEG, wrong content type, or too big.
  assert.equal((await upload(ann.agent, '/api/squares/0/photos', Buffer.from('hello'))).status, 400);
  assert.equal((await ann.agent.post('/api/squares/0/photos').set('Content-Type', 'image/png').send(JPEG)).status, 415);
  assert.equal((await upload(ann.agent, '/api/squares/0/photos', Buffer.alloc(3 * 1024 * 1024))).status, 413);

  const removed = await ann.agent.delete(`/api/photos/${id}`).send({});
  assert.deepEqual(removed.body.photos, []);
  assert.equal((await bob.agent.get(`/api/photos/${id}`)).status, 404);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.readdirSync(photosDir).length, 0);
});

test('photos on private goals are only visible to the owner', async () => {
  const { app } = setup();
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const bob = await signup(app, 'bob@example.com', 'Bob');
  await ann.agent.put('/api/squares/3').send({ text: 'Secret', private: true });
  const [id] = (await upload(ann.agent, '/api/squares/3/photos')).body.photos;
  assert.deepEqual(await photosAt(ann.agent, ann.user.id, 3), [id]);
  assert.equal((await ann.agent.get(`/api/photos/${id}`)).status, 200);
  assert.deepEqual(await photosAt(bob.agent, ann.user.id, 3), []);
  assert.equal((await bob.agent.get(`/api/photos/${id}`)).status, 404);

  // Making the goal public again shows them.
  await ann.agent.put('/api/squares/3').send({ text: 'Secret', private: false });
  assert.equal((await bob.agent.get(`/api/photos/${id}`)).status, 200);
});

test('family cards, the per-goal limit, and photos follow their goal on shuffle', async () => {
  const { app, db } = setup();
  const ann = await signup(app, 'ann@example.com', 'Ann');
  const leo = (await ann.agent.post('/api/profiles').send({ displayName: 'Leo' })).body.profile.id;
  await ann.agent.put(`/api/cards/${leo}/squares/5`).send({ text: 'Learn to swim' });
  assert.equal((await upload(ann.agent, `/api/cards/${leo}/squares/5/photos`)).status, 201);

  for (let i = 1; i < MAX_PER_GOAL; i++) await upload(ann.agent, `/api/cards/${leo}/squares/5/photos`);
  assert.equal((await upload(ann.agent, `/api/cards/${leo}/squares/5/photos`)).status, 400);

  for (let p = 0; p < 25; p++) if (p !== 12 && p !== 5) await ann.agent.put(`/api/cards/${leo}/squares/${p}`).send({ text: `Goal ${p}` });
  const before = await photosAt(ann.agent, leo, 5);
  let card;
  do { card = (await ann.agent.post(`/api/cards/${leo}/shuffle`).send({})).body.card; }
  while (card.squares.find((s) => s.position === 5).text === 'Learn to swim');
  const swim = card.squares.find((s) => s.text === 'Learn to swim');
  assert.deepEqual(swim.photos, before);
  assert.equal(card.squares.filter((s) => s.photos.length).length, 1);

  // Deleting the family card removes its photo rows.
  await ann.agent.delete(`/api/profiles/${leo}`).send({});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM photos').get().n, 0);
});
