// Crafting, smelting and fuel data. One list drives both the crafting grid and
// the recipe book, so a recipe can never be in one and missing from the other.
import { BLOCK } from './blocks.js';

const B = BLOCK;

// Shaped: rows of letters, space = empty. A mirrored pattern also matches.
function shaped(out, count, rows, key) {
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  const cells = rows.map((r) => Array.from({ length: width }, (_, c) => {
    const ch = r[c] || ' ';
    return ch === ' ' ? null : key[ch].id;
  }));
  return { out: out.id, count, width, height, cells };
}

// Shapeless: the same ingredients anywhere in the grid.
function shapeless(out, count, ...ingredients) {
  return { out: out.id, count, shapeless: ingredients.map((b) => b.id) };
}

function tools(material, pickaxe, sword) {
  return [
    shaped(pickaxe, 1, ['MMM', ' S ', ' S '], { M: material, S: B.STICK }),
    shaped(sword, 1, ['M', 'M', 'S'], { M: material, S: B.STICK }),
  ];
}

const armor = (material, out) => shaped(out, 1, ['M M', 'MMM'], { M: material });
const slab = (material, out) => shaped(out, 6, ['MMM'], { M: material });
const stairs = (material, out) => shaped(out, 4, ['M  ', 'MM ', 'MMM'], { M: material });
const square = (material, out, count) => shaped(out, count, ['MM', 'MM'], { M: material });

export const RECIPES = [
  // basics
  shapeless(B.PLANKS, 4, B.WOOD),
  shaped(B.STICK, 4, ['P', 'P'], { P: B.PLANKS }),
  square(B.PLANKS, B.CRAFTING_TABLE, 1),
  shaped(B.TORCH, 4, ['C', 'S'], { C: B.COAL, S: B.STICK }),
  shaped(B.FURNACE, 1, ['CCC', 'C C', 'CCC'], { C: B.COBBLE }),
  shaped(B.CHEST, 1, ['PPP', 'P P', 'PPP'], { P: B.PLANKS }),
  shaped(B.DEPOT, 1, ['PPP', 'PIP', 'PPP'], { P: B.PLANKS, I: B.IRON_INGOT }),
  shaped(B.DOOR, 2, ['PP', 'PP', 'PP'], { P: B.PLANKS }),
  // building
  square(B.STONE, B.STONE_BRICKS, 4),
  square(B.SAND, B.SANDSTONE, 1),
  shaped(B.BOOKSHELF, 1, ['PPP', 'LLL', 'PPP'], { P: B.PLANKS, L: B.LEATHER }),
  shaped(B.GLOW_CRYSTAL, 2, ['GL', 'LG'], { G: B.GOLD_INGOT, L: B.GLASS }),
  slab(B.PLANKS, B.PLANK_SLAB),
  slab(B.COBBLE, B.COBBLE_SLAB),
  slab(B.STONE_BRICKS, B.STONE_BRICK_SLAB),
  slab(B.SANDSTONE, B.SANDSTONE_SLAB),
  stairs(B.PLANKS, B.PLANK_STAIRS),
  stairs(B.COBBLE, B.COBBLE_STAIRS),
  stairs(B.STONE_BRICKS, B.STONE_BRICK_STAIRS),
  stairs(B.SANDSTONE, B.SANDSTONE_STAIRS),
  shapeless(B.RED_WOOL, 1, B.WOOL, B.RED_FLOWER),
  shapeless(B.YELLOW_WOOL, 1, B.WOOL, B.YELLOW_FLOWER),
  shapeless(B.GREEN_WOOL, 1, B.WOOL, B.CACTUS),
  shapeless(B.BLUE_WOOL, 1, B.WOOL, B.CLAY),
  shapeless(B.BLACK_WOOL, 1, B.WOOL, B.COAL),
  // tools, weapons, armor
  ...tools(B.PLANKS, B.WOODEN_PICKAXE, B.WOODEN_SWORD),
  ...tools(B.COBBLE, B.STONE_PICKAXE, B.STONE_SWORD),
  ...tools(B.IRON_INGOT, B.IRON_PICKAXE, B.IRON_SWORD),
  ...tools(B.DIAMOND, B.DIAMOND_PICKAXE, B.DIAMOND_SWORD),
  shaped(B.LADDER, 3, ['S S', 'SSS', 'S S'], { S: B.STICK }),
  shaped(B.FENCE, 3, ['PSP', 'PSP'], { P: B.PLANKS, S: B.STICK }),
  shaped(B.FENCE_GATE, 1, ['SPS', 'SPS'], { P: B.PLANKS, S: B.STICK }),
  shaped(B.GLASS_PANE, 16, ['GGG', 'GGG'], { G: B.GLASS }),
  shaped(B.TRAPDOOR, 2, ['PPP', 'PPP'], { P: B.PLANKS }),
  shaped(B.BED, 1, ['WWW', 'PPP'], { W: B.WOOL, P: B.PLANKS }),
  shaped(B.SIGN, 3, ['PPP', 'PPP', ' S '], { P: B.PLANKS, S: B.STICK }),
  shaped(B.BUCKET, 1, ['I I', ' I '], { I: B.IRON_INGOT }),
  ...[[B.PLANKS, B.WOODEN_AXE, B.WOODEN_SHOVEL], [B.COBBLE, B.STONE_AXE, B.STONE_SHOVEL],
    [B.IRON_INGOT, B.IRON_AXE, B.IRON_SHOVEL], [B.DIAMOND, B.DIAMOND_AXE, B.DIAMOND_SHOVEL]].flatMap(([m, axe, shovel]) => [
    shaped(axe, 1, ['MM', 'MS', ' S'], { M: m, S: B.STICK }),
    shaped(shovel, 1, ['M', 'S', 'S'], { M: m, S: B.STICK }),
  ]),
  shaped(B.WOODEN_HOE, 1, ['MM', ' S', ' S'], { M: B.PLANKS, S: B.STICK }),
  shaped(B.STONE_HOE, 1, ['MM', ' S', ' S'], { M: B.COBBLE, S: B.STICK }),
  armor(B.LEATHER, B.LEATHER_ARMOR),
  armor(B.IRON_INGOT, B.IRON_ARMOR),
  armor(B.DIAMOND, B.DIAMOND_ARMOR),
  shaped(B.FLINT_AND_STEEL, 1, ['I ', ' C'], { I: B.IRON_INGOT, C: B.COAL }),
  shaped(B.FLINT_AND_STEEL, 1, ['C ', ' I'], { I: B.IRON_INGOT, C: B.COAL }),
  // farming
  shaped(B.BREAD, 1, ['WWW'], { W: B.WHEAT }),
  square(B.LEAVES, B.BONE_MEAL, 1),
  // circuit
  shaped(B.LEVER, 1, ['S', 'C'], { S: B.STICK, C: B.COBBLE }),
  shapeless(B.BUTTON, 1, B.STONE),
  shaped(B.PLATE, 1, ['TT'], { T: B.STONE }),
  shaped(B.SIGNAL_TORCH, 1, ['R', 'S'], { R: B.WIRE, S: B.STICK }),
  shaped(B.LAMP, 1, [' R ', 'RGR', ' R '], { R: B.WIRE, G: B.GLOW_CRYSTAL }),
  shaped(B.TNT, 1, ['CSC', 'SCS', 'CSC'], { C: B.COAL, S: B.SAND }),
  shaped(B.REPEATER, 1, ['TRT', 'SSS'], { T: B.SIGNAL_TORCH, R: B.WIRE, S: B.STONE }),
  shaped(B.PISTON, 1, ['PPP', 'CIC', 'CRC'], { P: B.PLANKS, C: B.COBBLE, I: B.IRON_INGOT, R: B.WIRE }),
  shapeless(B.STICKY_PISTON, 1, B.PISTON, B.WHEAT), // no slime here: wheat makes the glue
  shaped(B.SIGNAL_BLOCK, 1, ['RRR', 'RRR', 'RRR'], { R: B.WIRE }),
  shapeless(B.WIRE, 9, B.SIGNAL_BLOCK),
  // fishing, paint and the railway
  shaped(B.FISHING_ROD, 1, ['  S', ' SW', 'S W'], { S: B.STICK, W: B.WOOL }),
  shapeless(B.RED_PAINT, 4, B.RED_FLOWER),
  shapeless(B.YELLOW_PAINT, 4, B.YELLOW_FLOWER),
  shapeless(B.GREEN_PAINT, 4, B.CACTUS),
  shapeless(B.BLUE_PAINT, 4, B.CLAY),
  shapeless(B.BLACK_PAINT, 4, B.COAL),
  shapeless(B.WHITE_PAINT, 4, B.BONE_MEAL),
  shaped(B.RAIL, 16, ['I I', 'ISI', 'I I'], { I: B.IRON_INGOT, S: B.STICK }),
  shaped(B.TRAIN, 1, ['  I', 'IFI', 'III'], { I: B.IRON_INGOT, F: B.FURNACE }),
  shaped(B.CARGO_WAGON, 1, ['ICI', 'III'], { I: B.IRON_INGOT, C: B.CHEST }),
  // workshop: the first machines are built by hand, everything else by them
  shaped(B.CRUSHER, 1, ['CIC', 'CIC', 'CCC'], { C: B.COBBLE, I: B.IRON_INGOT }),
  shaped(B.BLAST_FURNACE, 1, ['BBB', 'BFB', 'BBB'], { B: B.BRICK, F: B.FURNACE }),
  shaped(B.PRESS, 1, ['III', ' I ', 'CCC'], { I: B.IRON_INGOT, C: B.COBBLE }),
  shaped(B.WIRE_DRAWER, 1, ['PPP', 'ICI', 'PPP'], { P: B.PLANKS, I: B.IRON_INGOT, C: B.COBBLE }),
  shaped(B.CUTTER, 1, ['III', 'PIP', 'PPP'], { I: B.IRON_INGOT, P: B.PLANKS }),
  shaped(B.MIXER, 1, ['I I', 'IPI', 'III'], { I: B.IRON_INGOT, P: B.PLANKS }),
  shaped(B.LOOM, 1, ['SSS', 'S S', 'PPP'], { S: B.STICK, P: B.PLANKS }),
  shaped(B.ASSEMBLER, 1, ['III', 'PTP', 'PPP'], { I: B.IRON_INGOT, P: B.PLANKS, T: B.CRAFTING_TABLE }),
  shaped(B.HAND_CRANK, 1, ['SS', ' S', ' I'], { S: B.STICK, I: B.IRON_INGOT }),
  shaped(B.WATER_WHEEL, 1, ['PSP', 'SIS', 'PSP'], { P: B.PLANKS, S: B.STICK, I: B.IRON_INGOT }),
  shaped(B.COAL_ENGINE, 1, ['III', 'IFI', 'CCC'], { I: B.IRON_INGOT, F: B.FURNACE, C: B.COBBLE }),
  shaped(B.BOAT, 1, ['P P', 'PPP'], { P: B.PLANKS }),
  shapeless(B.BANDAGE, 2, B.CLOTH),
  shaped(B.CAR, 1, ['WGW', 'MCB', 'WSW'], { W: B.WHEEL, G: B.GLASS, M: B.MOTOR, C: B.CHIP, B: B.BATTERY, S: B.STEEL_SHEET }),
  shaped(B.PLANE, 1, [' R ', 'SMS', 'WBW'], { R: B.ROTOR_BLADE, S: B.STEEL_SHEET, M: B.MOTOR, W: B.WHEEL, B: B.BATTERY }),
  shaped(B.HELICOPTER, 1, ['RRR', 'GCG', 'MBM'], { R: B.ROTOR_BLADE, G: B.GLASS, C: B.CHIP, M: B.MOTOR, B: B.BATTERY }),
];

function trim(grid, size) {
  let minR = size, minC = size, maxR = -1, maxC = -1;
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i]) continue;
    const r = Math.floor(i / size), c = i % size;
    minR = Math.min(minR, r); maxR = Math.max(maxR, r);
    minC = Math.min(minC, c); maxC = Math.max(maxC, c);
  }
  if (maxR < 0) return null;
  const cells = [];
  for (let r = minR; r <= maxR; r++) {
    const row = [];
    for (let c = minC; c <= maxC; c++) row.push(grid[r * size + c] ? grid[r * size + c].id : null);
    cells.push(row);
  }
  return cells;
}

/** The recipe the grid (size 2 or 3) currently spells out, or null. */
export function matchRecipe(grid, size) {
  const cells = trim(grid, size);
  if (!cells) return null;
  const items = grid.filter(Boolean).map((i) => i.id).sort((a, b) => a - b).join(',');
  for (const r of RECIPES) {
    if (r.shapeless) {
      if ([...r.shapeless].sort((a, b) => a - b).join(',') === items) return r;
      continue;
    }
    if (r.height !== cells.length || r.width !== cells[0].length) continue;
    const same = (mirror) => r.cells.every((row, y) => row.every((id, x) => cells[y][mirror ? r.width - 1 - x : x] === id));
    if (same(false) || same(true)) return r;
  }
  return null;
}

/** Smallest grid the recipe fits in: 2 (the inventory) or 3 (a crafting table). */
export function gridSizeFor(recipe) {
  if (recipe.shapeless) return recipe.shapeless.length <= 4 ? 2 : 3;
  return recipe.width <= 2 && recipe.height <= 2 ? 2 : 3;
}

/** Where each ingredient goes in a grid of `size`: [{ index, id }]. */
export function layout(recipe, size) {
  if (recipe.shapeless) return recipe.shapeless.map((id, index) => ({ index, id }));
  const out = [];
  recipe.cells.forEach((row, r) => row.forEach((id, c) => {
    if (id !== null) out.push({ index: r * size + c, id });
  }));
  return out;
}

/** Map of ingredient id -> how many one craft needs. */
export function ingredientsOf(recipe) {
  const need = new Map();
  for (const { id } of layout(recipe, 3)) need.set(id, (need.get(id) || 0) + 1);
  return need;
}

export const SMELT_RECIPES = [
  { input: B.IRON.id, output: B.IRON_INGOT.id, time: 4 },
  { input: B.GOLD.id, output: B.GOLD_INGOT.id, time: 4 },
  { input: B.SAND.id, output: B.GLASS.id, time: 3 },
  { input: B.COBBLE.id, output: B.STONE.id, time: 3 },
  { input: B.STONE.id, output: B.SMOOTH_STONE.id, time: 3 },
  { input: B.CLAY.id, output: B.BRICK.id, time: 3 },
  { input: B.RAW_MEAT.id, output: B.COOKED_MEAT.id, time: 3 },
  { input: B.RAW_FISH.id, output: B.COOKED_FISH.id, time: 3 },
  { input: B.DOUGH.id, output: B.BREAD.id, time: 3 },
];

// Seconds of burn time per single unit of fuel.
export const FUEL_VALUES = {
  [B.COAL.id]: 8,
  [B.WOOD.id]: 4,
  [B.PLANKS.id]: 3,
  [B.STICK.id]: 1.5,
};
