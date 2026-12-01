const FREE_POSITION = 12;

const LINES = [];
for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);

function isDone(sq) {
  return sq.progress >= sq.target;
}

// squares: array of {position, target, progress, text}. The free center is always done.
function computeStats(squares) {
  const done = new Set([FREE_POSITION]);
  let partial = 0;
  for (const sq of squares) {
    if (sq.position === FREE_POSITION) continue;
    if (isDone(sq)) done.add(sq.position);
    else partial += Math.min(sq.progress / sq.target, 1);
  }
  const completedLines = LINES.filter((line) => line.every((p) => done.has(p)));
  return {
    completed: done.size - 1, // free space doesn't count as a goal
    total: 24,
    bingos: completedLines.length,
    lines: completedLines,
    donePositions: [...done].sort((a, b) => a - b),
    partial,
  };
}

function rankMembers(members) {
  return [...members].sort(
    (a, b) =>
      b.stats.bingos - a.stats.bingos ||
      b.stats.completed - a.stats.completed ||
      b.stats.partial - a.stats.partial ||
      a.displayName.localeCompare(b.displayName)
  );
}

module.exports = { computeStats, rankMembers, LINES, FREE_POSITION };
