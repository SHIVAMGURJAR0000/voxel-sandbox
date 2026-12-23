// Server-side world persistence. Backend is picked once at init(): Postgres
// (see db.js) when reachable, otherwise the original JSON diff-log file -
// same shape src/storage.js already uses client-side for localStorage. The
// in-memory `edits` Map is the live source of truth either way; the two
// backends only differ in where saveIfDirty()/init() read and write it.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { initDb, isAvailable, loadAllWorldEdits, saveAllWorldEdits, loadRoomState, saveRoomState } from './db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, 'data');

export class Persistence {
  // `serverId` isolates this instance's world from any other game server
  // sharing the same Postgres database (see db.js's server_id columns) or,
  // in the file fallback, gives it its own world-<id>.json instead of every
  // server instance reading/writing the same file.
  // `ephemeral` keeps the edit log in memory only: nothing is read at init()
  // and saveIfDirty() writes nothing. Used for player-created rooms, which the
  // hub deletes when they sit empty - saving them would leave orphan files/rows.
  // `maxEdits` bounds how many distinct blocks the diff log may hold, so a
  // player cannot grow the server's memory (and every joiner's welcome message)
  // without limit; see recordEdit().
  constructor(serverId = 'default', { ephemeral = false, maxEdits = Infinity } = {}) {
    this.ephemeral = ephemeral;
    this.maxEdits = maxEdits;
    this.editCount = 0;
    this.serverId = serverId;
    // ids like "alpha:MAIN" (one per official room) must stay valid file names on Windows
    this.worldFile = join(DATA_DIR, `world-${serverId.replace(/[^A-Za-z0-9_.-]/g, '_')}.json`);
    this.edits = new Map(); // "cx,cz" -> Map("lx,y,lz", blockId)
    this.dirty = false;
    this.usingDb = false;
    this.state = new Map();      // key -> JSON value (chest contents, bred animals)
    this.stateChanged = new Set();
  }

  /** null (or undefined) removes the key. */
  setState(key, value) {
    if (value === null || value === undefined) this.state.delete(key);
    else this.state.set(key, value);
    this.stateChanged.add(key);
  }

  // Must be awaited before use - this class can't load asynchronously in
  // its constructor (Postgres access is inherently async), so index.js
  // calls `await persistence.init()` once at startup before doing anything
  // else with it.
  async init() {
    if (this.ephemeral) return;
    this.usingDb = await initDb();
    if (this.usingDb) {
      const rows = await loadAllWorldEdits(this.serverId);
      for (const { chunk_key, block_key, block_id } of rows) {
        if (!this.edits.has(chunk_key)) this.edits.set(chunk_key, new Map());
        this.edits.get(chunk_key).set(block_key, block_id);
      }
      console.log(`[persistence] loaded ${rows.length} block edit(s) from Postgres (server "${this.serverId}")`);
      for (const { key, value } of await loadRoomState(this.serverId)) this.state.set(key, value);
    } else {
      this.loadFromFile();
    }
    this.editCount = 0;
    for (const map of this.edits.values()) this.editCount += map.size;
  }

  loadFromFile() {
    if (!existsSync(this.worldFile)) return;
    try {
      const raw = JSON.parse(readFileSync(this.worldFile, 'utf8'));
      for (const cKey in raw.edits || {}) {
        const map = new Map();
        for (const bKey in raw.edits[cKey]) {
          map.set(bKey, raw.edits[cKey][bKey]);
        }
        this.edits.set(cKey, map);
      }
      for (const [key, value] of Object.entries(raw.state || {})) this.state.set(key, value);
      console.log(`[persistence] loaded ${this.edits.size} edited chunk(s) from ${this.worldFile}`);
    } catch (e) {
      console.warn('[persistence] failed to load world.json:', e);
    }
  }

  // Returns false (and records nothing) when the block is new to the log and the
  // log is full; changing a block that is already in it is always allowed.
  recordEdit(wx, wy, wz, blockId, chunkSize) {
    const cx = Math.floor(wx / chunkSize);
    const cz = Math.floor(wz / chunkSize);
    const lx = ((wx % chunkSize) + chunkSize) % chunkSize;
    const lz = ((wz % chunkSize) + chunkSize) % chunkSize;
    const cKey = `${cx},${cz}`;
    const bKey = `${lx},${wy},${lz}`;
    let chunk = this.edits.get(cKey);
    const isNew = !chunk || !chunk.has(bKey);
    if (isNew && this.editCount >= this.maxEdits) return false;
    if (!chunk) { chunk = new Map(); this.edits.set(cKey, chunk); }
    chunk.set(bKey, blockId);
    if (isNew) this.editCount++;
    this.dirty = true;
    return true;
  }

  // Full diff log in wire/save shape - sent to newly-joined clients and written to disk.
  serialize() {
    const out = {};
    for (const [cKey, map] of this.edits.entries()) {
      out[cKey] = {};
      for (const [bKey, id] of map.entries()) out[cKey][bKey] = id;
    }
    return out;
  }

  async saveIfDirty() {
    if (this.ephemeral || (!this.dirty && this.stateChanged.size === 0)) return;
    if (this.usingDb && isAvailable()) {
      if (this.dirty) {
        this.dirty = false;
        await saveAllWorldEdits(this.edits, this.serverId);
      }
      if (this.stateChanged.size) {
        const keys = [...this.stateChanged];
        this.stateChanged.clear();
        const saved = await saveRoomState(keys.map((k) => [k, this.state.get(k) ?? null]), this.serverId);
        if (!saved) for (const k of keys) this.stateChanged.add(k);
      }
      return;
    }
    try {
      mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(this.worldFile, JSON.stringify({ edits: this.serialize(), state: Object.fromEntries(this.state), savedAt: Date.now() }));
      this.dirty = false;
      this.stateChanged.clear();
    } catch (e) {
      console.warn('[persistence] failed to save world.json:', e);
    }
  }
}
