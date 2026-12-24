// What the villages ask for. A village posts one order at a time; goods put in
// a depot near it (by hand, or by cargo wagon) are counted here, and when they
// are all there the village builds what it asked for, leaves a reward in the
// depot and posts the next order. Pure logic: solo play runs it (creation.js)
// and so does the game server (gameRoom.js).
import { BLOCK, getBlock } from './blocks.js';

export const ORDER_RADIUS = 48;   // a depot this close to the well belongs to the village
const CHECK_SECONDS = 1;
const STACK = 64;
const B = BLOCK;

const id = (key) => {
  if (!B[key]) throw new Error(`orders: unknown item ${key}`);
  return B[key].id;
};
const list = (pairs) => pairs.map(([key, count]) => ({ id: id(key), count }));

// ---- what gets built --------------------------------------------------------
// Each builder calls put(dx, dy, dz, key) with offsets from the well: dy 0 is
// where you stand. put() fills empty space only, so nothing a player has built
// is ever replaced; pave() may also replace natural ground.

function lamps(put) {
  for (const [x, z] of [[-6, -6], [6, -6], [-6, 6], [6, 6]]) {
    put(x, 0, z, 'WOOD'); put(x, 1, z, 'WOOD'); put(x, 2, z, 'TORCH');
  }
}

function square(put, pave) {
  for (let x = -5; x <= 5; x++) {
    for (let z = -5; z <= 5; z++) if (Math.max(Math.abs(x), Math.abs(z)) >= 4) pave(x, -1, z, 'STONE_BRICKS');
  }
}

function farm(put, pave) {
  for (let x = -18; x <= -11; x++) {
    for (let z = -3; z <= 3; z++) {
      if (z === 0) { pave(x, -1, z, 'WATER'); continue; }
      pave(x, -1, z, 'FARMLAND');
      put(x, 0, z, 'WHEAT_CROP_0');
    }
  }
}

function house(put) {
  const x0 = -3, x1 = 3, z0 = 10, z1 = 15;
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
      const wall = x === x0 || x === x1 || z === z0 || z === z1;
      for (let y = 0; y <= 2; y++) {
        if (!wall || (z === z0 && x === 0 && y < 2)) continue; // the doorway faces the well
        const window = y === 1 && !corner && (x === 0 || z === 12);
        put(x, y, z, corner ? 'WOOD' : window ? 'GLASS' : 'PLANKS');
      }
      put(x, 3, z, 'PLANKS');
    }
  }
  put(-2, 0, 14, 'CRAFTING_TABLE');
  put(2, 0, 14, 'TORCH');
}

function waterTower(put) {
  for (const [x, z] of [[12, -2], [16, -2], [12, 2], [16, 2]]) {
    for (let y = 0; y < 5; y++) put(x, y, z, 'CONCRETE');
  }
  for (let x = 12; x <= 16; x++) for (let z = -2; z <= 2; z++) put(x, 5, z, 'STONE_BRICKS');
  for (let x = 12; x <= 16; x++) {
    for (let z = -2; z <= 2; z++) if (x === 12 || x === 16 || Math.abs(z) === 2) put(x, 6, z, 'STONE_BRICKS');
  }
  for (let x = 13; x <= 15; x++) for (let z = -1; z <= 1; z++) put(x, 6, z, 'WATER'); // after its walls
}

function clockTower(put) {
  for (let y = 0; y < 11; y++) {
    for (let x = 7; x <= 9; x++) {
      for (let z = 7; z <= 9; z++) if (x !== 8 || z !== 8) put(x, y, z, y === 8 ? 'SNOW' : 'CONCRETE');
    }
  }
  for (let x = 7; x <= 9; x++) for (let z = 7; z <= 9; z++) put(x, 11, z, 'BRICK');
  put(8, 12, 8, 'GLOW_CRYSTAL');
}

// ---- the orders -------------------------------------------------------------

const ORDERS = [
  { name: 'Street lamps', done: 'Lamps now light the square', needs: list([['PLANKS', 16], ['COBBLE', 8]]), reward: list([['IRON_INGOT', 4]]), build: lamps },
  { name: 'A paved square', done: 'The square round the well is paved', needs: list([['STONE_BRICKS', 16], ['GRAVEL', 8]]), reward: list([['COAL', 12]]), build: square },
  { name: 'A village farm', done: 'The new farm is sown', needs: list([['PLANKS', 12], ['WHEAT_SEEDS', 8]]), reward: list([['IRON_INGOT', 6]]), build: farm },
  { name: 'A new house', done: 'A family has a new house', needs: list([['PLANKS', 32], ['GLASS', 6], ['BRICK', 12]]), reward: list([['GOLD_INGOT', 3]]), build: house },
  { name: 'A water tower', done: 'The water tower is full', needs: list([['CEMENT', 8], ['STEEL_INGOT', 6]]), reward: list([['DIAMOND', 2]]), build: waterTower },
  { name: 'A clock tower', done: 'The clock tower stands', needs: list([['CONCRETE', 16], ['IRON_INGOT', 8], ['GLOW_CRYSTAL', 1]]), reward: list([['DIAMOND', 4]]), build: clockTower },
];
// Once everything is built, the village still needs supplies, for ever.
const SUPPLIES = [
  { name: 'Bricks for repairs', done: 'Repairs are under way', needs: list([['BRICK', 16]]), reward: list([['IRON_INGOT', 4]]) },
  { name: 'Grain for the winter', done: 'The stores are full', needs: list([['WHEAT', 12]]), reward: list([['DIAMOND', 1]]) },
  { name: 'Stone for the roads', done: 'The roads are mended', needs: list([['COBBLE', 48]]), reward: list([['GOLD_INGOT', 2]]) },
];

export const orderFor = (level) => ORDERS[level] || SUPPLIES[(level - ORDERS.length) % SUPPLIES.length];

/** "Planks 10/16, Cobble 0/8" */
export function progressText(level, have = []) {
  return orderFor(level).needs.map((n, i) => `${getBlock(n.id).name} ${Math.min(n.count, have[i] || 0)}/${n.count}`).join(', ');
}

/** The nearest village within `reach` of a position, as its number, or -1. */
export function villageNear(villages, x, z, reach) {
  let best = -1, far = reach;
  villages.forEach((v, i) => {
    const d = Math.hypot(v.centerX - x, v.centerZ - z);
    if (d < far) { best = i; far = d; }
  });
  return best;
}

const countIn = (stores, itemId) => stores.reduce((sum, s) => sum + s.slots.reduce((n, x) => n + (x?.id === itemId ? x.count : 0), 0), 0);

function takeFrom(stores, itemId, count) {
  for (const store of stores) {
    for (let i = 0; i < store.slots.length && count > 0; i++) {
      const x = store.slots[i];
      if (x?.id !== itemId) continue;
      const n = Math.min(x.count, count);
      store.slots[i] = x.count > n ? { ...x, count: x.count - n } : null;
      store.changed = true;
      count -= n;
    }
  }
}

function putInto(store, itemId, count) {
  for (let i = 0; i < store.slots.length && count > 0; i++) {
    const x = store.slots[i];
    if (x && (x.id !== itemId || x.count >= STACK)) continue;
    const n = Math.min(count, STACK - (x?.count || 0));
    store.slots[i] = { id: itemId, count: (x?.count || 0) + n };
    store.changed = true;
    count -= n;
  }
  return count; // what did not fit
}

export class VillageOrders {
  /** `villages` come from world.buildVillage(); `levels` is what was saved. */
  constructor(villages, levels = []) {
    this.villages = villages;
    this.levels = villages.map((_, i) => Math.max(0, Math.floor(levels?.[i]) || 0));
    this.have = villages.map(() => []);
    this.clock = 0;
  }

  /** Counts the depots about once a second. Returns the orders just filled. */
  step(dt, sim) {
    this.clock += dt;
    if (this.clock < CHECK_SECONDS) return [];
    this.clock = 0;
    const filled = [];
    this.villages.forEach((village, i) => {
      const stores = this._depots(village, sim);
      const order = orderFor(this.levels[i]);
      this.have[i] = order.needs.map((n) => countIn(stores, n.id));
      if (!stores.length || order.needs.some((n, k) => this.have[i][k] < n.count)) return;

      for (const n of order.needs) takeFrom(stores, n.id, n.count);
      const spare = [];
      for (const r of order.reward) {
        const left = putInto(stores[0], r.id, r.count);
        if (left > 0) spare.push({ id: r.id, count: left });
      }
      for (const s of stores) if (s.changed) sim.setSlots(...s.at, s.slots);
      if (spare.length) sim.out.drops.push({ x: stores[0].at[0], y: stores[0].at[1] + 1, z: stores[0].at[2], items: spare });
      if (order.build) this._build(village, order.build, sim);

      filled.push({ village: i, name: order.name, done: order.done });
      this.levels[i] += 1;
      this.have[i] = [];
    });
    return filled;
  }

  // The village's own depot and any a player has set up nearby.
  _depots(village, sim) {
    const cells = new Map([[village.depot.join(','), village.depot]]);
    for (const [k, at] of sim.depots) {
      if (Math.hypot(at[0] - village.centerX, at[2] - village.centerZ) <= ORDER_RADIUS) cells.set(k, at);
    }
    const stores = [];
    for (const at of cells.values()) {
      if (!sim.isLoaded(at[0], at[2]) || sim.get(...at) !== B.DEPOT.id) continue;
      stores.push({ at, slots: sim.getSlots(...at).slice(), changed: false });
    }
    return stores;
  }

  _build(village, build, sim) {
    const { centerX: cx, centerZ: cz, baseY: y } = village;
    const empty = new Set([B.AIR.id, B.TALL_GRASS.id, B.RED_FLOWER.id, B.YELLOW_FLOWER.id]);
    const ground = new Set([B.GRASS.id, B.DIRT.id, B.SAND.id, B.GRAVEL.id, B.SNOW.id, B.STONE.id]);
    const set = (dx, dy, dz, key, over) => {
      const at = [cx + dx, y + dy, cz + dz];
      if (over.has(sim.get(...at))) sim.set(...at, id(key));
    };
    build((dx, dy, dz, key) => set(dx, dy, dz, key, empty), (dx, dy, dz, key) => set(dx, dy, dz, key, ground));
  }
}
