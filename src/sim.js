// World rules that play out over blocks: things falling off their support, the
// two halves of a door, circuit, crops and TNT. Pure logic - no THREE, no DOM.
// The game server runs it in multiplayer (gameRoom.js), the client runs the
// same code in solo play (creation.js), so both behave identically.
//
// The host supplies:
//   getBlock(x, y, z) -> id
//   setBlock(x, y, z, id) -> false if the change could not be stored
//   isLoaded(x, z) -> false to pause timers there (optional)
// Everything that happened is collected and read with flush().
import {
  BLOCK, BED_BASE, FLOW_BASE, FALLING_WATER, getBlock, getDrops, isSturdy, isSolid, isWater, isFlowing, doorId, DIRS, CROP_BASE,
  PISTON_DIRS, SIGNAL_WALL_BASE, pistonId, pistonHeadId, repeaterId, isPushable, cartId, nextRail,
} from './blocks.js';
import { CHUNK_HEIGHT } from './chunkConsts.js';
import { stepIndustry, switchedOff, isIndustry, CONTAINER_SLOTS, CRANK_SECONDS } from './industry.js';

const INDUSTRY_TICK = 0.25;

const WIRE_MAX = 2048;       // wires in one connected line
const BUTTON_SECONDS = 1.2;
const FUSE_SECONDS = 3;
const TNT_RADIUS = 3;
const TNT_MAX = 64;          // primed at once
const TORCH_DELAY = 0.2;     // an inverter reacts after this, so loops tick instead of hanging
const REPEATER_STEP = 0.1;   // per repeater delay setting
const PISTON_DELAY = 0.1;
const PUSH_LIMIT = 12;
const GROW_TICK = 2;
const GROW_CHANCE = 0.05;    // per GROW_TICK; about 40 s per stage on dry farmland
const NEIGHBOURS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CART_DELAY = 0.25;     // a wagon goes one cell per step
const WATER_DELAY = 0.25;    // water creeps one cell per step
const FALL_DELAY = 0.1;
const MAX_JOBS_PER_TICK = 300;
const FIRE_TICK = 0.6;
const FIRE_MAX = 200;
const LEAF_REACH = 5;        // how far through leaves a log keeps them alive
const WIRE_STEPS = [];
for (const [dx, , dz] of DIRS) for (const dy of [0, 1, -1]) WIRE_STEPS.push([dx, dy, dz]);

const key = (x, y, z) => `${x},${y},${z}`;
const def = (id) => getBlock(id);
const isWire = (id) => def(id)?.wire === true;
const isCircuit = (id) => { const b = def(id); return !!b && (!!b.circuit || !!b.door || !!b.openable); };
const isSignal = (id) => { const b = def(id); return b?.wire === true || b?.circuit === 'source' || !!b?.repeater; };
// What a piston may push into: empty space, water, and small things that break off.
const givesWay = (id) => {
  if (id === BLOCK.AIR.id) return true;
  const b = def(id);
  return !!b && !b.solid && !b.door && !b.openable && !b.sign && !b.ladder;
};
const isGravityBlock = (id) => id === BLOCK.SAND.id || id === BLOCK.GRAVEL.id;
// What water pours into (and washes away): air and small things that are not solid.
const floods = (id) => {
  if (id === BLOCK.AIR.id) return true;
  const b = def(id);
  return !!b && !b.solid && !b.fluid && !b.ladder && !b.sign && !b.door && !b.openable && !b.cable;
};

export class Sim {
  constructor({ getBlock: get, setBlock: set, isLoaded = () => true, random = Math.random, getSlots, setSlots }) {
    // What containers hold. The host passes its own store; alone, the rules keep one.
    const slots = new Map();
    this.getSlots = getSlots || ((x, y, z) => slots.get(key(x, y, z))?.slice() || new Array(CONTAINER_SLOTS).fill(null));
    this.setSlots = setSlots || ((x, y, z, list) => { if (list) slots.set(key(x, y, z), list.slice()); else slots.delete(key(x, y, z)); });
    this.industry = new Map(); // machines, generators and devices: key -> [x, y, z]
    this.depots = new Map();   // village depots players have placed: key -> [x, y, z]
    this.progress = new Map();
    this.fuel = new Map();     // coal engines: seconds of burning left
    this.industryClock = 0;
    this.get = get;
    this.write = set;
    this.isLoaded = isLoaded;
    this.random = random;
    this.crops = new Map();   // key -> [x, y, z]
    this.plates = new Map();  // key -> [x, y, z]
    this.plateHold = new Map(); // key -> seconds the plate still stays down
    this.timers = new Map();  // key -> { pos, left, kind }
    this.growClock = 0;
    this.jobs = new Map();    // "kind:x,y,z" -> { kind, pos, due }
    this.clock = 0;
    this.fires = new Map();   // key -> { pos, age, life }
    this.saplings = new Map();
    this.fireClock = 0;
    this.raining = false;      // set by the host (weather.js)
    this.recheck = new Map(); // delayed parts to look at again (after loading a world)
    this.out = { changes: [], drops: [], explosions: [] };
  }

  flush() {
    const out = this.out;
    this.out = { changes: [], drops: [], explosions: [] };
    return out;
  }

  // Writes one block and records it: [x, y, z, newId, oldId].
  set(x, y, z, id) {
    const old = this.get(x, y, z);
    if (old === id) return true;
    if (this.write(x, y, z, id) === false) return false;
    this.out.changes.push([x, y, z, id, old]);
    this.track(x, y, z, id);
    this.disturb(x, y, z, id, old);
    return true;
  }

  schedule(kind, x, y, z, delay) {
    const k = `${kind}:${x},${y},${z}`;
    if (!this.jobs.has(k)) this.jobs.set(k, { kind, pos: [x, y, z], due: this.clock + delay });
  }

  // A block changed here: wake whatever around it may now move or live differently.
  disturb(x, y, z, id, old) {
    // A pump that was broken or blown up takes its water with it.
    if (old === BLOCK.PUMP_ON.id && id !== BLOCK.PUMP.id && id !== old) switchedOff(this, [x, y, z], def(old));
    for (const [dx, dy, dz] of [[0, 0, 0], ...NEIGHBOURS]) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      const n = this.get(nx, ny, nz);
      if (isGravityBlock(n)) this.schedule('fall', nx, ny, nz, FALL_DELAY);
      // A neighbouring cell water could move into, or water that may have lost its feed.
      if (isFlowing(n)) this.schedule('water', nx, ny, nz, WATER_DELAY);
      else if (floods(n) && this.touchesWater(nx, ny, nz)) this.schedule('water', nx, ny, nz, WATER_DELAY);
    }
    // Grass creeps onto bare dirt and dies when covered.
    const reach = id === BLOCK.GRASS.id ? 1 : 0;
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        for (let dy = -1; dy <= reach; dy++) {
          const n = this.get(x + dx, y + dy, z + dz);
          if (n === BLOCK.DIRT.id || n === BLOCK.GRASS.id) this.schedule('grass', x + dx, y + dy, z + dz, 5 + this.random() * 25);
        }
      }
    }
    // A log or leaf that went away may leave leaves with nothing to hang from.
    if ((old === BLOCK.WOOD.id || old === BLOCK.LEAVES.id) && id !== old) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            if (this.get(x + dx, y + dy, z + dz) === BLOCK.LEAVES.id) {
              this.schedule('decay', x + dx, y + dy, z + dz, 1 + this.random() * 4);
            }
          }
        }
      }
    }
  }

  touchesWater(x, y, z) {
    return isWater(this.get(x, y + 1, z)) || SIDES.some(([dx, dz]) => isWater(this.get(x + dx, y, z + dz)));
  }

  /** Remembers blocks that do something over time (also used when loading a world). */
  track(x, y, z, id) {
    const k = key(x, y, z);
    const b = def(id);
    if (isIndustry(id)) this.industry.set(k, [x, y, z]);
    else { this.industry.delete(k); this.progress.delete(k); this.fuel.delete(k); }
    if (id === BLOCK.DEPOT.id) this.depots.set(k, [x, y, z]); else this.depots.delete(k);
    if (isGravityBlock(id)) this.schedule('fall', x, y, z, FALL_DELAY);
    if (isFlowing(id)) this.schedule('water', x, y, z, WATER_DELAY);
    if (b?.cart?.moving) this.schedule('cart', x, y, z, CART_DELAY);
    if (id === BLOCK.DIRT.id) this.schedule('grass', x, y, z, 5 + this.random() * 25);
    if (id === BLOCK.FARMLAND.id) this.schedule('dry', x, y, z, 60 + this.random() * 60);
    if (id === BLOCK.FIRE.id) {
      if (!this.fires.has(k)) this.fires.set(k, { pos: [x, y, z], age: 0, life: 6 + this.random() * 8 });
    } else this.fires.delete(k);
    if (b?.sapling) this.saplings.set(k, [x, y, z]); else this.saplings.delete(k);
    if (b?.crop && b.crop.stage < 3) this.crops.set(k, [x, y, z]); else this.crops.delete(k);
    if (id === BLOCK.PLATE.id || id === BLOCK.PLATE_ON.id) this.plates.set(k, [x, y, z]); else this.plates.delete(k);
    if (id === BLOCK.BUTTON_ON.id) this.timers.set(k, { pos: [x, y, z], left: BUTTON_SECONDS, kind: 'button' });
    else if (id === BLOCK.HAND_CRANK_ON.id) {
      if (!this.timers.has(k)) this.timers.set(k, { pos: [x, y, z], left: CRANK_SECONDS, kind: 'crank' });
    } else if (id === BLOCK.TNT_PRIMED.id) {
      if (!this.timers.has(k)) this.timers.set(k, { pos: [x, y, z], left: FUSE_SECONDS, kind: 'tnt' });
    } else if (this.timers.get(k)?.kind !== 'part') this.timers.delete(k);
    if (b?.signalTorch || b?.repeater || b?.piston) this.recheck.set(k, [x, y, z]);
  }

  /** Call after a block was changed by someone else (a player's own edit). */
  afterChange(x, y, z, oldId) {
    const id = this.get(x, y, z);
    this.track(x, y, z, id);
    if (id !== oldId) this.disturb(x, y, z, id, oldId);

    // Breaking one half of a door takes the other half with it.
    const was = def(oldId)?.door;
    if (was && !def(id)?.door) {
      const oy = was.top ? y - 1 : y + 1;
      const other = def(this.get(x, oy, z))?.door;
      if (other && other.top !== was.top) {
        this.set(x, oy, z, BLOCK.AIR.id);
        this.afterChange(x, oy, z, doorId(other.facing, other.top, other.open));
      }
    }

    // So does a bed.
    const bed = def(oldId)?.bed;
    if (bed && !def(id)?.bed) {
      const [dx, , dz] = DIRS[bed.facing];
      const ox = bed.head ? x - dx : x + dx, oz = bed.head ? z - dz : z + dz;
      if (this.get(ox, y, oz) === BED_BASE + bed.facing * 2 + (bed.head ? 0 : 1)) {
        this.set(ox, y, oz, BLOCK.AIR.id);
        this.afterChange(ox, y, oz, BED_BASE + bed.facing * 2 + (bed.head ? 0 : 1));
      }
    }

    // A piston and its head go together.
    const wasPiston = def(oldId)?.piston;
    if (wasPiston?.extended && !def(id)?.piston) {
      const [dx, dy, dz] = PISTON_DIRS[wasPiston.facing];
      if (this.get(x + dx, y + dy, z + dz) === pistonHeadId(wasPiston.facing)) {
        this.set(x + dx, y + dy, z + dz, BLOCK.AIR.id);
        this.afterChange(x + dx, y + dy, z + dz, pistonHeadId(wasPiston.facing));
      }
    }
    const wasHead = def(oldId)?.pistonHead;
    if (wasHead && !def(id)?.pistonHead) {
      const [dx, dy, dz] = PISTON_DIRS[wasHead.facing];
      const base = this.get(x - dx, y - dy, z - dz);
      const piston = def(base)?.piston;
      if (piston?.extended && piston.facing === wasHead.facing) this.pop(x - dx, y - dy, z - dz, base);
    }

    this.checkSupport(x, y, z);

    if (isCircuit(oldId) || isCircuit(id) || NEIGHBOURS.some(([dx, dy, dz]) => isCircuit(this.get(x + dx, y + dy, z + dz)))) {
      // A wire or power source that was just removed still matters to a door beside it.
      this.updateCircuit(x, y, z, isSignal(oldId) && !isSignal(id));
    }
  }

  // Pops whatever around (x, y, z) was resting on it and no longer can.
  checkSupport(x, y, z) {
    const id = this.get(x, y, z);
    const above = this.get(x, y + 1, z);
    const a = def(above);
    if (a?.needsFloor && !isSturdy(id)) this.pop(x, y + 1, z, above);
    if (a?.crop && id !== BLOCK.FARMLAND.id) this.pop(x, y + 1, z, above);
    if (id === BLOCK.FARMLAND.id && isSturdy(above)) {
      this.set(x, y, z, BLOCK.DIRT.id);
    }
    for (let f = 0; f < 4; f++) {
      const [dx, , dz] = DIRS[f];
      // A block that hangs on a wall in direction f sits on the opposite side.
      const nx = x - dx, nz = z - dz;
      const n = this.get(nx, y, nz);
      if (def(n)?.attach === f && !isSturdy(id)) this.pop(nx, y, nz, n);
    }
  }

  pop(x, y, z, id) {
    const items = getDrops(id, this.random);
    if (!this.set(x, y, z, BLOCK.AIR.id)) return;
    if (items.length) this.out.drops.push({ x, y, z, items });
    this.afterChange(x, y, z, id);
  }

  /** Right click on a door, lever or button. Returns true if it did something. */
  interact(x, y, z) {
    const id = this.get(x, y, z);
    const b = def(id);
    if (!b) return false;
    if (b.sapling) return this.random() < 0.45 && this.growTree(x, y, z);
    if (b.cart) return this.sendCart(x, y, z);
    if (b.door) {
      this.setDoor(x, y, z, !b.door.open);
      return true;
    }
    if (b.openable) return this.set(x, y, z, b.toggle);
    if (b.generator?.type === 'crank') { // wind it up; turning it again restarts the time
      this.timers.delete(key(x, y, z));
      if (b.generator.on) this.track(x, y, z, id); else this.set(x, y, z, BLOCK.HAND_CRANK_ON.id);
      return true;
    }
    if (b.repeater) { // each click makes it wait longer: 1, 2, 3, 4, 1
      return this.set(x, y, z, repeaterId(b.repeater.facing, (b.repeater.delay % 4) + 1, b.on));
    }
    let next = null;
    if (id === BLOCK.LEVER.id) next = BLOCK.LEVER_ON.id;
    else if (id === BLOCK.LEVER_ON.id) next = BLOCK.LEVER.id;
    else if (id === BLOCK.BUTTON.id) next = BLOCK.BUTTON_ON.id;
    if (next === null || !this.set(x, y, z, next)) return false;
    this.updateCircuit(x, y, z);
    return true;
  }

  setDoor(x, y, z, open) {
    const d = def(this.get(x, y, z))?.door;
    if (!d) return;
    const bottom = d.top ? y - 1 : y;
    for (const [dy, top] of [[0, false], [1, true]]) {
      const cur = def(this.get(x, bottom + dy, z))?.door;
      if (cur && cur.top === top) this.set(x, bottom + dy, z, doorId(cur.facing, top, open));
    }
  }

  /** Lights a TNT block. */
  ignite(x, y, z, fuse = FUSE_SECONDS) {
    if (this.get(x, y, z) !== BLOCK.TNT.id) return false;
    let primed = 0;
    for (const t of this.timers.values()) if (t.kind === 'tnt') primed++;
    if (primed >= TNT_MAX) return false;
    if (!this.set(x, y, z, BLOCK.TNT_PRIMED.id)) return false;
    this.timers.set(key(x, y, z), { pos: [x, y, z], left: fuse, kind: 'tnt' });
    return true;
  }

  // ---- circuit -------------------------------------------------------------
  // A change is followed only as far as it reaches: along the wires it touches,
  // then to the parts beside them. Torches, repeaters and pistons answer after a
  // delay, which carries a signal on through a circuit of any size.

  /** Does the block at `from` push power into the neighbouring cell `to`? */
  emits(from, to) {
    const id = this.get(from[0], from[1], from[2]);
    if (id === BLOCK.WIRE_ON.id) return to[1] <= from[1]; // dust never powers what is above it
    const b = def(id);
    if (!b?.on) return false;
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
    if (b.repeater) {
      const [fx, , fz] = DIRS[b.repeater.facing];
      return dx === fx && dy === 0 && dz === fz; // only out of the front
    }
    if (b.circuit !== 'source') return false;
    if (b.signalTorch) {
      // A torch does not power the block it is fixed to.
      if (b.attach === undefined) return dy !== -1;
      const [ax, , az] = DIRS[b.attach];
      return !(dx === ax && dy === 0 && dz === az);
    }
    return true;
  }

  powered(x, y, z, skip = null) {
    return NEIGHBOURS.some(([dx, dy, dz]) => {
      const n = [x + dx, y + dy, z + dz];
      if (skip && n[0] === skip[0] && n[1] === skip[1] && n[2] === skip[2]) return false;
      return this.emits(n, [x, y, z]);
    });
  }

  // A solid block that a repeater, torch or switch drives hard enough to feed wire beside it.
  stronglyPowered(x, y, z) {
    if (!isSturdy(this.get(x, y, z))) return false;
    return NEIGHBOURS.some(([dx, dy, dz]) => {
      const n = [x + dx, y + dy, z + dz];
      const b = def(this.get(...n));
      if (!b?.on || b.wire || !this.emits(n, [x, y, z])) return false;
      if (b.repeater) return true;
      if (b.signalTorch) return dy === -1; // a torch drives the block above it
      return dy === 1 && b.id !== BLOCK.SIGNAL_BLOCK.id; // a lever, button or plate drives the block under it
    });
  }

  // Wires joined to this one: level, or a step up or down unless a block cuts the corner.
  wireLinks(x, y, z) {
    const out = [];
    for (const [dx, , dz] of DIRS) {
      for (const dy of [0, 1, -1]) {
        if (!isWire(this.get(x + dx, y + dy, z + dz))) continue;
        if (dy === 1 && isSturdy(this.get(x, y + 1, z))) continue;
        if (dy === -1 && isSturdy(this.get(x + dx, y, z + dz))) continue;
        out.push([x + dx, y + dy, z + dz]);
      }
    }
    return out;
  }

  updateCircuit(x, y, z, lost = false) {
    const wires = new Map();
    const queue = [];
    const add = (px, py, pz) => {
      const k = key(px, py, pz);
      if (wires.has(k) || wires.size >= WIRE_MAX || !isWire(this.get(px, py, pz))) return;
      wires.set(k, [px, py, pz]);
      queue.push([px, py, pz]);
    };
    add(x, y, z);
    for (const [dx, dy, dz] of NEIGHBOURS) add(x + dx, y + dy, z + dz);
    for (const [dx, dy, dz] of WIRE_STEPS) add(x + dx, y + dy, z + dz);
    // Wire on the far side of a block can be fed through it.
    for (const [dx, dy, dz] of NEIGHBOURS) {
      for (const [ex, ey, ez] of NEIGHBOURS) add(x + dx + ex, y + dy + ey, z + dz + ez);
    }
    while (queue.length) {
      for (const [px, py, pz] of this.wireLinks(...queue.pop())) add(px, py, pz);
    }

    // Spread power from whatever feeds these wires, losing 1 per wire.
    const power = new Map();
    let frontier = [];
    for (const [k, [px, py, pz]] of wires) {
      const fed = NEIGHBOURS.some(([dx, dy, dz]) => {
        const n = [px + dx, py + dy, pz + dz];
        return !isWire(this.get(...n)) && (this.emits(n, [px, py, pz]) || this.stronglyPowered(...n));
      });
      if (fed) { power.set(k, 15); frontier.push([px, py, pz]); }
    }
    for (let level = 14; level > 0 && frontier.length; level--) {
      const next = [];
      for (const p of frontier) {
        for (const q of this.wireLinks(...p)) {
          const k = key(...q);
          if (!wires.has(k) || power.has(k)) continue;
          power.set(k, level);
          next.push(q);
        }
      }
      frontier = next;
    }
    const changed = [[x, y, z]];
    for (const [k, [px, py, pz]] of wires) {
      const want = power.has(k) ? BLOCK.WIRE_ON.id : BLOCK.WIRE.id;
      if (this.get(px, py, pz) === want) continue;
      this.set(px, py, pz, want);
      changed.push([px, py, pz]);
    }

    // Parts beside what changed, and parts that read power through a block there.
    const parts = new Map();
    const look = (px, py, pz) => {
      const b = def(this.get(px, py, pz));
      if (b && (b.circuit && !b.wire || b.door || b.openable)) parts.set(key(px, py, pz), [px, py, pz]);
    };
    for (const [px, py, pz] of changed) {
      look(px, py, pz);
      for (const [dx, dy, dz] of NEIGHBOURS) {
        const nx = px + dx, ny = py + dy, nz = pz + dz;
        look(nx, ny, nz);
        look(nx, ny + 1, nz);
        for (const [fx, , fz] of DIRS) look(nx + fx, ny, nz + fz);
      }
    }
    const lostAt = lost ? [x, y, z] : null;
    const doors = new Set();
    for (const [px, py, pz] of parts.values()) this.react(px, py, pz, lostAt, doors);
  }

  // Is circuit touching this cell (or was, until the change at `lostAt`)?
  touched(x, y, z, lostAt) {
    return NEIGHBOURS.some(([dx, dy, dz]) => {
      const n = [x + dx, y + dy, z + dz];
      if (lostAt && n[0] === lostAt[0] && n[1] === lostAt[1] && n[2] === lostAt[2]) return true;
      const b = def(this.get(...n));
      if (b?.repeater) { // only the output end counts
        const [fx, , fz] = DIRS[b.repeater.facing];
        return n[0] + fx === x && n[1] === y && n[2] + fz === z;
      }
      return b?.wire === true || b?.circuit === 'source';
    });
  }

  react(x, y, z, lostAt = null, doors = new Set()) {
    const id = this.get(x, y, z);
    const b = def(id);
    if (!b) return;
    if (id === BLOCK.LAMP.id || id === BLOCK.LAMP_ON.id) {
      this.set(x, y, z, this.powered(x, y, z) ? BLOCK.LAMP_ON.id : BLOCK.LAMP.id);
    } else if (id === BLOCK.TNT.id) {
      if (this.powered(x, y, z)) this.ignite(x, y, z);
    } else if (b.openable) {
      // Gates and trapdoors obey circuit the same way doors do.
      if (this.touched(x, y, z, lostAt) && this.powered(x, y, z) !== b.open) this.set(x, y, z, b.toggle);
    } else if (b.door) {
      const bottom = b.door.top ? y - 1 : y;
      const dk = key(x, bottom, z);
      if (doors.has(dk)) return;
      doors.add(dk);
      // Only doors that circuit actually touches obey it; others stay as the
      // player left them.
      if (!this.touched(x, bottom, z, lostAt) && !this.touched(x, bottom + 1, z, lostAt)) return;
      const open = this.powered(x, bottom, z) || this.powered(x, bottom + 1, z);
      if (open !== b.door.open) this.setDoor(x, y, z, open);
    } else if (b.signalTorch || b.repeater || b.piston) {
      const k = key(x, y, z);
      const on = this.wanted(x, y, z);
      if (on === null || this.timers.has(k)) return;
      const delay = b.repeater ? b.repeater.delay * REPEATER_STEP : b.piston ? PISTON_DELAY : TORCH_DELAY;
      this.timers.set(k, { pos: [x, y, z], left: delay, kind: 'part', on });
    }
  }

  // The state a delayed part should change to, or null if it is already right.
  wanted(x, y, z) {
    const b = def(this.get(x, y, z));
    if (b?.signalTorch) {
      // An inverter: off while the block it is fixed to is powered.
      const [ax, , az] = b.attach === undefined ? [0, 0, 0] : DIRS[b.attach];
      const on = !this.powered(x + ax, b.attach === undefined ? y - 1 : y, z + az, [x, y, z]);
      return on === !!b.on ? null : on; // a standing torch that is off has no `on` at all
    }
    if (b?.repeater) {
      const f = b.repeater.facing;
      // Another repeater pointing into its side holds it as it is.
      const locked = [1, 3].some((turn) => {
        const [dx, , dz] = DIRS[(f + turn) % 4];
        const side = [x + dx, y, z + dz];
        return def(this.get(...side))?.repeater && this.emits(side, [x, y, z]);
      });
      if (locked) return null;
      const [dx, , dz] = DIRS[f];
      const back = [x - dx, y, z - dz];
      const on = this.emits(back, [x, y, z]) || (isSturdy(this.get(...back)) && this.powered(...back, [x, y, z]));
      return on === !!b.on ? null : on;
    }
    if (b?.piston) {
      const [dx, dy, dz] = PISTON_DIRS[b.piston.facing];
      const on = this.powered(x, y, z, [x + dx, y + dy, z + dz]);
      return on === b.piston.extended ? null : on;
    }
    return null;
  }

  // A delayed part's time has come.
  switchPart(x, y, z, on) {
    const id = this.get(x, y, z);
    const b = def(id);
    if (b?.signalTorch) {
      let next;
      if (b.attach === undefined) next = on ? BLOCK.SIGNAL_TORCH.id : BLOCK.SIGNAL_TORCH_OFF.id;
      else next = SIGNAL_WALL_BASE + b.attach * 2 + (on ? 0 : 1);
      if (next === id || !this.set(x, y, z, next)) return;
      this.updateCircuit(x, y, z);
    } else if (b?.repeater) {
      const next = repeaterId(b.repeater.facing, b.repeater.delay, on);
      if (next === id || !this.set(x, y, z, next)) return;
      this.updateCircuit(x, y, z);
    } else if (b?.piston) {
      this.movePiston(x, y, z, on);
    }
  }

  // ---- pistons --------------------------------------------------------------
  movePiston(x, y, z, extend) {
    const piston = def(this.get(x, y, z))?.piston;
    if (!piston || piston.extended === extend) return;
    const { facing, sticky } = piston;
    const [dx, dy, dz] = PISTON_DIRS[facing];
    const at = (n) => [x + dx * n, y + dy * n, z + dz * n];
    const moved = []; // [cell, id before]
    const place = (cell, id) => {
      const old = this.get(...cell);
      if (old !== id && this.set(...cell, id)) moved.push([cell, old]);
    };

    if (extend) {
      const line = [];
      let n = 1;
      for (; ; n++) {
        const [cx, cy, cz] = at(n);
        if (cy >= CHUNK_HEIGHT || !this.isLoaded(cx, cz)) return;
        const id = this.get(cx, cy, cz);
        if (givesWay(id)) break;
        if (!isPushable(id) || line.length === PUSH_LIMIT) return;
        line.push(id);
      }
      // Something soft at the far end breaks off.
      const end = this.get(...at(n));
      if (end !== BLOCK.AIR.id && !isWater(end)) {
        const items = getDrops(end, this.random);
        if (items.length) { const [ex, ey, ez] = at(n); this.out.drops.push({ x: ex, y: ey, z: ez, items }); }
      }
      for (let i = line.length; i >= 1; i--) place(at(i + 1), line[i - 1]);
      place(at(1), pistonHeadId(facing));
      place([x, y, z], pistonId(facing, sticky, true));
    } else {
      place([x, y, z], pistonId(facing, sticky, false));
      if (this.get(...at(1)) === pistonHeadId(facing)) {
        const pulled = this.get(...at(2));
        if (sticky && isPushable(pulled)) {
          place(at(1), pulled);
          place(at(2), BLOCK.AIR.id);
        } else {
          place(at(1), BLOCK.AIR.id);
        }
      }
    }
    for (const [cell, old] of moved) this.afterChange(...cell, old);
  }

  // ---- time -------------------------------------------------------------------
  /** `feet`: positions of players and animals, for pressure plates. */
  tick(dt, feet = []) {
    if (this.recheck.size) {
      const again = [...this.recheck.values()];
      this.recheck.clear();
      for (const [x, y, z] of again) if (this.isLoaded(x, z)) this.react(x, y, z);
    }
    // A snapshot: a timer started during this tick waits for the next one, so a
    // clock circuit cannot keep re-arming itself inside one long tick.
    for (const [k, t] of [...this.timers]) {
      if (this.timers.get(k) !== t) continue;
      t.left -= dt;
      if (t.left > 1e-6) continue;
      this.timers.delete(k);
      const [x, y, z] = t.pos;
      const id = this.get(x, y, z);
      if (t.kind === 'button' && id === BLOCK.BUTTON_ON.id) {
        this.set(x, y, z, BLOCK.BUTTON.id);
        this.updateCircuit(x, y, z);
      } else if (t.kind === 'crank' && id === BLOCK.HAND_CRANK_ON.id) {
        this.set(x, y, z, BLOCK.HAND_CRANK.id);
      } else if (t.kind === 'tnt' && id === BLOCK.TNT_PRIMED.id) {
        this.explode(x, y, z);
      } else if (t.kind === 'part') {
        this.switchPart(x, y, z, t.on);
      }
    }

    this.runJobs(dt);
    this.industryClock += dt;
    if (this.industryClock >= INDUSTRY_TICK - 1e-6) { stepIndustry(this, this.industryClock); this.industryClock = 0; }
    this.fireClock += dt;
    if (this.fireClock >= FIRE_TICK) { this.fireClock = 0; this.burn(); }

    if (this.plates.size) {
      const stood = new Set(feet.map((p) => key(Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z))));
      for (const [k, [x, y, z]] of this.plates) {
        if (!this.isLoaded(x, z)) continue;
        const id = this.get(x, y, z);
        // It takes a moment to rise, long enough to walk through the door it opened.
        const held = stood.has(k) ? 1 : (this.plateHold.get(k) || 0) - dt;
        if (held > 0) this.plateHold.set(k, held); else this.plateHold.delete(k);
        const want = held > 0 ? BLOCK.PLATE_ON.id : BLOCK.PLATE.id;
        if (id === want || (id !== BLOCK.PLATE.id && id !== BLOCK.PLATE_ON.id)) continue;
        this.set(x, y, z, want);
        this.updateCircuit(x, y, z);
      }
    }

    this.growClock += dt;
    if (this.growClock < GROW_TICK) return;
    this.growClock -= GROW_TICK;
    for (const [, [x, y, z]] of [...this.saplings]) {
      if (this.isLoaded(x, z) && this.random() < 0.03) this.growTree(x, y, z);
    }
    for (const [k, [x, y, z]] of this.crops) {
      if (!this.isLoaded(x, z)) continue;
      const crop = def(this.get(x, y, z))?.crop;
      if (!crop) { this.crops.delete(k); continue; }
      // Rain on the field does even more than a ditch beside it.
      const wet = this.raining && this.openSky(x, y, z) ? 3 : this.nearWater(x, y - 1, z) ? 2 : 1;
      const chance = GROW_CHANCE * wet;
      if (this.random() < chance) this.set(x, y, z, CROP_BASE[crop.kind] + crop.stage + 1);
    }
  }

  runJobs(dt) {
    let done = 0;
    this.clock += dt;
    // Jobs queued while this runs are due later, so nothing cascades within a tick.
    for (const [k, job] of this.jobs) {
      if (job.due > this.clock) continue;
      if (done++ >= MAX_JOBS_PER_TICK) break;
      this.jobs.delete(k);
      const [x, y, z] = job.pos;
      if (!this.isLoaded(x, z)) continue;
      if (job.kind === 'fall') this.fall(x, y, z);
      else if (job.kind === 'water') this.flow(x, y, z);
      else if (job.kind === 'cart') this.moveCart(x, y, z);
      else if (job.kind === 'decay') this.decay(x, y, z);
      else if (job.kind === 'grass') this.spreadGrass(x, y, z);
      else if (job.kind === 'dry') this.dryOut(x, y, z);
    }
  }

  // ---- freight ---------------------------------------------------------------
  // A wagon is a container that runs along the line until it ends, then empties
  // itself into a chest beside it. Sent again, it goes back.

  /** Sends a standing wagon off, or stops a moving one. */
  sendCart(x, y, z) {
    const cart = def(this.get(x, y, z))?.cart;
    if (!cart) return false;
    if (cart.moving) return this.set(x, y, z, cartId(cart.facing, false));
    const get = (a, b, c) => this.get(a, b, c);
    // Onwards if the line goes on, otherwise back the way it came.
    const way = nextRail(get, x, y, z, cart.facing) || nextRail(get, x, y, z, (cart.facing + 2) % 4);
    if (!way) return false;
    return this.set(x, y, z, cartId(way.dir, true));
  }

  moveCart(x, y, z) {
    const cart = def(this.get(x, y, z))?.cart;
    if (!cart?.moving) return;
    const next = nextRail((a, b, c) => this.get(a, b, c), x, y, z, cart.facing);
    if (!next) {
      this.set(x, y, z, cartId(cart.facing, false));
      this.unloadCart(x, y, z);
      return;
    }
    if (!this.isLoaded(next.x, next.z)) { this.schedule('cart', x, y, z, CART_DELAY); return; }
    const load = this.getSlots(x, y, z);
    this.setSlots(next.x, next.y, next.z, load);
    if (!this.set(next.x, next.y, next.z, cartId(next.dir, true))) return;
    this.setSlots(x, y, z, null); // emptied first, or the old cell would spill it
    this.set(x, y, z, BLOCK.RAIL.id);
  }

  // At the end of the line: into the first chest or depot beside the wagon.
  unloadCart(x, y, z) {
    for (const [dx, dz] of SIDES) {
      for (const dy of [0, 1]) {
        const at = [x + dx, y + dy, z + dz];
        const there = this.get(...at);
        if (there !== BLOCK.CHEST.id && there !== BLOCK.DEPOT.id) continue;
        const load = this.getSlots(x, y, z), store = this.getSlots(...at);
        for (let i = 0; i < load.length; i++) {
          let item = load[i] && { ...load[i] };
          if (!item) continue;
          for (let j = 0; j < store.length && item.count > 0; j++) {
            const s = store[j];
            if (!s || s.id !== item.id || s.count >= 64) continue;
            const n = Math.min(item.count, 64 - s.count);
            store[j] = { id: s.id, count: s.count + n };
            item.count -= n;
          }
          const free = item.count > 0 ? store.findIndex((s) => !s) : -1;
          if (free >= 0) { store[free] = item; item = null; }
          load[i] = item && item.count > 0 ? item : null;
        }
        this.setSlots(...at, store);
        this.setSlots(x, y, z, load);
        return;
      }
    }
  }

  // Nothing above but air or leaves: rain reaches it.
  openSky(x, y, z) {
    for (let h = y + 1; h < CHUNK_HEIGHT; h++) if (this.get(x, h, z) !== BLOCK.AIR.id) return false;
    return true;
  }

  // Sand and gravel drop one cell at a time.
  fall(x, y, z) {
    const id = this.get(x, y, z);
    if (!isGravityBlock(id) || y <= 0) return;
    const below = this.get(x, y - 1, z);
    const sinks = isWater(below) || below === BLOCK.AIR.id || below === BLOCK.FIRE.id || below === BLOCK.TALL_GRASS.id;
    if (sinks) {
      if (!this.set(x, y - 1, z, id)) return;
      this.set(x, y, z, BLOCK.AIR.id); // water closes back over it from the sides
      this.schedule('fall', x, y - 1, z, FALL_DELAY);
    } else if (!isSolid(below)) {
      this.pop(x, y, z, id); // landed on a torch or the like: becomes an item
    }
  }

  // What a cell that water can enter should hold: an id, or null for dry.
  waterFor(x, y, z) {
    if (isWater(this.get(x, y + 1, z))) return FALLING_WATER;
    let level = 8, sources = 0;
    for (const [dx, dz] of SIDES) {
      const n = this.get(x + dx, y, z + dz);
      if (!isWater(n)) continue;
      if (n === BLOCK.WATER.id) sources++;
      else {
        // Flowing water only spreads sideways once it has something to rest on.
        const under = this.get(x + dx, y - 1, z + dz);
        if (isWater(under) || floods(under)) continue;
      }
      level = Math.min(level, n === BLOCK.WATER.id || n === FALLING_WATER ? 1 : n - FLOW_BASE + 2);
    }
    // Two sources side by side over solid ground make a third (an endless pool).
    if (sources >= 2) {
      const under = this.get(x, y - 1, z);
      if (under === BLOCK.WATER.id || isSolid(under)) return BLOCK.WATER.id;
    }
    return level <= 7 ? FLOW_BASE + level - 1 : null;
  }

  flow(x, y, z) {
    const id = this.get(x, y, z);
    if (!isFlowing(id) && !floods(id)) return;
    if (SIDES.some(([dx, dz]) => !this.isLoaded(x + dx, z + dz))) return;
    const want = this.waterFor(x, y, z);
    if (want === null) {
      if (isFlowing(id)) this.set(x, y, z, BLOCK.AIR.id);
      return;
    }
    if (want === id) return;
    if (id !== BLOCK.AIR.id && !isFlowing(id)) {
      const items = id === BLOCK.FIRE.id ? [] : getDrops(id, this.random);
      if (items.length) this.out.drops.push({ x, y, z, items });
    }
    if (this.set(x, y, z, want)) this.checkSupport(x, y, z);
  }

  burn() {
    for (const [k, fire] of [...this.fires]) {
      const [x, y, z] = fire.pos;
      if (!this.isLoaded(x, z)) continue;
      if (this.get(x, y, z) !== BLOCK.FIRE.id) { this.fires.delete(k); continue; }
      const around = NEIGHBOURS.map(([dx, dy, dz]) => [x + dx, y + dy, z + dz]);
      const flammable = around.filter(([a, b, c]) => def(this.get(a, b, c))?.flammable);
      for (const [a, b, c] of around) if (this.get(a, b, c) === BLOCK.TNT.id) this.ignite(a, b, c);
      fire.age += FIRE_TICK;
      // Water and rain put it out; so does having nothing to burn or stand on.
      const out = around.some(([a, b, c]) => isWater(this.get(a, b, c))) || fire.age > fire.life
        || (this.raining && this.openSky(x, y, z))
        || (!flammable.length && !isSolid(this.get(x, y - 1, z)));
      if (out) {
        if (this.set(x, y, z, BLOCK.AIR.id)) this.checkSupport(x, y, z);
      } else if (flammable.length && this.fires.size < FIRE_MAX && this.random() < 0.22) {
        const [a, b, c] = flammable[Math.floor(this.random() * flammable.length)];
        const old = this.get(a, b, c);
        if (this.set(a, b, c, BLOCK.FIRE.id)) this.afterChange(a, b, c, old);
      }
    }
  }

  // Is there a log within reach, going through leaves?
  leafHasLog(x, y, z) {
    const seen = new Set([key(x, y, z)]);
    let frontier = [[x, y, z]];
    for (let step = 0; step < LEAF_REACH && frontier.length; step++) {
      const next = [];
      for (const [px, py, pz] of frontier) {
        for (const [dx, dy, dz] of NEIGHBOURS) {
          const a = px + dx, b = py + dy, c = pz + dz;
          const id = this.get(a, b, c);
          if (id === BLOCK.WOOD.id) return true;
          if (id !== BLOCK.LEAVES.id || seen.has(key(a, b, c))) continue;
          seen.add(key(a, b, c));
          next.push([a, b, c]);
        }
      }
      frontier = next;
    }
    return false;
  }

  decay(x, y, z) {
    if (this.get(x, y, z) !== BLOCK.LEAVES.id || this.leafHasLog(x, y, z)) return;
    if (!this.set(x, y, z, BLOCK.AIR.id)) return;
    const items = [];
    if (this.random() < 0.05) items.push({ id: BLOCK.SAPLING.id, count: 1 });
    if (this.random() < 0.03) items.push({ id: BLOCK.APPLE.id, count: 1 });
    if (items.length) this.out.drops.push({ x, y, z, items });
    this.checkSupport(x, y, z);
  }

  spreadGrass(x, y, z) {
    const id = this.get(x, y, z);
    const above = this.get(x, y + 1, z);
    const covered = isWater(above) || (isSturdy(above) && !def(above).transparent);
    if (id === BLOCK.GRASS.id) {
      if (covered) this.set(x, y, z, BLOCK.DIRT.id);
      return;
    }
    if (id !== BLOCK.DIRT.id || covered) return;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (this.get(x + dx, y + dy, z + dz) === BLOCK.GRASS.id) { this.set(x, y, z, BLOCK.GRASS.id); return; }
        }
      }
    }
  }

  // Tilled ground with no crop and no water nearby turns back into dirt.
  dryOut(x, y, z) {
    if (this.get(x, y, z) !== BLOCK.FARMLAND.id) return;
    if (def(this.get(x, y + 1, z))?.crop || this.nearWater(x, y, z)) this.schedule('dry', x, y, z, 60);
    else this.set(x, y, z, BLOCK.DIRT.id);
  }

  // A sapling becomes a tree when there is room for one.
  growTree(x, y, z) {
    if (!def(this.get(x, y, z))?.sapling) return false;
    const height = 4 + Math.floor(this.random() * 2);
    for (let dy = 1; dy <= height + 1; dy++) {
      const id = this.get(x, y + dy, z);
      if (id !== BLOCK.AIR.id && id !== BLOCK.LEAVES.id) return false;
    }
    for (let dy = 0; dy < height; dy++) if (!this.set(x, y + dy, z, BLOCK.WOOD.id)) return false;
    for (let dy = height - 2; dy <= height + 1; dy++) {
      const r = dy < height ? 2 : 1;
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.abs(dx) === r && Math.abs(dz) === r) continue;
          if (this.get(x + dx, y + dy, z + dz) === BLOCK.AIR.id) this.set(x + dx, y + dy, z + dz, BLOCK.LEAVES.id);
        }
      }
    }
    return true;
  }

  nearWater(x, y, z) {
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        if (isWater(this.get(x + dx, y, z + dz))) return true;
      }
    }
    return false;
  }

  explode(cx, cy, cz) {
    this.out.explosions.push([cx, cy, cz]);
    const underWater = NEIGHBOURS.some(([dx, dy, dz]) => isWater(this.get(cx + dx, cy + dy, cz + dz)));
    this.set(cx, cy, cz, BLOCK.AIR.id);
    if (underWater) { // the water takes the whole blast
      this.afterChange(cx, cy, cz, BLOCK.TNT_PRIMED.id);
      return;
    }
    const broken = [[cx, cy, cz, BLOCK.TNT_PRIMED.id]];
    const r = TNT_RADIUS;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          if (dx * dx + dy * dy + dz * dz > r * r + 1) continue;
          const x = cx + dx, y = cy + dy, z = cz + dz;
          const id = this.get(x, y, z);
          if (id === BLOCK.AIR.id || isWater(id) || id === BLOCK.BEDROCK.id || id === BLOCK.TNT_PRIMED.id) continue;
          if (id === BLOCK.TNT.id) {
            this.ignite(x, y, z, 0.3 + this.random() * 0.5); // chain reaction
            continue;
          }
          if (this.set(x, y, z, BLOCK.AIR.id)) broken.push([x, y, z, id]);
        }
      }
    }
    for (const [x, y, z, id] of broken) this.afterChange(x, y, z, id);
  }
}
