// One room = one independent world: its own terrain/edit log, players, mobs,
// day/night clock and arcade scoreboard. A game server process hosts several of
// these side by side (see index.js).
//
// Everything here used to be module-level state in index.js when a process ran
// exactly one world; the behaviour is unchanged, it just lives on an instance.
// It reuses src/world.js headlessly (terrain generation + collision queries
// only, never meshing/rendering) so height/collision checks agree with what
// clients generate from the same seed.
import { World, CHUNK_SIZE, CHUNK_HEIGHT, WORLD_SEED, ARENA_BX, ARENA_BZ } from '../src/world.js';
import { BLOCK, getBlock, isSolid, isWater, blocksMob, MOB_TYPES, PARKED_BASE, PAINTS } from '../src/blocks.js';
import { cleanSignLines } from '../src/signText.js';
import { Sim } from '../src/sim.js';
import { isContainer, lostContainer } from '../src/industry.js';
import { sanitizeInventory, sanitizeStack, swapStack } from '../src/inventory.js';
import { canFeed, feed, stepBreeding, GROW_SECONDS, MAX_KEPT_ANIMALS } from '../src/animals.js';
import { createWeather, stepWeather } from '../src/weather.js';
import { VillageOrders } from '../src/orders.js';
import { petStep, PET_FOOD, MAX_PETS, PET_DAMAGE, PET_BITE_SECONDS } from '../src/pets.js';
import { Persistence } from './persistence.js';
import { loadArcadeStats, saveArcadeStat, loadPlayerProfile, savePlayerProfile } from './db.js';
import { LIMITS, TokenBucket, num } from './guard.js';

const REACH = 8; // generous reach-distance sanity check, not full anti-cheat
const MAX_CHESTS = 2000;
const CHEST_SLOTS = 27;
const MAX_SIGNS = 2000;
const SLEEP_WINDOW_MS = 30_000; // everyone must go to bed within this long

// ---- Arcade (gun-fight arena) ----
const GUN_RATE_LIMIT_MS = 90; // floor under even the fastest weapon's fireRate - blocks obvious spam, not a full anti-cheat

// ---- Mobs ----
// Authoritative mob simulation. Mirrors the wander AI in src/mobs.js's Mob
// class (same speeds/gravity/collision box) but as plain data - no THREE
// dependency on the server. Every client renders these positions instead of
// running independent local AI, so all players see the same shared animals
// in the same place.
const MOB_TARGET_COUNT = 20;
export const MOB_TICK_MS = 100; // 10Hz simulation
const MOB_BROADCAST_EVERY = 2; // ~5Hz broadcast - plenty smooth once clients lerp
const MOB_DESPAWN_DIST = 110;
const MOB_GRAVITY = -28;
const MOB_TYPE_KEYS = Object.keys(MOB_TYPES);
const HOSTILE_TYPE_KEYS = MOB_TYPE_KEYS.filter((k) => MOB_TYPES[k].hostile);
const PASSIVE_TYPE_KEYS = MOB_TYPE_KEYS.filter((k) => !MOB_TYPES[k].hostile);

// Must match src/sky.js's DAY_LENGTH_S - kept as a separate constant rather
// than importing the client's rendering module (sky.js pulls in THREE and
// canvas-oriented code that has no business running on the server).
const DAY_LENGTH_S = 8 * 60;

function isPlaceableBlockId(id) {
  if (id === BLOCK.AIR.id) return true;
  if (isWater(id) && id !== BLOCK.WATER.id) return false; // flowing water comes from the world rules
  const def = getBlock(id);
  return !!def && !def.item;
}

function pickWander(m) {
  const a = Math.random() * Math.PI * 2;
  m.wdx = Math.cos(a);
  m.wdz = Math.sin(a);
  m.wanderTimer = 2 + Math.random() * 4;
}

export class GameRoom {
  /**
   * @param {object} o
   * @param {string} o.code           room code (hub room code, or 'default' without a hub)
   * @param {string} o.persistenceId  key for the saved world / profiles / arcade stats
   * @param {boolean} o.persistent    false = nothing is saved (player-created rooms)
   */
  constructor({ code, persistenceId, persistent }) {
    this.code = code;
    this.persistenceId = persistenceId;
    this.persistent = persistent;
    this.persistence = new Persistence(persistenceId, {
      ephemeral: !persistent,
      maxEdits: persistent ? LIMITS.maxEditsPersistent : LIMITS.maxEditsEphemeral,
    });
    this.world = new World(null, { headless: true });
    this.arena = null;
    this.chests = new Map(); // "x,y,z" -> 27 slots
    this.signs = new Map();  // "x,y,z" -> lines of text
    // Last known inventory per player key: a quick rejoin must not read the
    // database before the save made on disconnect has landed.
    this.inventories = new Map();
    // Doors, circuit, crops, TNT and falling-off-support, run here for everyone.
    this.sim = new Sim({
      getSlots: (x, y, z) => this.chests.get(`${x},${y},${z}`)?.slice() || new Array(CHEST_SLOTS).fill(null),
      setSlots: (x, y, z, slots) => { // null: the container is gone (a wagon moved on)
        const key = `${x},${y},${z}`;
        if (slots && !this.chests.has(key) && this.chests.size >= MAX_CHESTS) return;
        this.setChest(key, slots);
        const shown = slots || new Array(CHEST_SLOTS).fill(null);
        for (const [client, p] of this.players) if (p.chest === key) this.send(client, { type: 'chestData', x, y, z, slots: shown });
      },
      getBlock: (x, y, z) => this.blockAt(x, y, z),
      setBlock: (x, y, z, id) => {
        if (!this.persistence.recordEdit(x, y, z, id, CHUNK_SIZE)) return false;
        this.world.setBlockAt(x, y, z, id);
        return true;
      },
    });

    this.nextPlayerId = 1;
    this.players = new Map(); // ws -> { id, username, key, userId?, skin?, mode, x, y, z, yaw, pitch }
    this.wsByPlayerId = new Map(); // player id -> ws, for targeted sends (hostile mob attacks)

    this.arcadeStats = new Map(); // player id -> { kills, deaths } - cleared on disconnect
    // Persisted leaderboard, keyed by me.key (username without a hub, account id with one) instead
    // of the ephemeral per-connection id, so kills/deaths survive reconnects and restarts.
    this.arcadeStatsByKey = new Map();

    this.nextMobId = 1;
    this.mobs = new Map();
    this.worldTime = 0.25; // matches DayNight's initial "mid-morning" start value
    this.tickCounter = 0;
    this.weather = createWeather();
    this.closed = false;
  }

  /** Loads saved state and builds the arena. Must be awaited before use. */
  async init() {
    await this.persistence.init(); // picks Postgres or the JSON file fallback - see persistence.js

    // Landmarks first: players' edits to them are replayed on top.
    this.world.buildLandmarks();
    this.orders = new VillageOrders(this.world.villages, this.persistence.state.get('orders'));
    this.arena = this.world.buildArcadeArena(ARENA_BX, ARENA_BZ);

    // Replay persisted edits into the in-memory World so height/collision
    // queries reflect the shared world's current state, not fresh terrain.
    for (const [cKey, edits] of this.persistence.edits.entries()) {
      const [cx, cz] = cKey.split(',').map(Number);
      this.world.ensureChunk(cx, cz);
      for (const [bKey, blockId] of edits.entries()) {
        const [lx, y, lz] = bKey.split(',').map(Number);
        this.world.setBlockAt(cx * CHUNK_SIZE + lx, y, cz * CHUNK_SIZE + lz, blockId);
      }
    }

    // Crops, plates and timers in the saved world carry on where they were.
    for (const [cKey, edits] of this.persistence.edits.entries()) {
      const [cx, cz] = cKey.split(',').map(Number);
      for (const [bKey, blockId] of edits.entries()) {
        const [lx, y, lz] = bKey.split(',').map(Number);
        this.sim.track(cx * CHUNK_SIZE + lx, y, cz * CHUNK_SIZE + lz, blockId);
      }
    }
    for (const [key, value] of this.persistence.state.entries()) {
      if (key.startsWith('chest:') && Array.isArray(value)) {
        this.chests.set(key.slice(6), Array.from({ length: CHEST_SLOTS }, (_, i) => sanitizeStack(value[i])));
      }
    }
    for (const [key, value] of this.persistence.state.entries()) {
      if (key.startsWith('sign:')) this.signs.set(key.slice(5), cleanSignLines(value));
    }
    for (const a of this.persistence.state.get('animals') || []) {
      if (MOB_TYPES[a.type] && this.mobs.size < MAX_KEPT_ANIMALS) {
        this.addMob(a.type, a.x, a.y, a.z, {
          kept: true, baby: !!a.baby, growLeft: a.growLeft,
          ...(typeof a.owner === 'string' ? { owner: a.owner, sitting: !!a.sitting } : {}),
        });
      }
    }
    this.savedAnimals = JSON.stringify(this.keptAnimals());

    // Preload the persisted arcade leaderboard (no-op, empty result if Postgres isn't running).
    if (this.persistent) {
      for (const row of await loadArcadeStats(this.persistenceId)) {
        this.arcadeStatsByKey.set(row.username, { kills: row.kills, deaths: row.deaths });
      }
      if (this.arcadeStatsByKey.size > 0) {
        console.log(`[room ${this.code}] loaded ${this.arcadeStatsByKey.size} persisted arcade player record(s)`);
      }
    }

    return this;
  }

  // ---- messaging ----
  // A client that cannot keep up (a stalled connection, or one that never reads)
  // would make the server buffer for it without limit: drop it instead.
  // terminate() runs the socket's close handler, which removes the player.
  deliver(client, raw) {
    if (client.readyState !== client.OPEN) return;
    if (client.bufferedAmount > LIMITS.maxBufferedBytes) { client.terminate(); return; }
    client.send(raw);
  }

  send(ws, msg) {
    this.deliver(ws, JSON.stringify(msg));
  }

  broadcast(msg, exceptWs = null) {
    const raw = JSON.stringify(msg);
    for (const client of this.players.keys()) {
      if (client !== exceptWs) this.deliver(client, raw);
    }
  }

  /** User ids of the hub accounts currently inside (for the hub heartbeat). */
  playerUserIds() {
    return [...this.players.values()].map((p) => p.userId).filter(Boolean);
  }

  /** Closes every connection of a hub account in this room; returns how many. */
  kickUser(userId, code, reason, exceptWs = null) {
    let n = 0;
    for (const [client, p] of this.players) {
      if (p.userId === userId && client !== exceptWs) {
        this.send(client, { type: 'kicked', reason });
        client.close(code, reason);
        n++;
      }
    }
    return n;
  }

  /** Disconnects everyone, saves, and stops the room. */
  async shutdown(code, reason) {
    this.closed = true;
    for (const client of [...this.players.keys()]) {
      this.send(client, { type: 'kicked', reason });
      client.close(code, reason);
    }
    await this.persistAll();
  }

  // ---- joining / leaving ----
  /**
   * Registers a connection that has said hello (identity already verified by
   * the caller in hub mode) and sends it the welcome. Returns the player record.
   */
  async join(ws, { username, key, userId = null, skin = null, mode }) {
    const me = { id: this.nextPlayerId++, username, mode, x: 0, y: 40, z: 0, yaw: 0, pitch: 0 };
    // Persistence key. Display names are not unique and the player picks them,
    // so in hub mode saved positions and arcade stats belong to the account id.
    me.key = key;
    me.chatBucket = new TokenBucket(LIMITS.chatRate, LIMITS.chatBurst);
    me.blockBucket = new TokenBucket(LIMITS.blockRate, LIMITS.blockBurst);
    if (userId) { me.userId = userId; me.skin = skin; }
    // The same account connecting again takes over the live inventory, so the
    // older connection cannot later save over what happens in this one.
    for (const other of this.players.values()) {
      if (other.key === key && other.mode !== 'arcade' && mode !== 'arcade') {
        me.inventory = other.inventory;
        other.superseded = true;
      }
    }
    this.players.set(ws, me);
    this.wsByPlayerId.set(me.id, ws);

    let spawnPos = null;
    if (mode === 'arcade') {
      const persisted = this.arcadeStatsByKey.get(me.key);
      this.arcadeStats.set(me.id, persisted ? { ...persisted } : { kills: 0, deaths: 0 });
    } else if (this.persistent) {
      // Survival multiplayer: restore this player's last known position from
      // Postgres if we have one, instead of always starting fresh at
      // world.findSpawn() - a real dedicated server remembers where you logged off.
      const profile = await loadPlayerProfile(me.key, this.persistenceId);
      me.inventory ||= this.inventories.get(me.key) || null;
      if (profile) {
        me.inventory ||= sanitizeInventory(profile.inventory);
        me.x = profile.x; me.y = profile.y; me.z = profile.z;
        me.yaw = profile.yaw; me.pitch = profile.pitch;
        spawnPos = { x: profile.x, y: profile.y, z: profile.z, yaw: profile.yaw, pitch: profile.pitch };
      }
    }

    this.send(ws, {
      type: 'welcome',
      id: me.id,
      seed: WORLD_SEED,
      chunkSize: CHUNK_SIZE,
      chunkHeight: CHUNK_HEIGHT,
      edits: this.persistence.serialize(),
      // Only what others may see: not account ids, inventories or rate limiters.
      players: [...this.players.values()].filter((p) => p.id !== me.id)
        .map((p) => ({ id: p.id, username: p.username, skin: p.skin || null, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch })),
      // Who owns a dog stays here: each player only hears whether it is theirs.
      mobs: [...this.mobs.values()].map((m) => ({
        id: m.id, mobType: m.type, x: m.x, y: m.y, z: m.z, yaw: m.yaw, baby: m.baby,
        ...(m.owner ? { tamed: true, mine: m.owner === me.key, sitting: !!m.sitting } : {}),
      })),
      raining: this.weather.raining,
      orders: this.orderState(),
      // Survival rooms that are saved also remember what each player carries.
      saveInventory: this.persistent && mode !== 'arcade',
      inventory: me.inventory || null,
      signs: [...this.signs],
      t: this.worldTime,
      arena: { bx: ARENA_BX, bz: ARENA_BZ, ...this.arena },
      arcadeScoreboard: this.buildArcadeScoreboard(),
      spawnPos,
    });

    this.broadcast({ type: 'playerJoin', id: me.id, username: me.username, skin: me.skin || null }, ws);
    console.log(`[room ${this.code}] ${me.username} joined (#${me.id}), ${this.players.size} online`);
    return me;
  }

  leave(ws, me) {
    // Save immediately on disconnect rather than waiting for the next
    // periodic tick, so "log off, come back later" reliably restores
    // where you left off even if the server also happens to restart in between.
    this.saveProfile(me);
    this.players.delete(ws);
    this.wsByPlayerId.delete(me.id);
    if (me.mode === 'arcade' && this.arcadeStats.delete(me.id)) {
      this.broadcast({ type: 'arcadeScoreboard', scoreboard: this.buildArcadeScoreboard() });
    }
    this.broadcast({ type: 'playerLeave', id: me.id });
    console.log(`[room ${this.code}] ${me.username} left (#${me.id}), ${this.players.size} online`);
  }

  // ---- persistence ----
  // Writes every connected survival player's last known position (kept up to
  // date on every playerState message) so a reconnect or server restart can
  // restore it. No-op per player if Postgres isn't running.
  saveProfile(p) {
    if (!this.persistent || p.mode === 'arcade' || p.superseded) return Promise.resolve();
    if (p.inventory) {
      this.inventories.delete(p.key); // re-inserted as the newest
      this.inventories.set(p.key, p.inventory);
      if (this.inventories.size > 500) this.inventories.delete(this.inventories.keys().next().value);
    }
    return savePlayerProfile(p.key, {
      x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch,
      health: 20, hunger: 20, inventory: p.inventory || [],
    }, this.persistenceId);
  }

  async persistAll() {
    const animals = this.keptAnimals();
    const text = JSON.stringify(animals);
    if (text !== this.savedAnimals) {
      this.savedAnimals = text;
      this.persistence.setState('animals', animals);
    }
    await this.persistence.saveIfDirty();
    await Promise.all([...this.players.values()].map((p) => this.saveProfile(p)));
  }

  // ---- blocks and chests ----
  // world.getBlockAt() answers "air" for terrain nobody has generated yet.
  blockAt(x, y, z) {
    this.ensureChunksFor(x, x, z, z);
    return this.world.getBlockAt(x, y, z);
  }

  nearestPlayer(x, z) {
    let best = null, bestDist = Infinity;
    for (const [ws, p] of this.players) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (p.mode !== 'arcade' && d < bestDist) { best = ws; bestDist = d; }
    }
    return best;
  }

  orderState() {
    return { levels: this.orders.levels, have: this.orders.have };
  }

  // Villages count their depots; everyone hears when that changes.
  stepOrders(dt) {
    for (const f of this.orders.step(dt, this.sim)) {
      this.persistence.setState('orders', this.orders.levels);
      this.broadcast({ type: 'chat', id: 0, username: 'World', text: `Village ${f.village + 1}: ${f.done}. The reward is in the depot.` });
    }
    const now = JSON.stringify(this.orderState());
    if (now === this.sentOrders) return;
    this.sentOrders = now;
    this.broadcast({ type: 'orders', ...this.orderState() });
  }

  /** Sends out whatever the world rules changed. `ws` is who caused it, if anyone. */
  flushSim(ws = null) {
    const { changes, drops, explosions } = this.sim.flush();
    for (const [x, y, z, id, old] of changes) {
      if (lostContainer(old, id)) this.spillChest(x, y, z, ws);
      this.forgetSign(x, y, z, old);
    }
    if (changes.length) this.broadcast({ type: 'blocks', changes: changes.map((c) => c.slice(0, 4)) });
    for (const d of drops) {
      const to = ws || this.nearestPlayer(d.x, d.z);
      if (to) this.send(to, { type: 'drops', ...d });
    }
    for (const [x, y, z] of explosions) {
      this.broadcast({ type: 'explosion', x, y, z });
      for (const [id, m] of this.mobs) {
        const dist = Math.hypot(m.x - x - 0.5, m.y - y, m.z - z - 0.5);
        if (dist >= 5) continue;
        m.health -= 14 - dist * 2.5;
        if (m.health <= 0) this.killMob(id, m); else this.broadcast({ type: 'mobHurt', id });
      }
    }
  }

  setChest(key, slots) {
    if (slots) this.chests.set(key, slots); else this.chests.delete(key);
    this.persistence.setState(`chest:${key}`, slots);
  }

  // A chest that is gone drops its contents to whoever broke it (or is closest).
  spillChest(x, y, z, ws) {
    const key = `${x},${y},${z}`;
    const slots = this.chests.get(key);
    for (const [client, p] of this.players) {
      if (p.chest === key) { p.chest = null; this.send(client, { type: 'chestClosed', x, y, z }); }
    }
    if (!slots) return;
    this.setChest(key, null);
    const items = slots.filter(Boolean);
    const to = ws || this.nearestPlayer(x, z);
    if (items.length && to) this.send(to, { type: 'drops', x, y, z, items });
  }

  // Block coordinates from a client, or null when they are junk or out of reach.
  reachable(me, msg) {
    const x = Math.round(msg.x), y = Math.round(msg.y), z = Math.round(msg.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || y < 0 || y >= CHUNK_HEIGHT) return null;
    if (Math.hypot(x + 0.5 - me.x, y + 0.5 - me.y, z + 0.5 - me.z) > REACH) return null;
    return [x, y, z];
  }

  handleChestSwap(ws, me, msg) {
    const item = msg.item === null ? null : sanitizeStack(msg.item);
    if (msg.item !== null && !item) return;
    const pos = this.reachable(me, msg);
    const slot = msg.slot;
    const key = pos && pos.join(',');
    const ok = pos && Number.isInteger(slot) && slot >= 0 && slot < CHEST_SLOTS && isContainer(this.blockAt(...pos))
      && (this.chests.has(key) || this.chests.size < MAX_CHESTS);
    if (!ok) { this.send(ws, { type: 'chestSwapped', held: item, slots: null }); return; } // hand it straight back
    const slots = this.chests.get(key) || new Array(CHEST_SLOTS).fill(null);
    const result = swapStack(slots[slot], item);
    slots[slot] = result.slot;
    this.setChest(key, slots);
    const [x, y, z] = pos;
    this.send(ws, { type: 'chestSwapped', x, y, z, held: result.held, slots });
    for (const [client, p] of this.players) {
      if (client !== ws && p.chest === key) this.send(client, { type: 'chestData', x, y, z, slots });
    }
  }

  // ---- signs and beds ----
  setSign(key, lines) {
    if (lines) this.signs.set(key, lines); else this.signs.delete(key);
    this.persistence.setState(`sign:${key}`, lines);
  }

  forgetSign(x, y, z, before) {
    const key = `${x},${y},${z}`;
    if (getBlock(before)?.sign && this.signs.has(key) && !getBlock(this.blockAt(x, y, z))?.sign) this.setSign(key, null);
  }

  handleSignText(me, msg) {
    const pos = this.reachable(me, msg);
    if (!pos || !getBlock(this.blockAt(...pos))?.sign) return;
    const [x, y, z] = pos;
    const key = pos.join(',');
    const lines = cleanSignLines(msg.lines);
    if (lines.length && !this.signs.has(key) && this.signs.size >= MAX_SIGNS) return;
    this.setSign(key, lines.length ? lines : null);
    this.broadcast({ type: 'sign', x, y, z, lines });
  }

  // The night is skipped once every survival player has gone to bed.
  handleSleep(ws, me, msg) {
    const pos = this.reachable(me, msg);
    if (!pos || !getBlock(this.blockAt(...pos))?.bed) return;
    const tell = (text, to = null) => {
      const message = { type: 'chat', id: 0, username: 'World', text };
      if (to) this.send(to, message); else this.broadcast(message);
    };
    if (this.worldTime <= 0.78 && this.worldTime >= 0.2) { tell('You can only sleep at night.', ws); return; }
    if ([...this.mobs.values()].some((m) => m.hostile && Math.hypot(m.x - pos[0], m.y - pos[1], m.z - pos[2]) < 8)) {
      tell('You may not rest now: there are monsters nearby.', ws);
      return;
    }
    const now = Date.now();
    me.sleptAt = now;
    const players = [...this.players.values()].filter((p) => p.mode !== 'arcade');
    const asleep = players.filter((p) => now - p.sleptAt < SLEEP_WINDOW_MS).length;
    if (asleep < players.length) { tell(`${me.username} is in bed (${asleep}/${players.length}). Everyone must sleep to skip the night.`); return; }
    for (const p of players) p.sleptAt = 0;
    this.worldTime = 0.25;
    this.broadcast({ type: 'timeSync', t: this.worldTime });
    tell('Good morning!');
  }

  // ---- animals ----
  addMob(type, x, y, z, extra = {}) {
    const def = MOB_TYPES[type];
    const id = this.nextMobId++;
    const m = {
      id, type, x, y, z, vy: 0, wdx: 0, wdz: 0, wanderTimer: 0, yaw: 0, onGround: false,
      health: def.maxHealth || 10, maxHealth: def.maxHealth || 10,
      hostile: !!def.hostile, attackCooldownT: 0, ...extra,
    };
    if (m.baby && !(m.growLeft > 0)) m.growLeft = GROW_SECONDS;
    this.ensureChunksFor(m.x, m.x, m.z, m.z);
    pickWander(m);
    this.mobs.set(id, m);
    this.broadcast({ type: 'mobSpawn', id, mobType: type, x: m.x, y: m.y, z: m.z, yaw: m.yaw, baby: m.baby });
    return m;
  }

  keptAnimals() {
    const r = (v) => Math.round(v * 10) / 10;
    return [...this.mobs.values()].filter((m) => m.kept).map((m) => ({
      type: m.type, x: r(m.x), y: r(m.y), z: r(m.z), ...(m.baby ? { baby: true, growLeft: Math.ceil(m.growLeft) } : {}),
      ...(m.owner ? { owner: m.owner, sitting: !!m.sitting } : {}),
    }));
  }

  // ---- dogs ----
  // Everyone is told the dog is tame; only its owner is told it is theirs.
  announcePet(m) {
    for (const [client, p] of this.players) {
      this.send(client, { type: 'mobTame', id: m.id, mine: m.owner === p.key, sitting: !!m.sitting });
    }
  }

  handleTame(ws, me, m, itemId) {
    if (m.owner || !PET_FOOD.includes(itemId) || me.mode === 'arcade') return;
    if ([...this.mobs.values()].filter((o) => o.owner === me.key).length >= MAX_PETS) return;
    m.owner = me.key;
    m.kept = true;
    this.send(ws, { type: 'fed', itemId });
    this.announcePet(m);
  }

  // A tamed dog's turn: how it wants to move this tick.
  tickPet(m, players, dtSec) {
    const owner = players.find((p) => p.key === m.owner);
    const foes = [...this.mobs.values()].filter((o) => o.hostile);
    const step = petStep(m, owner, foes, m.sitting || !owner);
    if (step.jumpTo) {
      const { x, y, z } = step.jumpTo;
      // Only onto ground: an owner in the air is waited for.
      if (isSolid(this.blockAt(Math.floor(x), Math.floor(y) - 1, Math.floor(z))) && !this.mobCollidesAt(x, y, z)) Object.assign(m, { x, y, z, vy: 0 });
    }
    m.attackCooldownT = Math.max(0, m.attackCooldownT - dtSec);
    const foe = step.foe;
    if (foe && m.attackCooldownT <= 0 && this.mobs.has(foe.id)) {
      m.attackCooldownT = PET_BITE_SECONDS;
      foe.health -= PET_DAMAGE;
      if (foe.health <= 0) this.killMob(foe.id, foe); else this.broadcast({ type: 'mobHurt', id: foe.id });
    }
    return step;
  }

  breed(dtSec) {
    stepBreeding([...this.mobs.values()], dtSec, (type, a, b) => {
      if ([...this.mobs.values()].filter((m) => m.kept).length >= MAX_KEPT_ANIMALS) return;
      this.addMob(type, (a.x + b.x) / 2, Math.max(a.y, b.y), (a.z + b.z) / 2, { kept: true, baby: true });
    }, (m) => this.broadcast({ type: 'mobGrow', id: m.id }));
  }

  // ---- mobs ----
  isNightNow() {
    // Rough night window derived from sky.js's SKY_STOPS table (sunI stays
    // below ~0.3 for t outside roughly [0.15, 0.87]) - good enough to gate
    // hostile spawns/despawn-at-dawn without duplicating the full color-stop
    // interpolation server-side, which nothing here actually renders.
    return this.worldTime < 0.15 || this.worldTime > 0.87;
  }

  // world.getBlockAt() only reads chunks that already exist in world.chunks -
  // it deliberately does NOT lazily generate them. The server has no streaming
  // step, so a wandering mob's AABB can land in a chunk nobody has touched yet
  // and the mob would free-fall through "empty" terrain forever. Ensure every
  // chunk a query might touch is generated first.
  ensureChunksFor(minX, maxX, minZ, maxZ) {
    const [cx0, cz0] = this.world.worldToChunk(minX, minZ);
    const [cx1, cz1] = this.world.worldToChunk(maxX, maxZ);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) this.world.ensureChunk(cx, cz);
    }
  }

  // Steps along the line between two points, checking for a solid block in
  // the way - used to stop gunHit from trusting a client's claimed hit when
  // there's actually a wall/cover block between shooter and target.
  hasLineOfSight(x0, y0, z0, x1, y1, z1) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.001) return true;
    this.ensureChunksFor(Math.min(x0, x1) - 1, Math.max(x0, x1) + 1, Math.min(z0, z1) - 1, Math.max(z0, z1) + 1);
    const steps = Math.ceil(dist / 0.5);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x0 + dx * t, y = y0 + dy * t, z = z0 + dz * t;
      if (isSolid(this.world.getBlockAt(Math.floor(x), Math.floor(y), Math.floor(z)))) return false;
    }
    return true;
  }

  // Is any part of `target` (feet position) visible from the attacker's eyes?
  canHit(me, target) {
    return [1.5, 0.9, 0.3].some((h) => this.hasLineOfSight(me.x, me.y + 1.6, me.z, target.x, target.y + h, target.z));
  }

  buildArcadeScoreboard() {
    const rows = [];
    for (const [id, stats] of this.arcadeStats) {
      const ws = this.wsByPlayerId.get(id);
      const p = ws ? this.players.get(ws) : null;
      rows.push({ id, username: p ? p.username : `Player ${id}`, kills: stats.kills, deaths: stats.deaths });
    }
    rows.sort((a, b) => b.kills - a.kills);
    return rows;
  }

  mobCollidesAt(x, y, z) {
    const half = 0.45;
    const minX = Math.floor(x - half), maxX = Math.floor(x + half);
    const minY = Math.floor(y), maxY = Math.floor(y + 1.7);
    const minZ = Math.floor(z - half), maxZ = Math.floor(z + half);
    this.ensureChunksFor(minX, maxX, minZ, maxZ);
    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          if (blocksMob(this.world.getBlockAt(bx, by, bz), this.world.getBlockAt(bx, by - 1, bz))) return true;
        }
      }
    }
    return false;
  }

  // Same weighting as the client's pickMobType() in src/mobs.js: hostiles
  // only ever compete for a spawn roll at night, never replace passives outright.
  pickSpawnType() {
    if (this.isNightNow() && HOSTILE_TYPE_KEYS.length && Math.random() < 0.35) {
      return HOSTILE_TYPE_KEYS[Math.floor(Math.random() * HOSTILE_TYPE_KEYS.length)];
    }
    return PASSIVE_TYPE_KEYS[Math.floor(Math.random() * PASSIVE_TYPE_KEYS.length)];
  }

  spawnMobNear(px, pz) {
    if ([...this.mobs.values()].filter((m) => !m.kept).length >= MOB_TARGET_COUNT) return;
    const type = this.pickSpawnType();
    const angle = Math.random() * Math.PI * 2;
    const dist = 5 + Math.random() * 18;
    const wx = px + Math.cos(angle) * dist;
    const wz = pz + Math.sin(angle) * dist;
    const groundY = this.world.getHeightAt(wx, wz);
    if (groundY <= 14 || groundY >= 45) return;
    this.addMob(type, wx + 0.5, groundY + 1.0, wz + 0.5);
  }

  // A hostile mob that kills its target (or whose target disconnects mid-
  // chase) needs to fall back to wandering instead of freezing in place
  // chasing a null point - handled by simply re-rolling wander below whenever
  // no player is currently within aggro range.
  tickMobs(dtSec) {
    // Arcade players live far away in the gun-fight arena (see ARENA_BX/BZ) -
    // without this filter the mob population would start centering itself on
    // them too, spawning/chasing animals into a PvP arena that has nothing
    // to do with the survival world's day/night wildlife.
    const playerList = [...this.players.values()].filter((p) => p.mode !== 'arcade');
    const world = this.world;

    for (const m of this.mobs.values()) {
      const def = MOB_TYPES[m.type] || {};
      let vx, vz;
      let chasing = null;

      if (m.owner) {
        const step = this.tickPet(m, playerList, dtSec);
        vx = step.vx; vz = step.vz;
        if (vx || vz) m.yaw = Math.atan2(vx, vz);
      } else if (m.hostile && playerList.length) {
        let nearest = null, nearestDist = Infinity;
        for (const p of playerList) {
          const d = Math.hypot(m.x - p.x, m.z - p.z);
          if (d < nearestDist) { nearest = p; nearestDist = d; }
        }
        if (nearest && nearestDist < (def.aggroRange || 14)) chasing = nearest;
      }

      if (m.owner) {
        // moved above
      } else if (chasing) {
        let dx = chasing.x - m.x, dz = chasing.z - m.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const speed = def.chaseSpeed || 2.0;
        vx = dx * speed; vz = dz * speed;
        m.yaw = Math.atan2(dx, dz);

        m.attackCooldownT = Math.max(0, m.attackCooldownT - dtSec);
        const dist3 = Math.hypot(m.x - chasing.x, m.y + 0.9 - (chasing.y + 1.6), m.z - chasing.z);
        if (dist3 < (def.attackRange || 1.3) && m.attackCooldownT <= 0
          && this.hasLineOfSight(m.x, m.y + 0.9, m.z, chasing.x, chasing.y + 0.9, chasing.z)) {
          m.attackCooldownT = 1.0;
          const targetWs = this.wsByPlayerId.get(chasing.id);
          if (targetWs) this.send(targetWs, { type: 'mobAttackPlayer', mobId: m.id, mobName: def.name, damage: def.attackDamage || 2, knockX: dx * 4, knockZ: dz * 4 });
        }
      } else {
        m.wanderTimer -= dtSec;
        if (m.wanderTimer <= 0) pickWander(m);
        const inWater = isWater(world.getBlockAt(Math.floor(m.x), Math.floor(m.y), Math.floor(m.z)));
        const speed = inWater ? 0.9 : 1.4;
        vx = m.wdx * speed; vz = m.wdz * speed;
        if (Math.abs(vx) + Math.abs(vz) > 0.05) m.yaw = Math.atan2(vx, vz);
      }

      const feetId = world.getBlockAt(Math.floor(m.x), Math.floor(m.y), Math.floor(m.z));
      const inWater = isWater(feetId);
      m.burnTimer = feetId === BLOCK.FIRE.id ? (m.burnTimer || 0) + dtSec : 0;
      if (m.burnTimer >= 0.5) {
        m.burnTimer = 0;
        m.health -= 1;
        if (m.health <= 0) { this.killMob(m.id, m); continue; }
        this.broadcast({ type: 'mobHurt', id: m.id });
      }
      m.vy = inWater ? Math.min(3.0, m.vy + 20 * dtSec) : m.vy + MOB_GRAVITY * dtSec;

      // Auto-step over a single low block instead of getting stuck against it
      // forever (mirrors the same fix in src/mobs.js's client-side Mob.update).
      if (m.onGround) {
        const blockedX = this.mobCollidesAt(m.x + vx * dtSec, m.y, m.z);
        const blockedZ = this.mobCollidesAt(m.x, m.y, m.z + vz * dtSec);
        if (blockedX || blockedZ) {
          const clearAbove = !this.mobCollidesAt(m.x + vx * dtSec, m.y + 1.05, m.z) && !this.mobCollidesAt(m.x, m.y + 1.05, m.z + vz * dtSec);
          if (clearAbove) {
            m.vy = 6.2;
            m.onGround = false;
          }
        }
      }

      const newX = m.x + vx * dtSec;
      if (!this.mobCollidesAt(newX, m.y, m.z)) m.x = newX; else if (!chasing) m.wdx *= -1;
      const newZ = m.z + vz * dtSec;
      if (!this.mobCollidesAt(m.x, m.y, newZ)) m.z = newZ; else if (!chasing) m.wdz *= -1;
      const newY = m.y + m.vy * dtSec;
      if (!this.mobCollidesAt(m.x, newY, m.z)) {
        m.y = newY;
        m.onGround = false;
      } else {
        if (m.vy < 0) m.onGround = true;
        m.vy = 0;
      }
    }

    // Despawn mobs that have wandered far from every connected player, and
    // spawn new ones near a random player, so the population follows
    // wherever people actually are instead of simulating the whole world.
    if (playerList.length > 0) {
      for (const [id, m] of this.mobs) {
        let minDist = Infinity;
        for (const p of playerList) {
          const d = Math.hypot(m.x - p.x, m.z - p.z);
          if (d < minDist) minDist = d;
        }
        if (minDist > MOB_DESPAWN_DIST && !m.kept) {
          this.mobs.delete(id);
          this.broadcast({ type: 'mobDespawn', id });
        }
      }
      if (Math.random() < 0.3) {
        const p = playerList[Math.floor(Math.random() * playerList.length)];
        this.spawnMobNear(p.x, p.z);
      }
    }
  }

  killMob(id, m) {
    this.mobs.delete(id);
    const def = MOB_TYPES[m.type];
    if (def && def.loot && !m.baby) {
      for (const entry of def.loot) {
        const count = entry.min + Math.floor(Math.random() * (entry.max - entry.min + 1));
        for (let i = 0; i < count; i++) {
          this.broadcast({ type: 'lootDrop', itemId: entry.id, x: m.x, y: m.y, z: m.z });
        }
      }
    }
    this.broadcast({ type: 'mobDespawn', id });
  }

  /** Called every MOB_TICK_MS. Empty rooms only advance their clock (no mob simulation). */
  tick() {
    const dtSec = MOB_TICK_MS / 1000;
    if (stepWeather(this.weather, dtSec)) {
      this.broadcast({ type: 'weather', raining: this.weather.raining });
      this.broadcast({ type: 'chat', id: 0, username: 'World', text: this.weather.raining ? 'It started to rain.' : 'The rain stopped.' });
    }
    this.sim.raining = this.weather.raining;
    this.worldTime = (this.worldTime + dtSec / DAY_LENGTH_S) % 1;
    this.tickCounter++;
    if (this.players.size === 0) return;

    this.tickMobs(dtSec);
    this.breed(dtSec);
    const feet = [...this.players.values()].filter((p) => p.mode !== 'arcade');
    this.sim.tick(dtSec, [...feet, ...this.mobs.values()]);
    this.stepOrders(dtSec);
    this.flushSim();
    if (this.tickCounter % MOB_BROADCAST_EVERY === 0 && this.mobs.size > 0) {
      this.broadcast({
        type: 'mobsUpdate',
        mobs: [...this.mobs.values()].map((m) => ({
          id: m.id,
          x: Math.round(m.x * 100) / 100,
          y: Math.round(m.y * 100) / 100,
          z: Math.round(m.z * 100) / 100,
          yaw: Math.round(m.yaw * 100) / 100,
        })),
      });
    }
    // Every ~2s: broadcast the shared world clock so every player's day/night
    // cycle (and hostile-mob danger window) stays in sync instead of each
    // client silently drifting apart from whenever they happened to join.
    if (this.tickCounter % 20 === 0) {
      this.broadcast({ type: 'timeSync', t: this.worldTime });
    }
  }

  // ---- messages from a joined player ----
  handleMessage(ws, me, msg) {
    const world = this.world;

    if (msg.type === 'playerState') {
      // Every number must be a real, in-range number. A coordinate like Infinity
      // or 1e300 would otherwise reach the mob/terrain code, which loops over
      // the chunks between points and never finishes.
      const x = num(msg.x, -LIMITS.worldLimit, LIMITS.worldLimit);
      const y = num(msg.y, LIMITS.yMin, LIMITS.yMax);
      const z = num(msg.z, -LIMITS.worldLimit, LIMITS.worldLimit);
      const yaw = num(msg.yaw, -1e4, 1e4);
      const pitch = num(msg.pitch, -1e4, 1e4);
      if (x === null || y === null || z === null || yaw === null || pitch === null) return;
      me.x = x; me.y = y; me.z = z; me.yaw = yaw; me.pitch = pitch;
      // What they are driving, so that others see it: only a known vehicle name.
      const ride = typeof msg.ride === 'string' && Object.hasOwn(PARKED_BASE, msg.ride) ? msg.ride : null;
      // What is in their hand: a block or item number, nothing else.
      const held = Number.isInteger(msg.held) && msg.held > 0 && msg.held < 65536 ? msg.held : 0;
      const swing = msg.swing === true;
      // Paint on the vehicle and a gesture (1 wave, 2 dance): small known numbers.
      const paint = Number.isInteger(msg.paint) && msg.paint >= 0 && msg.paint < PAINTS.length ? msg.paint : null;
      const emote = msg.emote === 1 || msg.emote === 2 ? msg.emote : 0;
      this.broadcast({ type: 'playerUpdate', id: me.id, x: me.x, y: me.y, z: me.z, yaw: me.yaw, pitch: me.pitch, ride, held, swing, paint, emote }, ws);
      return;
    }

    if (msg.type === 'blockChange') {
      if (!me.blockBucket.take()) return; // far above what mining/placing by hand can do
      const wx = Math.round(msg.x), wy = Math.round(msg.y), wz = Math.round(msg.z);
      const blockId = Math.round(msg.blockId);
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz) || !Number.isFinite(blockId)) return;
      if (wy < 0 || wy >= CHUNK_HEIGHT) return;
      if (!isPlaceableBlockId(blockId)) return;
      const dist = Math.hypot(wx + 0.5 - me.x, wy + 0.5 - me.y, wz + 0.5 - me.z);
      if (dist > REACH) return; // sanity check against obviously-wrong coords, not full anti-cheat

      const before = this.blockAt(wx, wy, wz);
      if (!this.persistence.recordEdit(wx, wy, wz, blockId, CHUNK_SIZE)) return; // the room's edit log is full
      world.setBlockAt(wx, wy, wz, blockId);
      this.broadcast({ type: 'blockChange', x: wx, y: wy, z: wz, blockId, by: me.id }); // echoed to sender too - it reconciles
      if (before !== blockId) {
        if (lostContainer(before, blockId)) this.spillChest(wx, wy, wz, ws);
        this.forgetSign(wx, wy, wz, before);
        this.sim.afterChange(wx, wy, wz, before);
        this.flushSim(ws);
      }
      return;
    }

    if (msg.type === 'interact' || msg.type === 'ignite') {
      if (!me.blockBucket.take()) return;
      const pos = this.reachable(me, msg);
      if (!pos) return;
      this.blockAt(...pos);
      if (msg.type === 'interact') this.sim.interact(...pos); else this.sim.ignite(...pos);
      this.flushSim(ws);
      return;
    }

    if (msg.type === 'inventory') {
      if (me.mode !== 'arcade') me.inventory = sanitizeInventory(msg.inventory) || me.inventory;
      return;
    }

    if (msg.type === 'signText') { if (me.chatBucket.take()) this.handleSignText(me, msg); return; }
    if (msg.type === 'sleep') { if (me.chatBucket.take()) this.handleSleep(ws, me, msg); return; }

    if (msg.type === 'chestOpen') {
      const pos = this.reachable(me, msg);
      if (!pos || !isContainer(this.blockAt(...pos))) return;
      me.chest = pos.join(',');
      const [x, y, z] = pos;
      this.send(ws, { type: 'chestData', x, y, z, slots: this.chests.get(me.chest) || new Array(CHEST_SLOTS).fill(null) });
      return;
    }
    if (msg.type === 'chestClose') { me.chest = null; return; }
    if (msg.type === 'chestSwap') { this.handleChestSwap(ws, me, msg); return; }

    if (msg.type === 'feedMob') {
      const m = this.mobs.get(Math.round(msg.mobId));
      if (!m || Math.hypot(m.x - me.x, m.z - me.z) > 6) return;
      if (MOB_TYPES[m.type].pet) { this.handleTame(ws, me, m, msg.itemId); return; }
      if (!canFeed(m, msg.itemId)) return;
      if (!m.kept && [...this.mobs.values()].filter((o) => o.kept).length >= MAX_KEPT_ANIMALS) return;
      feed(m);
      this.send(ws, { type: 'fed', itemId: msg.itemId });
      this.broadcast({ type: 'mobLove', id: m.id });
      return;
    }

    if (msg.type === 'petSit') {
      const m = this.mobs.get(Math.round(msg.mobId));
      if (!m || m.owner !== me.key || Math.hypot(m.x - me.x, m.z - me.z) > 6) return;
      m.sitting = !m.sitting;
      this.announcePet(m);
      return;
    }

    if (msg.type === 'chat') {
      if (!me.chatBucket.take()) return;
      const text = String(msg.text || '').slice(0, 200).trim();
      if (!text) return;
      this.broadcast({ type: 'chat', id: me.id, username: me.username, text });
      return;
    }

    if (msg.type === 'mobAttack') {
      const mobId = Math.round(msg.mobId);
      const m = this.mobs.get(mobId);
      if (!m || m.owner) return; // already gone (client was mid-swing), or somebody's dog
      const dist = Math.hypot(m.x - me.x, m.y + 0.9 - (me.y + 1.6), m.z - me.z);
      if (dist > 5) return; // generous melee-reach sanity check, not full anti-cheat
      if (!this.canHit(me, m)) return; // walls protect
      const now = Date.now();
      if (me.lastAttackAt && now - me.lastAttackAt < 300) return; // rate-limit swing spam
      me.lastAttackAt = now;
      // Trust the client's declared damage but clamp it to what any real
      // weapon in this game can deal - a modified client can't one-shot
      // the shared population for everyone.
      const damage = Math.max(0, Math.min(10, Number(msg.damage) || 0));
      if (damage <= 0) return;

      m.health -= damage;
      if (m.health <= 0) {
        this.killMob(mobId, m);
      } else {
        this.broadcast({ type: 'mobHurt', id: mobId });
      }
      return;
    }

    if (msg.type === 'playerAttack') {
      // PvP: health stays client-authoritative (same as mobAttackPlayer) -
      // the server's job is just to validate the swing is plausible and
      // relay it to exactly the targeted player, not broadcast it to everyone.
      const targetId = Math.round(msg.targetId);
      if (targetId === me.id) return; // can't attack yourself
      const targetWs = this.wsByPlayerId.get(targetId);
      if (!targetWs) return; // target disconnected mid-swing
      const target = this.players.get(targetWs);
      if (!target) return;
      // Same eye-height compensation as mobAttack's reach check above -
      // x/z/me/target are feet positions, so comparing raw y would
      // under/over-count vertical distance whenever the two players aren't
      // standing at exactly the same height.
      const dist = Math.hypot(target.x - me.x, (target.y + 1.0) - (me.y + 1.6), target.z - me.z);
      if (dist > 5) return; // generous melee-reach sanity check, not full anti-cheat
      if (!this.canHit(me, target)) return; // walls protect
      const now = Date.now();
      if (me.lastAttackAt && now - me.lastAttackAt < 300) return; // rate-limit swing spam (shared with mobAttack)
      me.lastAttackAt = now;
      const damage = Math.max(0, Math.min(10, Number(msg.damage) || 0));
      if (damage <= 0) return;

      let dx = target.x - me.x, dz = target.z - me.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      this.send(targetWs, { type: 'playerAttackedBy', damage, attackerId: me.id, attackerName: me.username, knockX: dx * 4, knockZ: dz * 4 });
      return;
    }

    if (msg.type === 'gunHit') {
      // Arcade-only, and only against another arcade player - guns never
      // affect the survival world/its players even if someone were to
      // wander the 3000+ blocks out to the arena's coordinates.
      if (me.mode !== 'arcade') return;
      const targetId = Math.round(msg.targetId);
      if (targetId === me.id) return;
      const targetWs = this.wsByPlayerId.get(targetId);
      if (!targetWs) return;
      const target = this.players.get(targetWs);
      if (!target || target.mode !== 'arcade') return;

      const now = Date.now();
      if (me.lastGunShotAt && now - me.lastGunShotAt < GUN_RATE_LIMIT_MS) return;
      me.lastGunShotAt = now;

      const dist = Math.hypot(target.x - me.x, (target.y + 1.0) - (me.y + 1.6), target.z - me.z);
      if (dist > 80) return; // over the longest gun's range (Rifle: 70) - generous cap, not full anti-cheat

      if (!this.hasLineOfSight(me.x, me.y + 1.6, me.z, target.x, target.y + 1.0, target.z)) return;

      const damage = Math.max(0, Math.min(20, Number(msg.damage) || 0));
      if (damage <= 0) return;

      this.send(targetWs, {
        type: 'gunHitYou', damage, attackerId: me.id, attackerName: me.username,
        weaponName: String(msg.weaponName || 'a gun').slice(0, 30),
      });
      return;
    }

    if (msg.type === 'arcadeDeathReport') {
      // The victim's own client reports its death (same client-authoritative-
      // health pattern as mobAttackPlayer/playerAttackedBy - the server never
      // tracks player HP itself) so the server can attribute the kill/death
      // and broadcast an updated scoreboard to everyone in the arena.
      if (me.mode !== 'arcade') return;
      const stats = this.arcadeStats.get(me.id);
      if (!stats) return;
      const nowMs = Date.now();
      if (me.lastDeathReportAt && nowMs - me.lastDeathReportAt < LIMITS.deathReportCooldownMs) return; // can't die twice in a row
      me.lastDeathReportAt = nowMs;
      stats.deaths++;
      this.arcadeStatsByKey.set(me.key, { ...stats });
      if (this.persistent) saveArcadeStat(me.key, stats.kills, stats.deaths, this.persistenceId); // fire-and-forget, no-op if Postgres isn't up
      let killerName = null;
      const killerId = msg.killerId != null ? Math.round(msg.killerId) : null;
      if (killerId != null && killerId !== me.id) {
        const killerStats = this.arcadeStats.get(killerId);
        if (killerStats) {
          killerStats.kills++;
          const killerWs = this.wsByPlayerId.get(killerId);
          const killerPlayer = killerWs ? this.players.get(killerWs) : null;
          killerName = killerPlayer?.username || null;
          if (killerPlayer) {
            this.arcadeStatsByKey.set(killerPlayer.key, { ...killerStats });
            if (this.persistent) saveArcadeStat(killerPlayer.key, killerStats.kills, killerStats.deaths, this.persistenceId);
          }
        }
      }
      this.broadcast({
        type: 'arcadeKillFeed',
        killerId, killerName, victimId: me.id, victimName: me.username,
        scoreboard: this.buildArcadeScoreboard(),
      });
      return;
    }

    if (msg.type === 'gunFired') {
      // Purely cosmetic (a tracer/muzzle-flash for everyone else's view) -
      // gunHit above is what actually validates and applies damage, so
      // there's nothing to cheat by lying about a shot's visual here.
      if (me.mode !== 'arcade') return;
      const [ox, oy, oz] = [msg.ox, msg.oy, msg.oz].map((v) => num(v, -LIMITS.worldLimit, LIMITS.worldLimit));
      const [dx, dy, dz] = [msg.dx, msg.dy, msg.dz].map((v) => num(v, -1e3, 1e3));
      if ([ox, oy, oz, dx, dy, dz].includes(null)) return;
      this.broadcast({
        type: 'gunTracer',
        shooterId: me.id,
        ox, oy, oz, dx, dy, dz,
        range: Math.max(0, Math.min(100, Number(msg.range) || 40)),
      }, ws);
    }
  }
}
