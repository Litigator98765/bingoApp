const Database = require('better-sqlite3');

const YEAR = 2027;
const FREE_POSITION = 12;

// email and password_hash are NULL for managed profiles (e.g. a child whose card a parent runs);
// managed_by points at the parent's account.
const USERS_COLUMNS = `
      id INTEGER PRIMARY KEY,
      email TEXT UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT,
      session_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      managed_by INTEGER REFERENCES users(id) ON DELETE CASCADE`;

// Older databases had NOT NULL email/password and no managed_by. SQLite can't relax NOT NULL
// in place, so copy the table into the new shape, keeping every row and id.
function migrateUsers(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all();
  if (cols.some((c) => c.name === 'managed_by')) return;
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE users_new (${USERS_COLUMNS});`);
      db.exec(`INSERT INTO users_new (id, email, display_name, password_hash, session_version, created_at)
               SELECT id, email, display_name, password_hash, session_version, created_at FROM users;`);
      db.exec('DROP TABLE users; ALTER TABLE users_new RENAME TO users;');
      const problems = db.prepare('PRAGMA foreign_key_check').all();
      if (problems.length) throw new Error(`users migration broke ${problems.length} references`);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function openDb(path = process.env.DB_PATH || 'bingo.db') {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (${USERS_COLUMNS}
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      manual INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS group_members (
      group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS squares (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      year INTEGER NOT NULL,
      position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 24),
      text TEXT NOT NULL DEFAULT '',
      target INTEGER NOT NULL DEFAULT 1 CHECK (target >= 1),
      progress INTEGER NOT NULL DEFAULT 0 CHECK (progress >= 0),
      completed_at TEXT,
      private INTEGER NOT NULL DEFAULT 0,
      UNIQUE (user_id, year, position)
    );
  `);
  // Databases made before private goals existed need the new column.
  const cols = db.prepare('PRAGMA table_info(squares)').all().map((c) => c.name);
  if (!cols.includes('private')) db.exec('ALTER TABLE squares ADD COLUMN private INTEGER NOT NULL DEFAULT 0');
  migrateUsers(db);
  // Reset links made before these columns existed were all emailed, 1-hour links.
  const resetCols = db.prepare('PRAGMA table_info(password_resets)').all().map((c) => c.name);
  if (!resetCols.includes('created_at')) {
    db.exec(`ALTER TABLE password_resets ADD COLUMN created_at INTEGER;
             ALTER TABLE password_resets ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
             UPDATE password_resets SET created_at = expires_at - 3600000;`);
  }
  return db;
}

function createCard(db, userId, year = YEAR) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO squares (user_id, year, position) VALUES (?, ?, ?)'
  );
  for (let pos = 0; pos < 25; pos++) {
    if (pos !== FREE_POSITION) insert.run(userId, year, pos);
  }
}

function getSquares(db, userId, year = YEAR) {
  return db
    .prepare(
      'SELECT position, text, target, progress, completed_at, private FROM squares WHERE user_id = ? AND year = ? ORDER BY position'
    )
    .all(userId, year)
    .map((sq) => ({ ...sq, private: !!sq.private }));
}

// Can viewerId edit cardUserId's card? Their own, or a profile they manage.
function canEdit(db, viewerId, cardUserId) {
  if (viewerId === cardUserId) return true;
  return !!db.prepare('SELECT 1 FROM users WHERE id = ? AND managed_by = ?').get(cardUserId, viewerId);
}

// Managed profiles are always in exactly the same groups as the person who manages them.
function syncManagedMemberships(db, parentId) {
  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO group_members (group_id, user_id)
       SELECT m.group_id, u.id FROM group_members m JOIN users u ON u.managed_by = m.user_id
       WHERE m.user_id = ?`
    ).run(parentId);
    db.prepare(
      `DELETE FROM group_members
       WHERE user_id IN (SELECT id FROM users WHERE managed_by = ?)
         AND group_id NOT IN (SELECT group_id FROM group_members WHERE user_id = ?)`
    ).run(parentId, parentId);
  })();
}

module.exports = { openDb, createCard, getSquares, canEdit, syncManagedMemberships, YEAR, FREE_POSITION };
