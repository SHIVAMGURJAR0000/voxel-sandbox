// Optional Postgres-backed persistence - a completely separate local
// database from anything else on this machine (own container, own volume,
// own port 55432, own throwaway credentials; see docker-compose.yml). This
// module is the only thing that talks to it directly.
//
// If Postgres isn't reachable (Docker Desktop not started, container not
// up, etc.), init() resolves to false and every write function below just
// no-ops - the server always keeps working via persistence.js's file-based
// fallback. This DB only makes things sturdier/adds a real cross-restart
// arcade leaderboard when it happens to be running, it's never required.
import pg from 'pg';

const DB_URL = process.env.MC_DATABASE_URL
  || 'postgres://minecraft_clone:minecraft_clone_local_dev_only@localhost:55432/minecraft_clone';

let pool = null;
let available = false;

// A hosted/serverless Postgres (Neon, ...) can take several seconds to wake up, so the
// timeout and the number of start-up attempts are configurable. In production a database
// that cannot be reached at boot is fatal (the process exits and the platform restarts it)
// instead of silently falling back to a local file the platform would throw away.
const CONNECT_TIMEOUT_MS = Number(process.env.MC_DB_CONNECT_TIMEOUT_MS) || 2000;
const PRODUCTION = process.env.NODE_ENV === 'production';

export async function initDb() {
  if (available && pool) return true; // already connected (every persistent room calls this)
  const attempts = PRODUCTION ? 6 : 1;
  for (let i = 1; i <= attempts; i++) {
    if (await tryInit()) return true;
    if (i < attempts) await new Promise((r) => setTimeout(r, 3000));
  }
  if (PRODUCTION) {
    console.error('[db] Postgres is unreachable and NODE_ENV=production: exiting so the platform restarts us, rather than running without persistence.');
    process.exit(1);
  }
  return false;
}

async function tryInit() {
  try {
    if (pool) { try { await pool.end(); } catch { /* old pool already dead */ } }
    pool = new pg.Pool({ connectionString: DB_URL, connectionTimeoutMillis: CONNECT_TIMEOUT_MS, max: 5, keepAlive: true });
    // The database (or Neon's pooler) closing an idle connection is normal, not fatal: without a
    // listener Node treats this event as an uncaught error and kills the whole server.
    pool.on('error', (e) => console.warn(`[db] idle connection dropped (${e.code || e.message}); a new one is opened on demand`));
    await pool.query('SELECT 1');
    // `server_id` scopes world_edits/arcade_stats/player_profiles to one
    // physical game server (see index.js's --name arg) - added via ALTER
    // rather than only in CREATE TABLE so a database from before multiple
    // servers existed upgrades in place instead of needing a wipe. The
    // primary key is dropped and re-added on every boot to fold server_id
    // into it; this is idempotent (safe to repeat) and cheap at dev scale.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS world_edits (
        chunk_key  TEXT NOT NULL,
        block_key  TEXT NOT NULL,
        block_id   INTEGER NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (chunk_key, block_key)
      );
    `);
    await pool.query(`ALTER TABLE world_edits ADD COLUMN IF NOT EXISTS server_id TEXT NOT NULL DEFAULT 'default';`);
    await pool.query(`ALTER TABLE world_edits DROP CONSTRAINT IF EXISTS world_edits_pkey;`);
    await pool.query(`ALTER TABLE world_edits ADD PRIMARY KEY (server_id, chunk_key, block_key);`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS arcade_stats (
        username   TEXT PRIMARY KEY,
        kills      INTEGER NOT NULL DEFAULT 0,
        deaths     INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await pool.query(`ALTER TABLE arcade_stats ADD COLUMN IF NOT EXISTS server_id TEXT NOT NULL DEFAULT 'default';`);
    await pool.query(`ALTER TABLE arcade_stats DROP CONSTRAINT IF EXISTS arcade_stats_pkey;`);
    await pool.query(`ALTER TABLE arcade_stats ADD PRIMARY KEY (server_id, username);`);

    // Persistent survival player profiles (position/health/hunger/
    // inventory), keyed by username - previously multiplayer survival
    // players always spawned fresh with no server-remembered state at
    // all, unlike a real Minecraft server where your inventory/location
    // persist across logins. Solo play still additionally uses its own
    // browser localStorage save (storage.js) regardless of this table.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS player_profiles (
        username    TEXT PRIMARY KEY,
        x           DOUBLE PRECISION NOT NULL,
        y           DOUBLE PRECISION NOT NULL,
        z           DOUBLE PRECISION NOT NULL,
        yaw         DOUBLE PRECISION NOT NULL DEFAULT 0,
        pitch       DOUBLE PRECISION NOT NULL DEFAULT 0,
        health      DOUBLE PRECISION NOT NULL DEFAULT 20,
        hunger      DOUBLE PRECISION NOT NULL DEFAULT 20,
        inventory   JSONB NOT NULL DEFAULT '[]',
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await pool.query(`ALTER TABLE player_profiles ADD COLUMN IF NOT EXISTS server_id TEXT NOT NULL DEFAULT 'default';`);
    await pool.query(`ALTER TABLE player_profiles DROP CONSTRAINT IF EXISTS player_profiles_pkey;`);
    await pool.query(`ALTER TABLE player_profiles ADD PRIMARY KEY (server_id, username);`);

    // User accounts (see registry.js) - shared across every game server,
    // not scoped by server_id, since one account should log into any of
    // them. Passwords are never stored in plain text: scrypt (Node's
    // built-in crypto, no extra dependency) with a random salt per user.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        username      TEXT PRIMARY KEY,
        salt          TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // Block entities and other per-room state: chest contents, bred animals.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS room_state (
        server_id  TEXT NOT NULL,
        key        TEXT NOT NULL,
        value      JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (server_id, key)
      );
    `);

    available = true;
    console.log('[db] connected to Postgres');
    return true;
  } catch (e) {
    available = false;
    console.warn(`[db] Postgres not reachable (${e.code || e.message || e}) - falling back to server/data/world.json for world edits, and no cross-session player/arcade persistence.`);
    return false;
  }
}

export function isAvailable() {
  return available;
}

export async function loadAllWorldEdits(serverId = 'default') {
  const { rows } = await pool.query('SELECT chunk_key, block_key, block_id FROM world_edits WHERE server_id = $1', [serverId]);
  return rows;
}

// Full-resync upsert of every currently-known edit, matching the same
// "rewrite everything on the dirty timer" semantics the JSON file fallback
// already used (see persistence.js) - simpler and consistent, and fine at
// the scale a locally-hosted world actually reaches.
export async function saveAllWorldEdits(editsMap, serverId = 'default') {
  if (!available) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [chunkKey, blockMap] of editsMap) {
      for (const [blockKey, blockId] of blockMap) {
        await client.query(
          `INSERT INTO world_edits (server_id, chunk_key, block_key, block_id, updated_at) VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (server_id, chunk_key, block_key) DO UPDATE SET block_id = $4, updated_at = now()`,
          [serverId, chunkKey, blockKey, blockId]
        );
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    console.warn('[db] saveAllWorldEdits failed:', e.message);
  } finally {
    client.release();
  }
}

export async function loadRoomState(serverId) {
  const { rows } = await pool.query('SELECT key, value FROM room_state WHERE server_id = $1', [serverId]);
  return rows;
}

/** entries: [[key, value]]; a null value deletes the key. Returns false if it failed. */
export async function saveRoomState(entries, serverId) {
  if (!available) return false;
  try {
    for (const [key, value] of entries) {
      if (value === null) {
        await pool.query('DELETE FROM room_state WHERE server_id = $1 AND key = $2', [serverId, key]);
      } else {
        await pool.query(
          `INSERT INTO room_state (server_id, key, value, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (server_id, key) DO UPDATE SET value = $3, updated_at = now()`,
          [serverId, key, JSON.stringify(value)]
        );
      }
    }
    return true;
  } catch (e) {
    console.warn('[db] saveRoomState failed:', e.message);
    return false;
  }
}

export async function loadArcadeStats(serverId = 'default') {
  if (!available) return [];
  const { rows } = await pool.query('SELECT username, kills, deaths FROM arcade_stats WHERE server_id = $1', [serverId]);
  return rows;
}

export async function saveArcadeStat(username, kills, deaths, serverId = 'default') {
  if (!available) return;
  try {
    await pool.query(
      `INSERT INTO arcade_stats (server_id, username, kills, deaths, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (server_id, username) DO UPDATE SET kills = $3, deaths = $4, updated_at = now()`,
      [serverId, username, kills, deaths]
    );
  } catch (e) {
    console.warn('[db] saveArcadeStat failed:', e.message);
  }
}

export async function loadPlayerProfile(username, serverId = 'default') {
  if (!available) return null;
  try {
    const { rows } = await pool.query('SELECT * FROM player_profiles WHERE server_id = $1 AND username = $2', [serverId, username]);
    return rows[0] || null;
  } catch (e) {
    console.warn('[db] loadPlayerProfile failed:', e.message);
    return null;
  }
}

export async function savePlayerProfile(username, profile, serverId = 'default') {
  if (!available) return;
  try {
    await pool.query(
      `INSERT INTO player_profiles (server_id, username, x, y, z, yaw, pitch, health, hunger, inventory, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (server_id, username) DO UPDATE SET
         x = $3, y = $4, z = $5, yaw = $6, pitch = $7, health = $8, hunger = $9, inventory = $10, updated_at = now()`,
      [serverId, username, profile.x, profile.y, profile.z, profile.yaw, profile.pitch, profile.health, profile.hunger, JSON.stringify(profile.inventory || [])]
    );
  } catch (e) {
    console.warn('[db] savePlayerProfile failed:', e.message);
  }
}

// ---- User accounts (see registry.js) ----

export async function getUserByUsername(username) {
  if (!available) return null;
  const { rows } = await pool.query('SELECT username, salt, password_hash FROM users WHERE username = $1', [username]);
  return rows[0] || null;
}

export async function createUser(username, salt, passwordHash) {
  if (!available) throw new Error('Database not available');
  await pool.query(
    'INSERT INTO users (username, salt, password_hash) VALUES ($1, $2, $3)',
    [username, salt, passwordHash]
  );
}
