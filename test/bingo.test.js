const test = require('node:test');
const assert = require('node:assert');
const { computeStats, rankMembers } = require('../server/bingo');

const card = (doneSet, extra = {}) =>
  Array.from({ length: 25 }, (_, p) => p)
    .filter((p) => p !== 12)
    .map((p) => ({ position: p, target: extra[p]?.target ?? 1, progress: extra[p]?.progress ?? (doneSet.has(p) ? 1 : 0) }));

test('empty card has no bingos', () => {
  const s = computeStats(card(new Set()));
  assert.equal(s.completed, 0);
  assert.equal(s.bingos, 0);
});

test('a full row is a bingo', () => {
  assert.equal(computeStats(card(new Set([0, 1, 2, 3, 4]))).bingos, 1);
});

test('middle row and column use the free center', () => {
  assert.equal(computeStats(card(new Set([10, 11, 13, 14]))).bingos, 1);
  assert.equal(computeStats(card(new Set([2, 7, 17, 22]))).bingos, 1);
});

test('both diagonals use the free center', () => {
  const s = computeStats(card(new Set([0, 6, 18, 24, 4, 8, 16, 20])));
  assert.equal(s.bingos, 2);
  assert.equal(s.completed, 8);
});

test('full card is 12 bingos and 24 goals', () => {
  const all = new Set(Array.from({ length: 25 }, (_, i) => i));
  const s = computeStats(card(all));
  assert.equal(s.bingos, 12);
  assert.equal(s.completed, 24);
});

test('progress goals count as done only when target reached', () => {
  const s = computeStats(card(new Set(), { 0: { target: 12, progress: 6 }, 1: { target: 3, progress: 3 } }));
  assert.equal(s.completed, 1);
  assert.equal(s.partial, 0.5);
});

test('ranking: bingos, then completed, then partial', () => {
  const m = (name, bingos, completed, partial) => ({ displayName: name, stats: { bingos, completed, partial } });
  const ranked = rankMembers([m('A', 0, 10, 0), m('B', 1, 5, 0), m('C', 0, 10, 0.5)]);
  assert.deepEqual(ranked.map((x) => x.displayName), ['B', 'C', 'A']);
});
