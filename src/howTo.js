// "How do I make it?": the whole way from raw material to the thing, with the
// amounts. Pure logic over the same recipes the game uses.
import { BLOCK as B } from './blocks.js';
import { RECIPES, SMELT_RECIPES, ingredientsOf, gridSizeFor } from './recipes.js';
import { MACHINES } from './industry.js';

// What the world itself gives, and where to look.
const RAW = new Map([
  ['WOOD', 'chop a tree'], ['SAND', 'dig at a beach or desert'], ['GRAVEL', 'dig underground'],
  ['COBBLE', 'mine stone'], ['COAL', 'mine underground'], ['IRON', 'mine with a stone pickaxe'],
  ['GOLD', 'mine deep with an iron pickaxe'], ['DIAMOND', 'mine very deep with an iron pickaxe'],
  ['WIRE', 'mine signal ore with an iron pickaxe'], ['COPPER_ORE', 'mine with a stone pickaxe'],
  ['LIMESTONE', 'mine underground'], ['CLAY', 'dig near water'], ['WOOL', 'from sheep'], ['LEATHER', 'from cows'],
  ['WHEAT', 'grow it on farmland'], ['WHEAT_SEEDS', 'cut tall grass'], ['CARROT', 'grow it on farmland'],
  ['RED_FLOWER', 'pick it'], ['YELLOW_FLOWER', 'pick it'], ['CACTUS', 'from the desert'], ['LEAVES', 'from trees'],
  ['DIRT', 'dig'], ['APPLE', 'from leaves'], ['RAW_MEAT', 'from animals'], ['SNOW', 'from cold places'],
  ['ICE', 'from cold places'], ['SAPLING', 'from leaves'], ['RAW_FISH', 'fish in water with a rod'],
].map(([name, hint]) => [B[name].id, hint]));

const machineBlock = (type) => Object.values(B).find((b) => b.machine === type);

// Every way of getting each item, the simplest kind first.
const ways = new Map();
function add(id, way) {
  if (!ways.has(id)) ways.set(id, []);
  ways.get(id).push(way);
}
for (const r of RECIPES) {
  add(r.out, {
    where: gridSizeFor(r) === 3 ? 'Crafting Table' : 'Crafting',
    station: gridSizeFor(r) === 3 ? B.CRAFTING_TABLE.id : null,
    makes: r.count,
    inputs: [...ingredientsOf(r)].map(([id, n]) => ({ id, n })),
  });
}
for (const r of SMELT_RECIPES) add(r.output, { where: 'Furnace', station: B.FURNACE.id, makes: 1, inputs: [{ id: r.input, n: 1 }] });
for (const [type, machine] of Object.entries(MACHINES)) {
  for (const r of machine.recipes) add(r.out[0].id, { where: machine.name, station: machineBlock(type).id, makes: r.out[0].n, inputs: r.in });
}
add(B.WATER_BUCKET.id, { where: 'Scoop water', station: null, makes: 1, inputs: [{ id: B.BUCKET.id, n: 1 }] });

/** { raw: [{id, n, hint}], steps: [{id, n, where, inputs}], stations: [ids] }, or null. */
export function howToMake(target) {
  const chosen = new Map(); // id -> the way used
  const order = [];         // inputs before what is made from them
  const open = new Set();
  const solve = (id) => {
    if (RAW.has(id) || chosen.has(id)) return true;
    if (open.has(id)) return false; // goes in a circle
    open.add(id);
    const way = (ways.get(id) || []).find((w) => w.inputs.every((p) => solve(p.id)));
    open.delete(id);
    if (!way) return false;
    chosen.set(id, way);
    order.push(id);
    return true;
  };
  if (RAW.has(target)) return { raw: [{ id: target, n: 1, hint: RAW.get(target) }], steps: [], stations: [] };
  if (!solve(target)) return null;

  const need = new Map([[target, 1]]);
  const steps = [];
  const stations = new Set();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const way = chosen.get(id);
    const runs = Math.ceil((need.get(id) || 0) / way.makes);
    if (!runs) continue; // only a way that was tried and dropped wanted it
    const inputs = way.inputs.map((p) => ({ id: p.id, n: p.n * runs }));
    for (const p of inputs) need.set(p.id, (need.get(p.id) || 0) + p.n);
    if (way.station) stations.add(way.station);
    steps.unshift({ id, n: runs * way.makes, where: way.where, inputs });
  }
  const raw = [...need].filter(([id]) => RAW.has(id)).map(([id, n]) => ({ id, n, hint: RAW.get(id) }));
  return { raw, steps, stations: [...stations] };
}
