// Making things the way it is done outside the game: raw material is processed
// one step at a time by machines, and machines need power from a generator.
// Pure rules with no browser code: sim.js runs them (in solo and on the server),
// and the client uses the same data to explain what a machine is waiting for.
import { BLOCK, CROP_BASE, getBlock, getDrops, isWater, isFlowing, canonicalId } from './blocks.js';
import { FUEL_VALUES } from './recipes.js';

export const CONTAINER_SLOTS = 27;
export const POWER = { crank: 1, wheel: 3, engine: 8 }; // machines each can run
export const CRANK_SECONDS = 10;
const ENGINE_SECONDS_PER_FUEL = 2; // times the furnace burn value: coal = 16 s
const CABLE_MAX = 512;
const DRILL_SECONDS = 2;
const HARVEST_SECONDS = 1;
const SPRAY_SECONDS = 1;
const HARVEST_RADIUS = 3;
const SPRAY_RADIUS = 4;
const FAN_RADIUS = 3;

const B = BLOCK;
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

// "COPPER_POWDER*2 COAL" -> [{ id, n }]
function parts(text) {
  return text.split(' ').map((word) => {
    const [name, n] = word.split('*');
    if (!B[name]) throw new Error(`industry: unknown item ${name}`);
    return { id: B[name].id, n: Number(n || 1) };
  });
}
const r = (out, needs, time = 3) => ({ out: parts(out), in: parts(needs), time });

export const MACHINES = {
  crusher: { name: 'Crusher', recipes: [
    r('GRAVEL', 'COBBLE'),
    r('IRON_POWDER*2', 'IRON'),
    r('COPPER_POWDER*2', 'COPPER_ORE'),
    r('LIME_POWDER*2', 'LIMESTONE'),
    r('WOOD_PULP*2', 'WOOD'),
    r('FLOUR', 'WHEAT', 2),
  ] },
  blast: { name: 'Blast Furnace', heat: true, recipes: [ // burns its own coal
    r('COKE', 'COAL*2', 4),
    r('PIG_IRON*2', 'IRON_POWDER*2 COKE LIME_POWDER', 5),
    r('STEEL_INGOT*2', 'PIG_IRON*2 COAL', 5),
    r('COPPER_INGOT', 'COPPER_POWDER*2 COAL', 4),
    r('IRON_INGOT', 'IRON COAL', 4),
    r('GOLD_INGOT', 'GOLD COAL', 4),
    r('CEMENT*2', 'LIME_POWDER CLAY COAL', 4),
    r('SILICON', 'SAND*2 COAL*2', 5),
    r('MAGNET', 'IRON_POWDER CLAY COAL', 4),
    r('GLASS', 'SAND COAL', 3),
    r('BRICK', 'CLAY COAL', 3),
  ] },
  press: { name: 'Press', recipes: [
    r('STEEL_SHEET*2', 'STEEL_INGOT'),
    r('COPPER_SHEET*2', 'COPPER_INGOT'),
    r('PAPER*2', 'WOOD_PULP*2'),
    r('WHEEL', 'RUBBER*2 STEEL_ROD'), // a tyre pressed onto a hub
  ] },
  drawer: { name: 'Wire Drawer', recipes: [
    r('COPPER_WIRE*4', 'COPPER_INGOT'),
    r('STEEL_ROD*4', 'STEEL_INGOT'),
    r('GOLD_WIRE*4', 'GOLD_INGOT'),
  ] },
  cutter: { name: 'Cutter', recipes: [
    r('PLANKS*6', 'WOOD', 2), // a sawmill wastes less than splitting by hand
    r('LAMINATION*4', 'STEEL_SHEET'),
    r('WAFER*4', 'SILICON'),
    r('LENS', 'GLASS', 4),
  ] },
  mixer: { name: 'Mixer', recipes: [
    r('DOUGH*2 BUCKET', 'FLOUR*2 WATER_BUCKET'),
    r('CONCRETE*4 BUCKET', 'CEMENT SAND GRAVEL WATER_BUCKET', 4),
    r('ROAD*4', 'GRAVEL*2 COAL'),
    r('RUBBER*2', 'WOOD COAL'),
    r('PLASTIC*2', 'COAL*2 LIME_POWDER'),
    r('MEDICINE', 'RED_FLOWER YELLOW_FLOWER PAPER'),
  ] },
  loom: { name: 'Loom', recipes: [
    r('THREAD*4', 'WOOL', 2),
    r('CLOTH', 'THREAD*4'),
  ] },
  assembler: { name: 'Assembler', recipes: [
    r('CABLE*4', 'COPPER_WIRE*4 RUBBER', 2),
    r('STATOR', 'LAMINATION*4 COPPER_WIRE*4'),
    r('ROTOR', 'STEEL_ROD LAMINATION*2 COPPER_WIRE*2'),
    r('MOTOR', 'STATOR ROTOR MAGNET*2 STEEL_SHEET*2', 6),
    r('CHIP', 'WAFER GOLD_WIRE PLASTIC', 5),
    r('BATTERY*2', 'COPPER_SHEET IRON_INGOT PLASTIC'),
    r('ELECTRIC_LAMP', 'GLASS COPPER_WIRE*2 STEEL_SHEET'),
    r('FAN', 'MOTOR STEEL_SHEET*3'),
    r('PUMP', 'MOTOR STEEL_SHEET*2 RUBBER'),
    r('DRILL', 'MOTOR STEEL_INGOT*3 DIAMOND', 5),
    r('HARVESTER', 'MOTOR STEEL_SHEET*2 STEEL_ROD*2 CHIP', 5),
    r('SPRINKLER', 'PUMP STEEL_ROD'),
    r('BICYCLE', 'STEEL_ROD*4 RUBBER*2 STEEL_SHEET', 5),
    r('SCOOTER', 'BICYCLE MOTOR BATTERY*2 PLASTIC*2', 6),
    r('CAMERA', 'LENS CHIP BATTERY PLASTIC*2 STEEL_SHEET', 5),
    r('TV', 'GLASS*2 CHIP PLASTIC*2 COPPER_WIRE*2', 5),
    r('PHONE', 'CHIP BATTERY GLASS PLASTIC COPPER_WIRE', 5),
    r('BOOK', 'PAPER*3 LEATHER', 2),
    r('ROTOR_BLADE', 'STEEL_SHEET*2 STEEL_ROD', 4),
  ] },
};
// The most particular recipe wins, so loading everything for a motor builds the
// rotor, then the stator, then the motor.
for (const m of Object.values(MACHINES)) {
  m.order = [...m.recipes].sort((a, b) => b.in.length - a.in.length || total(b) - total(a));
  m.uses = new Set(m.recipes.flatMap((x) => x.in.map((p) => p.id)));
}
function total(recipe) { return recipe.in.reduce((s, p) => s + p.n, 0); }

/** True when a change takes a container away (running and stopped are the same one). */
export function lostContainer(old, id) {
  return isContainer(old) && canonicalId(old) !== canonicalId(id);
}

/** Blocks that hold items: chests and anything that works on or collects them. */
export function isContainer(id) {
  const b = getBlock(id);
  if (!b) return false;
  return id === B.CHEST.id || id === B.DEPOT.id || !!b.cart || !!b.machine || b.generator?.type === 'engine'
    || b.device?.type === 'drill' || b.device?.type === 'harvester';
}

export function isIndustry(id) {
  const b = getBlock(id);
  return !!b && !!(b.machine || b.generator || b.device);
}

// ---- slots ------------------------------------------------------------------
const count = (slots, id) => slots.reduce((s, x) => s + (x && x.id === id ? x.count : 0), 0);

function take(slots, id, n) {
  for (let i = 0; i < slots.length && n > 0; i++) {
    if (slots[i]?.id !== id) continue;
    const used = Math.min(n, slots[i].count);
    n -= used;
    slots[i] = slots[i].count > used ? { id, count: slots[i].count - used } : null;
  }
}

/** Puts n of an item in, returning how many did not fit. */
function add(slots, id, n) {
  for (let i = 0; i < slots.length && n > 0; i++) {
    if (slots[i]?.id !== id || slots[i].count >= 64) continue;
    const put = Math.min(n, 64 - slots[i].count);
    slots[i] = { id, count: slots[i].count + put };
    n -= put;
  }
  for (let i = 0; i < slots.length && n > 0; i++) {
    if (slots[i]) continue;
    const put = Math.min(n, 64);
    slots[i] = { id, count: put };
    n -= put;
  }
  return n;
}

/** The recipe this machine would work on with what is in it, or null. */
export function findRecipe(type, slots) {
  const ready = MACHINES[type].order.filter((x) => x.in.every((p) => count(slots, p.id) >= p.n));
  // Make what is not there yet first: parts for one motor give one rotor and one
  // stator, not two rotors.
  return ready.find((x) => !x.out.some((p) => count(slots, p.id))) || ready[0] || null;
}

function fits(slots, recipe) {
  const copy = slots.slice();
  for (const p of recipe.in) take(copy, p.id, p.n);
  return recipe.out.every((p) => add(copy, p.id, p.n) === 0);
}

// ---- power ------------------------------------------------------------------
/** Generators and users joined to `start` directly or through power cable. */
export function network(get, start) {
  const seen = new Set([start.join(',')]);
  const queue = [start];
  const generators = [], users = [];
  while (queue.length && seen.size < CABLE_MAX) {
    const [x, y, z] = queue.shift();
    const self = getBlock(get(x, y, z));
    if (self?.generator) generators.push([x, y, z]);
    // Cables lie on the ground, so they also step up and down a block.
    const near = self?.cable
      ? [...SIDES, [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]]
      : SIDES;
    for (const [dx, dy, dz] of near) {
      const n = [x + dx, y + dy, z + dz];
      const k = n.join(',');
      if (seen.has(k)) continue;
      const b = getBlock(get(...n));
      if (!b) continue;
      const beside = Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1;
      if (b.cable || (beside && b.generator)) { seen.add(k); queue.push(n); }
      else if (beside && (b.device || (b.machine && !MACHINES[b.machine].heat))) { seen.add(k); users.push(n); }
    }
  }
  return { generators, users };
}

const flowingBeside = (get, x, y, z) => SIDES.some(([dx, dy, dz]) => isFlowing(get(x + dx, y + dy, z + dz)));
const waterBeside = (get, x, y, z) => SIDES.some(([dx, dy, dz]) => dy !== 1 && isWater(get(x + dx, y + dy, z + dz)));

// The block a drill would take next, going straight down.
function drillTarget(get, x, y, z) {
  for (let ty = y - 1; ty > 0; ty--) {
    const id = get(x, ty, z);
    if (id === B.AIR.id || isWater(id)) continue;
    if (id === B.BEDROCK.id || isContainer(id) || isIndustry(id)) return null;
    return [x, ty, z];
  }
  return null;
}

// ---- running ----------------------------------------------------------------
function wantsPower(sim, [x, y, z], b) {
  const get = (a, c, d) => sim.get(a, c, d);
  if (b.machine) {
    const slots = sim.getSlots(x, y, z);
    const recipe = findRecipe(b.machine, slots);
    return !!recipe && fits(slots, recipe);
  }
  switch (b.device.type) {
    case 'pump': return waterBeside(get, x, y, z) && (get(x, y + 1, z) === B.AIR.id || isWater(get(x, y + 1, z)));
    case 'sprinkler': return waterBeside(get, x, y, z);
    case 'drill': return !!drillTarget(get, x, y, z) && sim.getSlots(x, y, z).some((s) => !s);
    default: return true;
  }
}

/** Hands a product on: to a machine beside this one that uses it, else a chest. */
function send(sim, [x, y, z], type, slots, id, n) {
  if (!(type && MACHINES[type].uses.has(id))) {
    const beside = SIDES.map(([dx, dy, dz]) => [x + dx, y + dy, z + dz]);
    const next = beside.find((p) => MACHINES[getBlock(sim.get(...p))?.machine]?.uses.has(id))
      || beside.find((p) => sim.get(...p) === B.CHEST.id);
    if (next) {
      const other = sim.getSlots(...next);
      const left = add(other, id, n);
      if (left < n) sim.setSlots(...next, other);
      n = left;
    }
  }
  return n > 0 ? add(slots, id, n) : 0;
}

function runMachine(sim, k, pos, b, dt) {
  const slots = sim.getSlots(...pos);
  const recipe = findRecipe(b.machine, slots);
  if (!recipe || !fits(slots, recipe)) { sim.progress.delete(k); return; }
  let p = sim.progress.get(k);
  if (!p || p.recipe !== recipe) p = { recipe, done: 0 };
  p.done += dt;
  if (p.done < recipe.time - 1e-6) { sim.progress.set(k, p); return; }
  sim.progress.delete(k);
  for (const part of recipe.in) take(slots, part.id, part.n);
  for (const part of recipe.out) send(sim, pos, b.machine, slots, part.id, part.n);
  sim.setSlots(...pos, slots);
}

// True once every `seconds` while a device keeps running.
function every(sim, k, seconds, dt) {
  const t = (sim.progress.get(k)?.done || 0) + dt;
  const due = t >= seconds - 1e-6;
  sim.progress.set(k, { done: due ? 0 : t });
  return due;
}

function around(radius, up, fn) {
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= up; dy++) fn(dx, dy, dz);
    }
  }
}

function runDevice(sim, k, pos, b, dt) {
  const [x, y, z] = pos;
  const type = b.device.type;
  if (type === 'pump') {
    if (sim.get(x, y + 1, z) === B.AIR.id) sim.set(x, y + 1, z, B.WATER.id);
  } else if (type === 'fan') {
    around(FAN_RADIUS, 1, (dx, dy, dz) => { if (sim.get(x + dx, y + dy, z + dz) === B.FIRE.id) sim.set(x + dx, y + dy, z + dz, B.AIR.id); });
  } else if (type === 'drill') {
    if (!every(sim, k, DRILL_SECONDS, dt)) return;
    const target = drillTarget((a, c, d) => sim.get(a, c, d), x, y, z);
    if (!target) return;
    const slots = sim.getSlots(x, y, z);
    for (const d of getDrops(sim.get(...target), sim.random)) send(sim, pos, null, slots, d.id, d.count);
    sim.setSlots(x, y, z, slots);
    sim.set(...target, B.AIR.id);
  } else if (type === 'harvester') {
    if (!every(sim, k, HARVEST_SECONDS, dt)) return;
    let found = null;
    around(HARVEST_RADIUS, 1, (dx, dy, dz) => {
      const crop = !found && getBlock(sim.get(x + dx, y + dy, z + dz))?.crop;
      if (crop && crop.stage === 3) found = [x + dx, y + dy, z + dz, crop.kind];
    });
    if (!found) return;
    const [cx, cy, cz, kind] = found;
    const drops = getDrops(sim.get(cx, cy, cz), sim.random);
    // One seed (or carrot) goes straight back into the ground.
    const seed = kind === 'carrot' ? B.CARROT.id : B.WHEAT_SEEDS.id;
    const slots = sim.getSlots(x, y, z);
    for (const d of drops) send(sim, pos, null, slots, d.id, d.id === seed ? d.count - 1 : d.count);
    sim.setSlots(x, y, z, slots);
    sim.set(cx, cy, cz, CROP_BASE[kind]);
  } else if (type === 'sprinkler') {
    if (!every(sim, k, SPRAY_SECONDS, dt)) return;
    around(SPRAY_RADIUS, 1, (dx, dy, dz) => {
      const p = [x + dx, y + dy, z + dz];
      const id = sim.get(...p);
      if (id === B.FIRE.id) sim.set(...p, B.AIR.id);
      else if (id === B.FARMLAND.id) sim.jobs.delete(`dry:${p[0]},${p[1]},${p[2]}`);
      else {
        const crop = getBlock(id)?.crop;
        if (crop && crop.stage < 3 && sim.random() < 0.08) sim.set(...p, id + 1);
      }
    });
  }
}

// Does this generator have something to give right now? Engines burn fuel.
function engineReady(sim, k, pos, dt) {
  let left = sim.fuel.get(k) || 0;
  if (left <= 0) {
    const slots = sim.getSlots(...pos);
    const stack = slots.find((s) => s && FUEL_VALUES[s.id]);
    if (!stack) return false;
    left = FUEL_VALUES[stack.id] * ENGINE_SECONDS_PER_FUEL;
    take(slots, stack.id, 1);
    sim.setSlots(...pos, slots);
  }
  sim.fuel.set(k, left - dt);
  return true;
}

const running = (sim, pos, on) => {
  const b = getBlock(sim.get(...pos));
  const spec = b.generator || b.device;
  if (spec && spec.on !== on) sim.set(...pos, spec.base + (on ? 1 : 0));
};

export function stepIndustry(sim, dt) {
  if (!sim.industry.size) return;
  const get = (x, y, z) => sim.get(x, y, z);
  const nodes = [];
  for (const [k, pos] of sim.industry) {
    if (!sim.isLoaded(pos[0], pos[2])) continue;
    if (!isIndustry(get(...pos))) { sim.industry.delete(k); continue; }
    nodes.push([k, pos]);
  }

  // Share each network's power among the users that have work to do.
  const powered = new Set();
  const counted = new Set();
  for (const [k, pos] of nodes) {
    if (!getBlock(get(...pos)).generator || counted.has(k)) continue;
    const { generators, users } = network(get, pos);
    for (const g of generators) counted.add(g.join(','));
    const wanting = users
      .filter((u) => !powered.has(u.join(',')) && wantsPower(sim, u, getBlock(get(...u))))
      .map((u) => u.join(',')).sort();
    let supply = 0;
    const engines = [];
    for (const g of generators) {
      const type = getBlock(get(...g)).generator;
      if (type.type === 'crank' && type.on) supply += POWER.crank;
      else if (type.type === 'wheel') {
        const turning = flowingBeside(get, ...g);
        running(sim, g, turning);
        if (turning) supply += POWER.wheel;
      } else if (type.type === 'engine') engines.push(g);
    }
    // Engines only burn when the free power is not enough.
    for (const g of engines) {
      const burn = wanting.length > supply && engineReady(sim, g.join(','), g, dt);
      running(sim, g, burn);
      if (burn) supply += POWER.engine;
    }
    for (const u of wanting.slice(0, supply)) powered.add(u);
  }

  for (const [k, pos] of nodes) {
    const b = getBlock(get(...pos));
    if (b.device) {
      const on = powered.has(k);
      if (b.device.on && !on) switchedOff(sim, pos, b);
      running(sim, pos, on);
      if (on) runDevice(sim, k, pos, getBlock(get(...pos)), dt);
    } else if (b.machine && (MACHINES[b.machine].heat || powered.has(k))) {
      runMachine(sim, k, pos, b, dt);
    }
  }
}

/** A device stopped or was broken: a pump's water goes with it. */
export function switchedOff(sim, [x, y, z], b) {
  if (b.device?.type === 'pump' && sim.get(x, y + 1, z) === B.WATER.id) sim.set(x, y + 1, z, B.AIR.id);
}

// ---- explaining ---------------------------------------------------------------
const label = (p) => `${p.n > 1 ? `${p.n} ` : ''}${getBlock(p.id).name}`;
export const recipeText = (x) => `${x.out.map(label).join(' + ')}  ←  ${x.in.map(label).join(' + ')}`;

/** Plain sentences about a container: is it powered, what is it doing. */
export function describe(get, x, y, z, slots) {
  const b = getBlock(get(x, y, z));
  if (!b) return [];
  const powered = () => SIDES.some(([dx, dy, dz]) => {
    const n = [x + dx, y + dy, z + dz];
    const s = getBlock(get(...n));
    if (s?.generator) return s.generator.on;
    return !!s?.cable && network(get, n).generators.some((g) => getBlock(get(...g)).generator.on);
  });
  if (b.generator?.type === 'engine') return ['Put coal or wood in. It burns only while a machine needs power.'];
  if (b.device?.type === 'drill') return ['Digs straight down while powered and keeps what it digs.'];
  if (b.device?.type === 'harvester') return ['Harvests ripe crops nearby while powered and replants them.'];
  if (!b.machine) return [];
  const machine = MACHINES[b.machine];
  const recipe = findRecipe(b.machine, slots);
  const lines = [];
  if (!recipe) lines.push('Waiting for material.');
  else if (!fits(slots, recipe)) lines.push('Full: take something out.');
  else if (!machine.heat && !powered()) lines.push(`Needs power to make ${label(recipe.out[0])}: put a generator or a power cable beside it.`);
  else lines.push(`Making ${label(recipe.out[0])}…`);
  lines.push(...machine.recipes.map(recipeText));
  return lines;
}
