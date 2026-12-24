// Block type registry.
// Each block references procedural tiles by name. The TextureAtlas in world.js
// renders each tile to a 16x16 canvas and uploads a single texture used for
// all chunk meshes. Per-face culling + per-vertex AO + UVs give the world a
// hand-made block feel without requiring external texture assets.

// ---- Shape helpers ----------------------------------------------------------
// A box is [x0, y0, z0, x1, y1, z1] inside the block's own 1x1x1 cell.
const px = (x0, y0, z0, x1, y1, z1) => [x0 / 16, y0 / 16, z0 / 16, x1 / 16, y1 / 16, z1 / 16];
export const FULL_BOX = [[0, 0, 0, 1, 1, 1]];
// Horizontal directions in facing order: north, east, south, west.
export const DIRS = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
// Quarter turns clockwise seen from above (north -> east).
function rotateBoxes(boxes, turns) {
  let out = boxes;
  for (let t = 0; t < turns; t++) out = out.map(([x0, y0, z0, x1, y1, z1]) => [1 - z1, y0, x0, 1 - z0, y1, x1]);
  return out;
}

function cube(id, name, tile, color, extra = {}) {
  return { id, name, solid: true, tiles: { top: tile, side: tile, bottom: tile }, color, ...extra };
}

function circuit(id, name, kind, { tile, tiles, ...extra }) {
  return {
    id, name, solid: false, transparent: true, circuit: kind,
    tiles: tiles || { top: tile, side: tile, bottom: tile }, color: 0xcc2222, ...extra,
  };
}

export const BLOCK = {
  AIR:    { id: 0,  name: 'Air',    solid: false },
  GRASS:  { id: 1,  name: 'Grass',  solid: true,  tiles: { top: 'grass_top', side: 'grass_side', bottom: 'dirt' }, color: 0x5cb85c },
  DIRT:   { id: 2,  name: 'Dirt',   solid: true,  tiles: { top: 'dirt', side: 'dirt', bottom: 'dirt' }, color: 0x8b5a2b },
  STONE:  { id: 3,  name: 'Stone',  solid: true,  tiles: { top: 'stone', side: 'stone', bottom: 'stone' }, color: 0x808080 },
  SAND:   { id: 4,  name: 'Sand',   solid: true,  tiles: { top: 'sand', side: 'sand', bottom: 'sand' }, color: 0xf4e4bc },
  WATER:  { id: 5,  name: 'Water',  solid: false, tiles: { top: 'water', side: 'water', bottom: 'water' }, transparent: true, fluid: true, color: 0x3a7bd5 },
  WOOD:   { id: 6,  name: 'Wood',   solid: true,  tiles: { top: 'log_top', side: 'log_side', bottom: 'log_top' }, color: 0x6b4423, flammable: true },
  LEAVES: { id: 7,  name: 'Leaves', solid: true,  tiles: { top: 'leaves', side: 'leaves', bottom: 'leaves' }, transparent: true, color: 0x2d8a2d, flammable: true },
  SNOW:   { id: 8,  name: 'Snow',   solid: true,  tiles: { top: 'snow', side: 'snow', bottom: 'snow' }, color: 0xfafafa },
  BEDROCK:{ id: 9,  name: 'Bedrock',solid: true,  tiles: { top: 'bedrock', side: 'bedrock', bottom: 'bedrock' }, color: 0x1a1a1a },
  GLASS:  { id: 10, name: 'Glass',  solid: true,  tiles: { top: 'glass', side: 'glass', bottom: 'glass' }, transparent: true, color: 0xdfefff },
  BRICK:  { id: 11, name: 'Brick',  solid: true,  tiles: { top: 'brick', side: 'brick', bottom: 'brick' }, color: 0xb35a3a },
  PLANKS: { id: 12, name: 'Planks', solid: true,  tiles: { top: 'planks', side: 'planks', bottom: 'planks' }, color: 0xc4a35a, flammable: true },
  COBBLE: { id: 13, name: 'Cobble', solid: true,  tiles: { top: 'cobble', side: 'cobble', bottom: 'cobble' }, color: 0x606060 },
  CACTUS: { id: 14, name: 'Cactus', solid: true,  tiles: { top: 'cactus_top', side: 'cactus_side', bottom: 'cactus_bottom' }, transparent: true, color: 0x3f8a3f },
  RED_FLOWER: { id: 15, name: 'Poppy',     solid: false, tiles: { top: 'flower_red',    side: 'flower_red',    bottom: 'flower_red' }, transparent: true, cross: true, color: 0xff5577 },
  YELLOW_FLOWER: { id: 16, name: 'Daisy', solid: false, tiles: { top: 'flower_yellow', side: 'flower_yellow', bottom: 'flower_yellow' }, transparent: true, cross: true, color: 0xffe066 },
  ICE:    { id: 17, name: 'Ice',    solid: true,  tiles: { top: 'ice', side: 'ice', bottom: 'ice' }, transparent: true, color: 0xb8e0ff },
  GRAVEL: { id: 18, name: 'Gravel', solid: true,  tiles: { top: 'gravel', side: 'gravel', bottom: 'gravel' }, color: 0x9a9a9a },
  CLAY:   { id: 19, name: 'Clay',   solid: true,  tiles: { top: 'clay', side: 'clay', bottom: 'clay' }, color: 0xb0b4c2 },
  TALL_GRASS: { id: 20, name: 'Grass', solid: false, tiles: { top: 'tall_grass', side: 'tall_grass', bottom: 'tall_grass' }, transparent: true, cross: true, color: 0x5aa050, flammable: true },
  COAL:   { id: 21, name: 'Coal Ore',   solid: true, tiles: { top: 'coal_ore',   side: 'coal_ore',   bottom: 'coal_ore' }, color: 0x333333, hardness: 1.5 },
  IRON:   { id: 22, name: 'Iron Ore',   solid: true, tiles: { top: 'iron_ore',   side: 'iron_ore',   bottom: 'iron_ore' }, color: 0xd0a370, hardness: 2.0 },
  GOLD:   { id: 23, name: 'Gold Ore',   solid: true, tiles: { top: 'gold_ore',   side: 'gold_ore',   bottom: 'gold_ore' }, color: 0xf4d35e, hardness: 2.5 },
  DIAMOND:{ id: 24, name: 'Diamond Ore',solid: true, tiles: { top: 'diamond_ore',side: 'diamond_ore',bottom: 'diamond_ore' }, color: 0x9be7ff, hardness: 3.0 },
  CRAFTING_TABLE: { id: 25, name: 'Crafting Table', solid: true, tiles: { top: 'crafting_top', side: 'crafting_side', bottom: 'planks' }, color: 0x8b5a2b, interactive: true },
  STICK:   { id: 26, name: 'Stick', item: true, icon: 'item_stick', color: 0x8b5a2b },
  WOODEN_PICKAXE: { icon: 'item_pick_wood', id: 27, name: 'Wooden Pickaxe', item: true, isTool: true, toolSpeed: 2.0, color: 0xc4a35a },
  STONE_PICKAXE:  { icon: 'item_pick_stone', id: 28, name: 'Stone Pickaxe',  item: true, isTool: true, toolSpeed: 3.5, color: 0x606060 },
  DIAMOND_PICKAXE:{ icon: 'item_pick_diamond', id: 29, name: 'Diamond Pickaxe',item: true, isTool: true, toolSpeed: 6.0, color: 0x9be7ff },
  APPLE:   { icon: 'item_apple', id: 30, name: 'Apple', item: true, isFood: true, foodValue: 4, color: 0xff3333 },
  RAW_MEAT:{ icon: 'item_raw_meat', id: 31, name: 'Raw Meat', item: true, isFood: true, foodValue: 3, color: 0xaa5544 },
  // Combat damage read by main.js's _meleeDamage() when this item is
  // selected. wood/stone/diamond originally skipped an iron tier entirely
  // because there was no furnace/smelting yet to produce an iron ingot -
  // now there is (see FURNACE/IRON_INGOT below), so iron slots into its
  // real place between stone and diamond.
  WOODEN_SWORD:  { icon: 'item_sword_wood', id: 32, name: 'Wooden Sword',  item: true, isWeapon: true, combatDamage: 3, color: 0xc4a35a },
  STONE_SWORD:   { icon: 'item_sword_stone', id: 33, name: 'Stone Sword',   item: true, isWeapon: true, combatDamage: 4, color: 0x606060 },
  DIAMOND_SWORD: { icon: 'item_sword_diamond', id: 34, name: 'Diamond Sword', item: true, isWeapon: true, combatDamage: 6, color: 0x9be7ff },
  // Arcade-only hitscan guns (see main.js's handleGunFire / Arcade mode).
  // fireRate is the minimum seconds between shots; range is in blocks and
  // is enforced server-side too (with a line-of-sight block-occlusion
  // check - see server/index.js's gunHit handler), not just client-side.
  PISTOL: { icon: 'item_pistol', id: 35, name: 'Pistol', item: true, isGun: true, gunDamage: 9,  gunRange: 40, fireRate: 0.30, color: 0x3a3a3a },
  RIFLE:  { icon: 'item_rifle', id: 36, name: 'Rifle',  item: true, isGun: true, gunDamage: 15, gunRange: 70, fireRate: 0.14, color: 0x2a2a22 },

  // ---- Furnace / smelting (see inventory.js's Furnace class) ----
  FURNACE: { id: 37, name: 'Furnace', solid: true, interactive: true, isFurnace: true, tiles: { top: 'furnace_top', side: 'furnace_side', bottom: 'furnace_top' }, color: 0x555555 },
  IRON_INGOT: { icon: 'item_iron_ingot', id: 38, name: 'Iron Ingot', item: true, color: 0xe0d8c8 },
  GOLD_INGOT: { icon: 'item_gold_ingot', id: 39, name: 'Gold Ingot', item: true, color: 0xf4d35e },

  IRON_PICKAXE: { icon: 'item_pick_iron', id: 40, name: 'Iron Pickaxe', item: true, isTool: true, toolSpeed: 4.5, color: 0xd8d0c0 },
  IRON_SWORD:   { icon: 'item_sword_iron', id: 41, name: 'Iron Sword',   item: true, isWeapon: true, combatDamage: 5, color: 0xd8d0c0 },

  // ---- Armor (see player.js's armorReduction) ----
  LEATHER: { icon: 'item_leather', id: 42, name: 'Leather', item: true, color: 0x8a5a3a },
  LEATHER_ARMOR: { icon: 'item_armor_leather', id: 43, name: 'Leather Armor', item: true, isArmor: true, armorReduction: 0.15, color: 0x8a5a3a },
  IRON_ARMOR:    { icon: 'item_armor_iron', id: 44, name: 'Iron Armor',    item: true, isArmor: true, armorReduction: 0.30, color: 0xd8d0c0 },
  DIAMOND_ARMOR: { icon: 'item_armor_diamond', id: 45, name: 'Diamond Armor', item: true, isArmor: true, armorReduction: 0.45, color: 0x9be7ff },

  // ---- Fire (spreads and burns out in sim.js) ----
  // Placed by right-clicking a block while holding Flint and Steel. Spreads
  // to adjacent `flammable` blocks (wood/planks/leaves/tall grass), burns
  // out after a random lifespan, and is extinguished instantly by adjacent
  // water - not solid, so it has no collision, matching real fire.
  FIRE: { id: 46, name: 'Fire', solid: false, tiles: { top: 'fire', side: 'fire', bottom: 'fire' }, transparent: true, cross: true, color: 0xff6a1a },
  // A reusable tool (not consumed on use), unlike a real Flint and Steel's
  // durability - simpler, and this game has no other tool with durability
  // either (pickaxes/swords don't wear out).
  FLINT_AND_STEEL: { id: 47, name: 'Flint and Steel', item: true, isFireStarter: true, color: 0x888888, icon: 'item_flint' },

  // ---- Building blocks ----
  STONE_BRICKS: cube(48, 'Stone Bricks', 'stone_bricks', 0x8a8a8a),
  SANDSTONE:    cube(49, 'Sandstone', 'sandstone', 0xe0cf98),
  SMOOTH_STONE: cube(50, 'Smooth Stone', 'smooth_stone', 0x9d9d9d),
  WOOL:         cube(51, 'White Wool', 'wool_white', 0xeeeeee, { flammable: true }),
  RED_WOOL:     cube(52, 'Red Wool', 'wool_red', 0xc0392b, { flammable: true }),
  BLUE_WOOL:    cube(53, 'Blue Wool', 'wool_blue', 0x2e5fbf, { flammable: true }),
  GREEN_WOOL:   cube(54, 'Green Wool', 'wool_green', 0x3f8a3a, { flammable: true }),
  YELLOW_WOOL:  cube(55, 'Yellow Wool', 'wool_yellow', 0xe5c23a, { flammable: true }),
  BLACK_WOOL:   cube(56, 'Black Wool', 'wool_black', 0x2a2a2e, { flammable: true }),
  BOOKSHELF:    cube(57, 'Bookshelf', 'bookshelf', 0xa9814f, { flammable: true, tiles: { top: 'planks', side: 'bookshelf', bottom: 'planks' } }),
  GLOW_CRYSTAL:    cube(58, 'Glow Crystal', 'glow_crystal', 0xffd97a, { light: 15 }),
  CHEST: { id: 59, name: 'Chest', solid: true, transparent: true, interactive: true, isChest: true,
    tiles: { top: 'chest_top', side: 'chest_side', bottom: 'chest_top' }, shape: [px(1, 0, 1, 15, 14, 15)], color: 0x9a6a2a },

  // ---- Farming ----
  FARMLAND: { id: 110, name: 'Farmland', solid: true, transparent: true, shape: [px(0, 0, 0, 16, 15, 16)],
    tiles: { top: 'farmland', side: 'dirt', bottom: 'dirt' }, color: 0x6a4320 },

  // ---- Signal ----
  WIRE: circuit(120, 'Signal Wire', 'wire', { wire: true, tile: 'wire_off', icon: 'item_signal', select: [px(0, 0, 0, 16, 2, 16)] }),
  WIRE_ON: circuit(121, 'Signal Wire', 'wire', { wire: true, on: true, tile: 'wire_on', icon: 'item_signal', select: [px(0, 0, 0, 16, 2, 16)] }),
  LEVER: circuit(122, 'Lever', 'source', { tile: 'lever', icon: 'item_lever', interactive: true,
    shape: [px(5, 0, 4, 11, 3, 12), px(7, 3, 4, 9, 10, 6)], select: [px(4, 0, 3, 12, 11, 13)] }),
  LEVER_ON: circuit(123, 'Lever', 'source', { on: true, tile: 'lever', icon: 'item_lever', interactive: true,
    shape: [px(5, 0, 4, 11, 3, 12), px(7, 3, 10, 9, 10, 12)], select: [px(4, 0, 3, 12, 11, 13)] }),
  BUTTON: circuit(124, 'Button', 'source', { tile: 'stone', icon: 'item_button', interactive: true,
    shape: [px(5, 0, 6, 11, 3, 10)] }),
  BUTTON_ON: circuit(125, 'Button', 'source', { on: true, tile: 'stone', icon: 'item_button', interactive: true,
    shape: [px(5, 0, 6, 11, 1, 10)] }),
  PLATE: circuit(126, 'Pressure Plate', 'source', { tile: 'smooth_stone', icon: 'item_plate', shape: [px(1, 0, 1, 15, 2, 15)] }),
  PLATE_ON: circuit(127, 'Pressure Plate', 'source', { on: true, tile: 'smooth_stone', icon: 'item_plate', shape: [px(1, 0, 1, 15, 1, 15)] }),
  LAMP: cube(128, 'Signal Lamp', 'lamp_off', 0x6a4a2a, { circuit: 'consumer' }),
  LAMP_ON: cube(129, 'Signal Lamp', 'lamp_on', 0xffd27a, { circuit: 'consumer', light: 15, on: true }),
  TNT: cube(130, 'TNT', 'tnt_side', 0xcc3322, { circuit: 'consumer', tiles: { top: 'tnt_top', side: 'tnt_side', bottom: 'tnt_top' } }),
  TNT_PRIMED: cube(131, 'Primed TNT', 'tnt_primed', 0xffffff, { light: 8 }),
  SIGNAL_ORE: cube(132, 'Signal Ore', 'signal_ore', 0xaa2222, { hardness: 2.0 }),
  SIGNAL_TORCH: circuit(133, 'Signal Torch', 'source', { on: true, tile: 'signal_torch', icon: 'item_signal_torch', light: 7,
    tiles: { top: 'red_flame', side: 'signal_torch', bottom: 'signal_torch' },
    shape: [px(7, 0, 7, 9, 10, 9)], select: [px(6, 0, 6, 10, 11, 10)] }),
  SIGNAL_TORCH_OFF: circuit(134, 'Signal Torch', 'source', { tile: 'signal_torch_off', icon: 'item_signal_torch',
    shape: [px(7, 0, 7, 9, 10, 9)], select: [px(6, 0, 6, 10, 11, 10)] }),

  // ---- Items (held in the inventory, never placed as a block) ----
  WHEAT_SEEDS: { id: 140, name: 'Wheat Seeds', item: true, plants: 'wheat', color: 0x8fae4a, icon: 'item_seeds' },
  WHEAT:       { id: 141, name: 'Wheat', item: true, color: 0xd9b84a, icon: 'item_wheat' },
  CARROT:      { id: 142, name: 'Carrot', item: true, isFood: true, foodValue: 3, plants: 'carrot', color: 0xe67e22, icon: 'item_carrot' },
  BREAD:       { id: 143, name: 'Bread', item: true, isFood: true, foodValue: 6, color: 0xc88a3c, icon: 'item_bread' },
  COOKED_MEAT: { id: 144, name: 'Cooked Meat', item: true, isFood: true, foodValue: 8, color: 0x8a4a2a, icon: 'item_cooked_meat' },
  WOODEN_HOE:  { id: 145, name: 'Wooden Hoe', item: true, isHoe: true, color: 0xc4a35a, icon: 'item_hoe_wood' },
  STONE_HOE:   { id: 146, name: 'Stone Hoe', item: true, isHoe: true, color: 0x808080, icon: 'item_hoe_stone' },
  BONE_MEAL:   { id: 147, name: 'Bone Meal', item: true, isBoneMeal: true, color: 0xf0f0e0, icon: 'item_bone_meal' },
};

// ---- Shaped and directional families --------------------------------------
// The world stores only a block id per cell, so anything with a direction or a
// state (stairs facing, door open/closed, crop stage) is its own id.

function addBlock(key, def) { BLOCK[key] = def; return def; }
const FACE_KEYS = ['N', 'E', 'S', 'W'];

// Slabs: half blocks. `slabOf` is what two of them stacked turn into.
function slab(id, key, name, full) {
  addBlock(key, {
    id, name, solid: true, transparent: true, shape: [px(0, 0, 0, 16, 8, 16)],
    tiles: full.tiles, color: full.color, slabOf: full.id, flammable: full.flammable, icon: `slab_${full.tiles.side}`,
  });
}
slab(65, 'PLANK_SLAB', 'Plank Slab', BLOCK.PLANKS);
slab(66, 'COBBLE_SLAB', 'Cobble Slab', BLOCK.COBBLE);
slab(67, 'STONE_BRICK_SLAB', 'Stone Brick Slab', BLOCK.STONE_BRICKS);
slab(68, 'SANDSTONE_SLAB', 'Sandstone Slab', BLOCK.SANDSTONE);

// Stairs: ids base..base+3 = climbing towards north, east, south, west.
const STAIR_BOXES = [px(0, 0, 0, 16, 8, 16), px(0, 8, 0, 16, 16, 8)];
function stairs(base, key, name, full) {
  for (let f = 0; f < 4; f++) {
    addBlock(f === 0 ? key : `${key}_${FACE_KEYS[f]}`, {
      id: base + f, name, solid: true, transparent: true, shape: rotateBoxes(STAIR_BOXES, f),
      tiles: full.tiles, color: full.color, stairs: base, facing: f, flammable: full.flammable, icon: `stairs_${full.tiles.side}`,
    });
  }
}
stairs(69, 'PLANK_STAIRS', 'Plank Stairs', BLOCK.PLANKS);
stairs(73, 'COBBLE_STAIRS', 'Cobble Stairs', BLOCK.COBBLE);
stairs(77, 'STONE_BRICK_STAIRS', 'Stone Brick Stairs', BLOCK.STONE_BRICKS);
stairs(81, 'SANDSTONE_STAIRS', 'Sandstone Stairs', BLOCK.SANDSTONE);

// Doors: two cells tall. id = DOOR_BASE + facing*4 + (top ? 2 : 0) + (open ? 1 : 0).
export const DOOR_BASE = 85;
export function doorId(facing, top, open) {
  return DOOR_BASE + facing * 4 + (top ? 2 : 0) + (open ? 1 : 0);
}
for (let f = 0; f < 4; f++) {
  for (const top of [false, true]) {
    for (const open of [false, true]) {
      const box = open ? px(0, 0, 0, 3, 16, 16) : px(0, 0, 13, 16, 16, 16);
      const tile = top ? 'door_top' : 'door_bottom';
      addBlock(f === 0 && !top && !open ? 'DOOR' : `DOOR_${FACE_KEYS[f]}${top ? '_TOP' : ''}${open ? '_OPEN' : ''}`, {
        id: doorId(f, top, open), name: 'Door', solid: !open, transparent: true, interactive: true,
        shape: rotateBoxes([box], f), tiles: { top: 'planks', side: tile, bottom: 'planks' }, color: 0xb08a4a,
        door: { facing: f, top, open }, icon: 'item_door', needsFloor: !top,
      });
    }
  }
}

// Torches: one that stands on the floor and four that hang on a wall.
// `attach` is the direction (N/E/S/W) of the block a wall torch hangs on.
addBlock('TORCH', {
  id: 60, name: 'Torch', solid: false, transparent: true, light: 14, needsFloor: true, torch: true,
  shape: [px(7, 0, 7, 9, 10, 9)], select: [px(6, 0, 6, 10, 11, 10)],
  tiles: { top: 'flame', side: 'torch', bottom: 'torch' }, color: 0xffc040, icon: 'item_torch',
});
for (let f = 0; f < 4; f++) {
  addBlock(`WALL_TORCH_${FACE_KEYS[f]}`, {
    id: 61 + f, name: 'Torch', solid: false, transparent: true, light: 14, attach: f, torch: true,
    shape: rotateBoxes([px(7, 3, 0, 9, 13, 2)], f), select: rotateBoxes([px(5, 2, 0, 11, 14, 5)], f),
    tiles: { top: 'flame', side: 'wall_torch', bottom: 'wall_torch' }, color: 0xffc040, icon: 'item_torch',
  });
}

// Crops: four growth stages each, drawn as two crossed planes on farmland.
function crop(base, key, name, kind, color) {
  for (let stage = 0; stage < 4; stage++) {
    addBlock(`${key}_${stage}`, {
      id: base + stage, name, solid: false, transparent: true, crossQuads: true,
      select: [px(1, 0, 1, 15, 4 + stage * 3, 15)],
      tiles: { top: `${kind}_${stage}`, side: `${kind}_${stage}`, bottom: `${kind}_${stage}` },
      color, crop: { kind, stage, base },
    });
  }
}
crop(111, 'WHEAT_CROP', 'Wheat Crop', 'wheat', 0xd9b84a);
crop(115, 'CARROT_CROP', 'Carrot Crop', 'carrot', 0x4aa03a);
export const CROP_BASE = { wheat: 111, carrot: 115 };

// ---- Fittings: ladder, fence, gate, pane, trapdoor, bed, sign --------------
const WOODEN = { material: 'wood', flammable: true, color: 0xb08a4a };

// `attach` is the direction of the wall the ladder is fixed to.
for (let f = 0; f < 4; f++) {
  addBlock(f === 0 ? 'LADDER' : `LADDER_${FACE_KEYS[f]}`, {
    ...WOODEN, id: 150 + f, name: 'Ladder', solid: false, transparent: true, attach: f, ladder: true,
    shape: rotateBoxes([px(0, 0, 0, 16, 16, 1)], f), select: rotateBoxes([px(0, 0, 0, 16, 16, 3)], f),
    tiles: { top: 'ladder', side: 'ladder', bottom: 'ladder' }, icon: 'item_ladder',
  });
}

// Fences and panes grow arms towards neighbours they connect to (see shapeBoxes).
addBlock('FENCE', {
  ...WOODEN, id: 154, name: 'Fence', solid: true, transparent: true, connects: 'fence', tall: true,
  shape: [px(6, 0, 6, 10, 16, 10)], tiles: { top: 'planks', side: 'planks', bottom: 'planks' }, icon: 'item_fence',
});
addBlock('GLASS_PANE', {
  id: 159, name: 'Glass Pane', solid: true, transparent: true, connects: 'pane', color: 0xdfefff,
  shape: [px(7, 0, 7, 9, 16, 9)], tiles: { top: 'glass', side: 'glass', bottom: 'glass' }, icon: 'item_pane',
});

// Gates: id = 155 + axis*2 + open. Axis 0 spans east-west, axis 1 north-south.
const GATE_POSTS = [px(0, 5, 7, 2, 16, 9), px(14, 5, 7, 16, 16, 9)];
const GATE_CLOSED = [...GATE_POSTS, px(2, 6, 7, 14, 9, 9), px(2, 12, 7, 14, 15, 9), px(6, 9, 7, 10, 12, 9)];
const GATE_OPEN = [...GATE_POSTS, px(0, 6, 9, 2, 9, 15), px(0, 12, 9, 2, 15, 15), px(14, 6, 9, 16, 9, 15), px(14, 12, 9, 16, 15, 15)];
for (let axis = 0; axis < 2; axis++) {
  for (const open of [false, true]) {
    addBlock(`FENCE_GATE${axis ? '_Z' : ''}${open ? '_OPEN' : ''}`, {
      ...WOODEN, id: 155 + axis * 2 + (open ? 1 : 0), name: 'Fence Gate', solid: !open, transparent: true,
      interactive: true, openable: true, open, toggle: 155 + axis * 2 + (open ? 0 : 1), gate: true, tall: !open,
      shape: rotateBoxes(open ? GATE_OPEN : GATE_CLOSED, axis), select: rotateBoxes([px(0, 0, 6, 16, 16, 10)], axis),
      collide: rotateBoxes([px(0, 0, 6, 16, 24, 10)], axis),
      tiles: { top: 'planks', side: 'planks', bottom: 'planks' }, icon: 'item_gate',
    });
  }
}

// Trapdoors: id = 160 + facing*2 + open.
for (let f = 0; f < 4; f++) {
  for (const open of [false, true]) {
    addBlock(f === 0 && !open ? 'TRAPDOOR' : `TRAPDOOR_${FACE_KEYS[f]}${open ? '_OPEN' : ''}`, {
      ...WOODEN, id: 160 + f * 2 + (open ? 1 : 0), name: 'Trapdoor', solid: true, transparent: true,
      interactive: true, openable: true, open, toggle: 160 + f * 2 + (open ? 0 : 1), facing: f,
      shape: open ? rotateBoxes([px(0, 0, 13, 16, 16, 16)], f) : [px(0, 0, 0, 16, 3, 16)],
      tiles: { top: 'trapdoor', side: 'trapdoor', bottom: 'trapdoor' }, icon: 'item_trapdoor',
    });
  }
}

// Beds: two cells. id = 168 + facing*2 + head; facing points from foot to head.
export const BED_BASE = 168;
for (let f = 0; f < 4; f++) {
  for (const head of [false, true]) {
    addBlock(f === 0 && !head ? 'BED' : `BED_${FACE_KEYS[f]}${head ? '_HEAD' : ''}`, {
      ...WOODEN, id: BED_BASE + f * 2 + (head ? 1 : 0), name: 'Bed', solid: true, transparent: true,
      interactive: true, bed: { facing: f, head }, shape: [px(0, 0, 0, 16, 9, 16)],
      tiles: { top: head ? 'bed_head' : 'bed_foot', side: 'bed_side', bottom: 'planks' }, color: 0xb83a30, icon: 'item_bed',
    });
  }
}

// Signs: 176+f stands on the floor with its front towards f, 180+f hangs on the wall at f.
for (let f = 0; f < 4; f++) {
  const sign = { ...WOODEN, name: 'Sign', solid: false, transparent: true, sign: true, interactive: true,
    tiles: { top: 'planks', side: 'planks', bottom: 'planks' }, icon: 'item_sign' };
  addBlock(f === 0 ? 'SIGN' : `SIGN_${FACE_KEYS[f]}`, {
    ...sign, id: 176 + f, facing: f, needsFloor: true,
    shape: rotateBoxes([px(0, 7, 7, 16, 15, 9), px(7, 0, 7, 9, 7, 9)], f),
  });
  addBlock(`WALL_SIGN_${FACE_KEYS[f]}`, {
    ...sign, id: 180 + f, attach: f, shape: rotateBoxes([px(0, 4, 0, 16, 12, 2)], f),
  });
}

addBlock('BUCKET', { id: 184, name: 'Bucket', item: true, bucket: 'empty', color: 0xbfbfbf, icon: 'item_bucket' });
addBlock('WATER_BUCKET', { id: 185, name: 'Water Bucket', item: true, bucket: 'water', color: 0x3a7bd5, icon: 'item_water_bucket' });

// Axes and shovels only speed up their own material; a pickaxe speeds anything.
[['WOODEN', 'Wooden', 'wood', 2.0, 0xc4a35a], ['STONE', 'Stone', 'stone', 3.5, 0x808080],
  ['IRON', 'Iron', 'iron', 4.5, 0xd8d0c0], ['DIAMOND', 'Diamond', 'diamond', 6.0, 0x9be7ff]].forEach(([key, name, tile, speed, color], i) => {
  addBlock(`${key}_AXE`, { id: 186 + i, name: `${name} Axe`, item: true, isTool: true, mines: 'wood', toolSpeed: speed, color, icon: `item_axe_${tile}` });
  addBlock(`${key}_SHOVEL`, { id: 190 + i, name: `${name} Shovel`, item: true, isTool: true, mines: 'soil', toolSpeed: speed, color, icon: `item_shovel_${tile}` });
});

for (const [key, b] of Object.entries(BLOCK)) {
  if (b.door || /^(WOOD|PLANKS|CRAFTING_TABLE|BOOKSHELF|CHEST)$|^PLANK_(SLAB|STAIRS)/.test(key)) b.material = 'wood';
  if (/^(GRASS|DIRT|SAND|SNOW|GRAVEL|CLAY|FARMLAND)$/.test(key)) b.material = 'soil';
}

// ---- Living world -----------------------------------------------------------
// Water: BLOCK.WATER is a source; flowing water is a level 1-7 (distance from
// the source) or FALLING (fed from above). The world rules add and remove them.
export const FLOW_BASE = 200;
// Water that came from somewhere else (not a source block).
export const isFlowing = (id) => id >= FLOW_BASE && id <= FALLING_WATER;
export const FALLING_WATER = 207;
for (let i = 0; i < 8; i++) {
  addBlock(i === 7 ? 'WATER_FALLING' : `WATER_${i + 1}`, {
    id: FLOW_BASE + i, name: 'Water', solid: false, transparent: true, fluid: true, replaceable: true,
    tiles: BLOCK.WATER.tiles, color: BLOCK.WATER.color,
  });
}
export function isWater(id) { return id === BLOCK.WATER.id || (id >= FLOW_BASE && id <= FALLING_WATER); }

// Leaves a player put down stay; only the leaves of a tree wither.
addBlock('PLACED_LEAVES', { ...BLOCK.LEAVES, id: 210 });
addBlock('SAPLING', {
  id: 211, name: 'Sapling', solid: false, transparent: true, crossQuads: true, sapling: true, needsFloor: true,
  select: [px(3, 0, 3, 13, 13, 13)], tiles: { top: 'sapling', side: 'sapling', bottom: 'sapling' }, color: 0x4a9a3a,
});

// ---- Electronics ------------------------------------------------------------
// Repeater: passes a signal one way, after a delay. The id holds which way it
// points, how long it waits (1-4) and whether it is on.
export const REPEATER_BASE = 212;
export const repeaterId = (facing, delay, on) => REPEATER_BASE + facing * 8 + (delay - 1) * 2 + (on ? 1 : 0);
for (let f = 0; f < 4; f++) {
  for (let delay = 1; delay <= 4; delay++) {
    for (const on of [false, true]) {
      const back = 5 + (delay - 1) * 2;
      addBlock(f === 0 && delay === 1 && !on ? 'REPEATER' : `REPEATER_${f}_${delay}_${on ? 'ON' : 'OFF'}`, circuit(
        repeaterId(f, delay, on), 'Repeater', 'repeater', {
          on, repeater: { facing: f, delay }, interactive: true, tile: on ? 'repeater_on' : 'repeater_off', icon: 'item_repeater',
          shape: rotateBoxes([px(0, 0, 0, 16, 2, 16), px(7, 2, 2, 9, 7, 4), px(7, 2, back, 9, 7, back + 2)], f),
          select: [px(0, 0, 0, 16, 4, 16)],
        }));
    }
  }
}

// Signal torches on a wall; `attach` is where the wall is, as for plain torches.
export const SIGNAL_WALL_BASE = 244;
for (let f = 0; f < 4; f++) {
  for (const on of [true, false]) {
    addBlock(`SIGNAL_WALL_TORCH_${FACE_KEYS[f]}${on ? '' : '_OFF'}`, circuit(
      SIGNAL_WALL_BASE + f * 2 + (on ? 0 : 1), 'Signal Torch', 'source', {
        on, attach: f, signalTorch: true, light: on ? 7 : 0, icon: 'item_signal_torch',
        tile: on ? 'signal_torch' : 'signal_torch_off',
        shape: rotateBoxes([px(7, 3, 0, 9, 13, 3)], f), select: rotateBoxes([px(5, 2, 0, 11, 14, 5)], f),
      }));
  }
}
BLOCK.SIGNAL_TORCH.signalTorch = true;
BLOCK.SIGNAL_TORCH_OFF.signalTorch = true;

addBlock('SIGNAL_BLOCK', cube(252, 'Signal Block', 'signal_block', 0xc01818, { circuit: 'source', on: true }));

// Pistons point north, east, south, west or up. The head is its own block.
export const PISTON_DIRS = [...DIRS, [0, 1, 0]];
const PISTON_IDS = [101, 102, 103, 104, 105, 106, 107, 108, 109, 119, 135, 136, 137, 138, 139, 148, 149,
  194, 195, 196, 197, 198, 199, 208, 209];
export const pistonId = (facing, sticky, extended) => PISTON_IDS[((sticky ? 2 : 0) + (extended ? 1 : 0)) * 5 + facing];
export const pistonHeadId = (facing) => PISTON_IDS[20 + facing];
const turned = (boxes, f) => (f < 4 ? rotateBoxes(boxes, f) : null);
for (const sticky of [false, true]) {
  for (const extended of [false, true]) {
    for (let f = 0; f < 5; f++) {
      const body = extended ? px(0, 0, 4, 16, 16, 16) : px(0, 0, 4, 16, 16, 16);
      const plate = px(0, 0, 0, 16, 16, 3);
      const upright = extended ? [px(0, 0, 0, 16, 12, 16)] : [px(0, 0, 0, 16, 12, 16), px(0, 13, 0, 16, 16, 16)];
      const first = f === 0 && !extended;
      addBlock(first ? (sticky ? 'STICKY_PISTON' : 'PISTON') : `PISTON_${sticky ? 'S' : 'N'}_${f}_${extended ? 1 : 0}`, {
        id: pistonId(f, sticky, extended), name: sticky ? 'Sticky Piston' : 'Piston', solid: true, transparent: true,
        circuit: 'piston', piston: { facing: f, sticky, extended }, color: sticky ? 0x6f9a3a : 0xa8884a,
        shape: f < 4 ? turned(extended ? [body] : [body, plate], f) : upright,
        tiles: { top: sticky && f === 4 ? 'piston_sticky' : 'piston_face', side: 'piston_side', bottom: 'piston_side' },
        icon: sticky ? 'item_sticky_piston' : 'item_piston',
      });
    }
  }
}
for (let f = 0; f < 5; f++) {
  addBlock(`PISTON_HEAD_${f}`, {
    id: pistonHeadId(f), name: 'Piston Head', solid: true, transparent: true, pistonHead: { facing: f }, color: 0xa8884a,
    shape: f < 4 ? turned([px(0, 0, 0, 16, 16, 4), px(6, 6, 4, 10, 10, 20)], f) : [px(0, 12, 0, 16, 16, 16), px(6, -4, 6, 10, 12, 10)],
    tiles: { top: 'piston_face', side: 'piston_side', bottom: 'piston_side' },
  });
}

/** True for a block a piston can move. */
export function isPushable(id) {
  const b = getBlock(id);
  return !!b && b.solid === true && id !== BLOCK.BEDROCK.id && !b.isChest && !b.isFurnace && !b.door && !b.bed
    && !b.openable && !b.pistonHead && !b.piston?.extended
    && !b.machine && !b.generator && !b.device && !b.tv && !b.cart;
}

// Things that rest on the block below and fall off when it goes away.
for (const b of [BLOCK.WIRE, BLOCK.WIRE_ON, BLOCK.LEVER, BLOCK.LEVER_ON, BLOCK.BUTTON, BLOCK.BUTTON_ON,
  BLOCK.PLATE, BLOCK.PLATE_ON, BLOCK.SIGNAL_TORCH, BLOCK.SIGNAL_TORCH_OFF, BLOCK.RED_FLOWER, BLOCK.YELLOW_FLOWER,
  BLOCK.TALL_GRASS]) b.needsFloor = true;
for (let id = REPEATER_BASE; id < REPEATER_BASE + 32; id++) Object.values(BLOCK).find((b) => b.id === id).needsFloor = true;
for (const b of [BLOCK.AIR, BLOCK.WATER, BLOCK.TALL_GRASS, BLOCK.FIRE]) b.replaceable = true;
BLOCK.FIRE.light = 13;

export const HOTBAR_BLOCKS = [
  BLOCK.GRASS, BLOCK.DIRT, BLOCK.STONE, BLOCK.WOOD,
  BLOCK.PLANKS, BLOCK.CRAFTING_TABLE, BLOCK.BRICK, BLOCK.GLASS, BLOCK.DIAMOND_PICKAXE,
];

export const BIOMES = {
  OCEAN:     'ocean',
  BEACH:     'beach',
  PLAINS:    'plains',
  FOREST:    'forest',
  DESERT:    'desert',
  MOUNTAINS: 'mountains',
  SNOW:      'snow',
  TAIGA:     'taiga',
};

export const BIOME_INFO = {
  [BIOMES.OCEAN]:     { sky: 0x6fa8d8, fog: 0x87b9ff, grass: 0x4a8a4a },
  [BIOMES.BEACH]:     { sky: 0x9ec9f0, fog: 0xb0d4ef, grass: 0xc2b274 },
  [BIOMES.PLAINS]:    { sky: 0x9ec8e8, fog: 0xbcdcff, grass: 0x5cb85c },
  [BIOMES.FOREST]:    { sky: 0x90b6d8, fog: 0xa6c7e2, grass: 0x3f8a3f },
  [BIOMES.DESERT]:    { sky: 0xc8d8e0, fog: 0xe2d4b0, grass: 0xd2b574 },
  [BIOMES.MOUNTAINS]: { sky: 0xa6c0d6, fog: 0xc7d4dd, grass: 0x707a64 },
  [BIOMES.SNOW]:      { sky: 0xc4d6e6, fog: 0xdde6ef, grass: 0xeeeeff },
  [BIOMES.TAIGA]:     { sky: 0x9eb4c4, fog: 0xb6c8d4, grass: 0x4a7a5a },
};

export function isSolid(id) {
  if (id === BLOCK.AIR.id) return false;
  if (id === BLOCK.WATER.id) return false;
  const block = getBlock(id);
  return block ? block.solid === true : false;
}

export function isTransparent(id) {
  if (id === BLOCK.AIR.id) return true;
  const b = getBlock(id);
  return b ? b.transparent === true : false;
}

// O(1) id -> block lookup (was a linear scan that allocated Object.keys()
// on every call - and this is called per face during meshing).
// ---- industry ---------------------------------------------------------------
// Raw materials are processed step by step into parts, and parts into machines,
// the way it is done outside the game. `look` tells tiles.js what icon to draw.
function item(key, id, name, shape, color, extra = {}) {
  return addBlock(key, { id, name, item: true, color, icon: `ind_${key}`, look: [shape, color], ...extra });
}
function machineBlock(key, id, name, color, glyph, extra = {}) {
  const tile = `ind_${key}`;
  return addBlock(key, cube(id, name, tile, color, { look: [glyph, color], ...extra }));
}
// A block with a running and a stopped look, e.g. a fan or a generator.
function onOff(key, id, name, color, glyph, kind, type, extra = {}) {
  const off = machineBlock(key, id, name, color, glyph, { [kind]: { type, on: false, base: id }, ...extra });
  const on = machineBlock(`${key}_ON`, id + 1, name, color, `${glyph}_on`, { [kind]: { type, on: true, base: id }, ...extra });
  on.tiles = { top: `ind_on_${id + 1}`, side: `ind_on_${id + 1}`, bottom: `ind_on_${id + 1}` };
  return off;
}

machineBlock('COPPER_ORE', 256, 'Copper Ore', 0xc87533, 'ore');
machineBlock('LIMESTONE', 257, 'Limestone', 0xd9d4c1, 'rock');
machineBlock('ROAD', 258, 'Road', 0x3a3a3d, 'road', { road: true });
machineBlock('CONCRETE', 259, 'Concrete', 0xb4b4ae, 'rock');

item('IRON_POWDER', 260, 'Iron Powder', 'powder', 0x9a8578);
item('COPPER_POWDER', 261, 'Copper Powder', 'powder', 0xc87533);
item('LIME_POWDER', 262, 'Lime Powder', 'powder', 0xe8e4d4);
item('WOOD_PULP', 263, 'Wood Pulp', 'powder', 0xc9a66b);
item('FLOUR', 264, 'Flour', 'powder', 0xf4ecd6);
item('DOUGH', 265, 'Dough', 'ball', 0xe6cf9a);
item('COKE', 266, 'Coke', 'ball', 0x4a4a55);
item('PIG_IRON', 267, 'Pig Iron', 'ingot', 0x6e6660);
item('STEEL_INGOT', 268, 'Steel Ingot', 'ingot', 0x9fb4c4);
item('COPPER_INGOT', 269, 'Copper Ingot', 'ingot', 0xd9833f);
item('CEMENT', 270, 'Cement', 'powder', 0x8f8f8a);
item('SILICON', 271, 'Silicon', 'ingot', 0x55606e);
item('MAGNET', 272, 'Magnet', 'magnet', 0xc03030);
item('RUBBER', 273, 'Rubber', 'ball', 0x2b2b2b);
item('PLASTIC', 274, 'Plastic', 'sheet', 0x4a90d9);
item('STEEL_SHEET', 275, 'Steel Sheet', 'sheet', 0x9fb4c4);
item('COPPER_SHEET', 276, 'Copper Sheet', 'sheet', 0xd9833f);
item('PAPER', 277, 'Paper', 'sheet', 0xf5f2e6);
item('COPPER_WIRE', 278, 'Copper Wire', 'coil', 0xd9833f);
item('STEEL_ROD', 279, 'Steel Rod', 'rod', 0x9fb4c4);
item('GOLD_WIRE', 280, 'Gold Wire', 'coil', 0xf0c93a);
item('THREAD', 281, 'Thread', 'coil', 0xe8e8e8);
item('CLOTH', 282, 'Cloth', 'sheet', 0xcbb8e0);
item('LAMINATION', 283, 'Steel Lamination', 'gear', 0x9fb4c4);
item('WAFER', 284, 'Silicon Wafer', 'disc', 0x7686a0);
item('LENS', 285, 'Lens', 'disc', 0xbfe4ff);
item('STATOR', 286, 'Motor Stator', 'gear', 0xd9833f);
item('ROTOR', 287, 'Motor Rotor', 'gear', 0x7a8a99);
item('MOTOR', 288, 'Electric Motor', 'motor', 0x3f6f8f);
item('CHIP', 289, 'Computer Chip', 'chip', 0x2f6b3a);
item('BATTERY', 290, 'Battery', 'battery', 0x3a3a3a);
item('BICYCLE', 291, 'Bicycle', 'bicycle', 0xc0392b, { vehicle: 'bicycle' });
item('SCOOTER', 292, 'Electric Scooter', 'scooter', 0x2980b9, { vehicle: 'scooter' });
item('BOAT', 293, 'Boat', 'boat', 0x8a5a2b, { vehicle: 'boat' });
item('BANDAGE', 294, 'Bandage', 'bandage', 0xf2efe6, { heals: 6 });
item('MEDICINE', 295, 'Medicine', 'bottle', 0x3fae5a, { heals: 12 });
item('CAMERA', 296, 'Camera', 'camera', 0x333333, { camera: true });
item('PHONE', 297, 'Phone', 'phone', 0x222831, { phone: true });
item('BOOK', 298, 'Book', 'book', 0x8a3b2b);
item('ROTOR_BLADE', 299, 'Rotor Blade', 'rod', 0x6f8796);
item('WHEEL', 338, 'Wheel', 'disc', 0x333338);
item('CAR', 339, 'Electric Car', 'car', 0xdcb42c, { vehicle: 'car' });
item('TRAIN', 412, 'Steam Train', 'train', 0x2f6b4f, { vehicle: 'train' });
item('PLANE', 360, 'Aeroplane', 'plane', 0xe8e8e8, { vehicle: 'plane' });
// Parked vehicles: one id per direction they face. vehicleModels.js draws the
// model over a small pad, and vehicles.js drives it. The helicopter's first
// parked block is also the one you carry.
export const PARKED_BASE = { helicopter: 334, bicycle: 340, scooter: 344, boat: 348, car: 352, plane: 356, train: 416 };
for (const [type, base] of Object.entries(PARKED_BASE)) {
  const key = type.toUpperCase();
  const own = BLOCK[key]; // absent for the helicopter, defined below
  for (let facing = 0; facing < 4; facing++) {
    const carried = !own && facing === 0;
    addBlock(carried ? key : `PARKED_${key}_${facing}`, {
      id: base + facing, name: own ? own.name : 'Helicopter', solid: true, transparent: true,
      parked: { type, facing, item: own ? own.id : base },
      ...(type === 'boat' ? {} : { needsFloor: true }),
      tiles: { top: `ind_${key}`, side: `ind_${key}`, bottom: `ind_${key}` }, color: own ? own.color : 0xc0392b,
      shape: [px(2, 0, 2, 14, 1, 14)], collide: [px(0, 0, 0, 16, 16, 16)], select: [px(0, 0, 0, 16, 16, 16)],
      ...(carried ? { look: ['helicopter', 0xc0392b], vehicle: type } : {}),
    });
  }
}

machineBlock('CRUSHER', 300, 'Crusher', 0x6f6f6f, 'm_crush', { machine: 'crusher' });
machineBlock('BLAST_FURNACE', 301, 'Blast Furnace', 0x8a4b3a, 'm_fire', { machine: 'blast' });
machineBlock('PRESS', 302, 'Press', 0x58707f, 'm_press', { machine: 'press' });
machineBlock('WIRE_DRAWER', 303, 'Wire Drawer', 0x7a5f8a, 'm_wire', { machine: 'drawer' });
machineBlock('CUTTER', 304, 'Cutter', 0x8a8a4a, 'm_cut', { machine: 'cutter' });
machineBlock('MIXER', 305, 'Mixer', 0x4a7a5a, 'm_mix', { machine: 'mixer' });
machineBlock('LOOM', 306, 'Loom', 0x9a6a4a, 'm_loom', { machine: 'loom' });
machineBlock('ASSEMBLER', 307, 'Assembler', 0x3f5f9f, 'm_asm', { machine: 'assembler' });

addBlock('CABLE', {
  id: 310, name: 'Power Cable', solid: false, transparent: true, cable: true, needsFloor: true,
  tiles: { top: 'ind_CABLE', side: 'ind_CABLE', bottom: 'ind_CABLE' }, color: 0xd9833f,
  look: ['cable', 0xd9833f], shape: [px(0, 0, 0, 16, 2, 16)], select: [px(0, 0, 0, 16, 2, 16)],
});
onOff('HAND_CRANK', 311, 'Hand Crank', 0x9a7b4f, 'g_crank', 'generator', 'crank', { interactive: true });
onOff('WATER_WHEEL', 313, 'Water Wheel', 0x8a6a3a, 'g_wheel', 'generator', 'wheel');
onOff('COAL_ENGINE', 315, 'Coal Engine', 0x4a4a4a, 'g_engine', 'generator', 'engine');
onOff('ELECTRIC_LAMP', 320, 'Electric Lamp', 0xd8d0a0, 'd_lamp', 'device', 'lamp');
onOff('FAN', 322, 'Fan', 0x5f8fbf, 'd_fan', 'device', 'fan');
onOff('PUMP', 324, 'Water Pump', 0x3a7bd5, 'd_pump', 'device', 'pump');
onOff('DRILL', 326, 'Mining Drill', 0xbf8f3f, 'd_drill', 'device', 'drill');
onOff('HARVESTER', 328, 'Harvester', 0x5fbf5f, 'd_harvest', 'device', 'harvester');
onOff('SPRINKLER', 330, 'Sprinkler', 0x5fbfbf, 'd_spray', 'device', 'sprinkler');
BLOCK.ELECTRIC_LAMP_ON.light = 15;
onOff('TV', 332, 'TV Screen', 0x151515, 'tv', 'device', 'tv', { tv: true });

// ---- fishing ----------------------------------------------------------------
// Where a village's orders are delivered (src/orders.js). It holds items like a chest.
addBlock('DEPOT', { id: 402, name: 'Village Depot', solid: true, interactive: true, color: 0x2f7f8f,
  tiles: { top: 'depot_top', side: 'depot_side', bottom: 'planks' } });

addBlock('FISHING_ROD', { id: 420, name: 'Fishing Rod', item: true, fishingRod: true, color: 0x8a5a2b, icon: 'item_rod' });
addBlock('RAW_FISH', { id: 421, name: 'Raw Fish', item: true, isFood: true, foodValue: 2, color: 0x6fa8c8, icon: 'item_fish' });
addBlock('COOKED_FISH', { id: 422, name: 'Cooked Fish', item: true, isFood: true, foodValue: 6, color: 0xc88a4a, icon: 'item_cooked_fish' });

// ---- paint ------------------------------------------------------------------
// A tin of paint recolours a block or a vehicle. The world stores only an id per
// cell, so each colour of a painted thing is its own block.
export const PAINTS = [
  { key: 'RED', name: 'Red', color: 0xc0392b },
  { key: 'YELLOW', name: 'Yellow', color: 0xe5c23a },
  { key: 'GREEN', name: 'Green', color: 0x3f8a3a },
  { key: 'BLUE', name: 'Blue', color: 0x2e5fbf },
  { key: 'BLACK', name: 'Black', color: 0x2a2a2e },
  { key: 'WHITE', name: 'White', color: 0xeeeeee },
];
export const PAINTED_BASE = 430;
PAINTS.forEach((p, i) => {
  addBlock(`${p.key}_PAINT`, { id: 424 + i, name: `${p.name} Paint`, item: true, paint: i, color: p.color, icon: `item_paint_${i}` });
  addBlock(`PAINTED_${p.key}`, cube(PAINTED_BASE + i, `${p.name} Painted Block`, `paint_${i}`, p.color, { paintable: true }));
});
for (const key of ['PLANKS', 'STONE', 'COBBLE', 'STONE_BRICKS', 'BRICK', 'SANDSTONE', 'SMOOTH_STONE', 'CONCRETE',
  'WOOL', 'RED_WOOL', 'BLUE_WOOL', 'GREEN_WOOL', 'YELLOW_WOOL', 'BLACK_WOOL']) BLOCK[key].paintable = true;

// Painted parked vehicles: one id per vehicle, colour and facing.
const PAINTED_PARKED_BASE = 440;
const VEHICLE_KINDS = Object.keys(PARKED_BASE);
export const parkedId = (type, facing, paint = null) => (paint === null || paint === undefined
  ? PARKED_BASE[type] + facing
  : PAINTED_PARKED_BASE + (VEHICLE_KINDS.indexOf(type) * PAINTS.length + paint) * 4 + facing);
for (const type of VEHICLE_KINDS) {
  const plain = Object.values(BLOCK).find((b) => b.id === PARKED_BASE[type]);
  for (let paint = 0; paint < PAINTS.length; paint++) {
    for (let facing = 0; facing < 4; facing++) {
      const id = parkedId(type, facing, paint);
      addBlock(`PAINTED_PARKED_${type}_${paint}_${facing}`, {
        ...plain, id, look: undefined, vehicle: undefined, color: PAINTS[paint].color, parked: { ...plain.parked, facing, paint },
      });
    }
  }
}

// ---- railway ----------------------------------------------------------------
// Rails join up with the rails beside them, one block up or down included, so a
// line can climb a slope. Trains and cargo wagons sit on them.
addBlock('RAIL', {
  id: 400, name: 'Rail', solid: false, transparent: true, rail: true, needsFloor: true, color: 0x8a6a4a, icon: 'item_rail',
  tiles: { top: 'rail_wood', side: 'rail_wood', bottom: 'rail_wood' }, select: [px(0, 0, 0, 16, 3, 16)],
});
// Never placed: only lends its picture to the steel bars of a rail.
addBlock('RAIL_STEEL', {
  id: 401, name: 'Rail', solid: false, transparent: true, color: 0x9fb4c4,
  tiles: { top: 'rail_steel', side: 'rail_steel', bottom: 'rail_steel' },
});

// A freight wagon: a chest on wheels that runs along the line by itself.
export const CART_BASE = 404;
export const cartId = (facing, moving) => CART_BASE + facing * 2 + (moving ? 1 : 0);
const CART_BODY = [
  px(2, 4, 2, 14, 6, 14), px(2, 6, 2, 14, 12, 3), px(2, 6, 13, 14, 12, 14), px(2, 6, 3, 3, 12, 13), px(13, 6, 3, 14, 12, 13),
  px(1, 2, 3, 3, 5, 6), px(13, 2, 3, 15, 5, 6), px(1, 2, 10, 3, 5, 13), px(13, 2, 10, 15, 5, 13),
];
for (let f = 0; f < 4; f++) {
  for (const moving of [false, true]) {
    addBlock(f === 0 && !moving ? 'CARGO_WAGON' : `CARGO_WAGON_${FACE_KEYS[f]}${moving ? '_GO' : ''}`, {
      id: cartId(f, moving), name: 'Cargo Wagon', solid: true, transparent: true, interactive: true, needsFloor: true,
      cart: { facing: f, moving }, shape: rotateBoxes(CART_BODY, f), select: [px(1, 0, 1, 15, 12, 15)], collide: [px(1, 0, 1, 15, 12, 15)],
      tiles: { top: 'planks', side: 'planks', bottom: 'planks' }, color: 0x8a5a2b, icon: 'item_cart',
    });
  }
}

/** Does a rail beside this block run into it? */
export function isRailLink(id) {
  const b = getBlock(id);
  return !!b && (b.rail === true || !!b.cart || b.parked?.type === 'train');
}

// Arms are drawn towards north (and east for a bend), then turned.
const SLEEPER_ARM = [px(1, 0, 1, 15, 1, 3), px(1, 0, 5, 15, 1, 7)];
const BAR_ARM = [px(4, 1, 0, 5, 2, 8), px(11, 1, 0, 12, 2, 8)];
const BEND_SLEEPERS = [px(1, 0, 1, 15, 1, 3), px(13, 0, 1, 15, 1, 15), px(2, 0, 7, 6, 1, 9), px(5, 0, 9, 9, 1, 12), px(8, 0, 11, 10, 1, 14)];
const BEND_BARS = [px(4, 1, 0, 5, 2, 12), px(5, 1, 11, 16, 2, 12), px(11, 1, 0, 12, 2, 5), px(12, 1, 4, 16, 2, 5)];

/** What a rail looks like here. `at(dx, dz, dy)` gives the id of a neighbour. */
export function railShape(at = null) {
  const links = at ? [0, 1, 2, 3].filter((f) => [0, 1, -1].some((dy) => isRailLink(at(DIRS[f][0], DIRS[f][2], dy)))) : [];
  // A bend joins two sides that are a quarter turn apart.
  if (links.length === 2 && (links[1] - links[0]) % 2) {
    // The drawn bend joins north and east; turn it to the pair we have.
    const first = links[0] === 0 && links[1] === 3 ? 3 : links[0];
    return { sleepers: rotateBoxes(BEND_SLEEPERS, first), bars: rotateBoxes(BEND_BARS, (first + 0) % 4) };
  }
  let arms = links;
  if (arms.length < 2) { const f = arms[0] ?? 0; arms = [f, (f + 2) % 4]; }
  return { sleepers: arms.flatMap((f) => rotateBoxes(SLEEPER_ARM, f)), bars: arms.flatMap((f) => rotateBoxes(BAR_ARM, f)) };
}

/** The next cell of line when heading `dir`; `prefer` -1 takes a left fork, 1 a right one. */
export function nextRail(get, x, y, z, dir, prefer = 0) {
  const turns = prefer < 0 ? [3, 0, 1] : prefer > 0 ? [1, 0, 3] : [0, 1, 3];
  for (const turn of turns) {
    const f = (dir + turn) % 4;
    const [dx, , dz] = DIRS[f];
    for (const dy of [0, 1, -1]) {
      if (getBlock(get(x + dx, y + dy, z + dz))?.rail) return { x: x + dx, y: y + dy, z: z + dz, dir: f };
    }
  }
  return null;
}

const BLOCK_BY_ID = [];
for (const k of Object.keys(BLOCK)) BLOCK_BY_ID[BLOCK[k].id] = BLOCK[k];
export function getBlock(id) {
  return BLOCK_BY_ID[id] || null;
}

/** Boxes a player bumps into, or null when you can walk through the cell. */
export function collisionBoxes(id, at = null) {
  if (!isSolid(id)) return null;
  const b = getBlock(id);
  if (b.connects) return connectedBoxes(b, at, 'collide');
  return b.collide || b.shape || FULL_BOX;
}

/** What is drawn for a shaped block. `at(dx, dz)` gives the id of a side neighbour. */
export function shapeBoxes(id, at = null) {
  const b = getBlock(id);
  return b.connects ? connectedBoxes(b, at, 'draw') : b.shape;
}

function connectsTo(kind, id) {
  const b = getBlock(id);
  if (!b) return false;
  if (b.connects === kind) return true;
  if (kind === 'fence') return b.gate === true || isSturdy(id);
  return id === BLOCK.GLASS.id || isSturdy(id);
}

// Post plus one arm (drawn towards north, rotated) per connected side.
const PARTS = {
  fence: {
    draw: [[px(6, 0, 6, 10, 16, 10)], [px(7, 6, 0, 9, 9, 6), px(7, 12, 0, 9, 15, 6)]],
    collide: [[px(6, 0, 6, 10, 24, 10)], [px(6, 0, 0, 10, 24, 6)]],
    select: [[px(6, 0, 6, 10, 16, 10)], [px(6, 0, 0, 10, 16, 6)]],
  },
  pane: {
    draw: [[px(7, 0, 7, 9, 16, 9)], [px(7, 0, 0, 9, 16, 7)]],
    collide: [[px(7, 0, 7, 9, 16, 9)], [px(7, 0, 0, 9, 16, 7)]],
    select: [[px(6, 0, 6, 10, 16, 10)], [px(6, 0, 0, 10, 16, 6)]],
  },
};
function connectedBoxes(b, at, use) {
  const [post, arm] = PARTS[b.connects][use];
  if (!at) return post;
  const out = [...post];
  for (let f = 0; f < 4; f++) {
    if (connectsTo(b.connects, at(DIRS[f][0], DIRS[f][2]))) out.push(...rotateBoxes(arm, f));
  }
  return out;
}

/** Can a mob not walk into a cell holding `id` that sits on `below`? Fences are 1.5 tall. */
export function blocksMob(id, below) {
  return isSolid(id) || getBlock(below)?.tall === true;
}

/** Boxes the crosshair can hit (also the outline drawn around the target). */
export function selectionBoxes(id, at = null) {
  const b = getBlock(id);
  if (!b) return FULL_BOX;
  if (b.connects) return connectedBoxes(b, at, 'select');
  return b.select || b.shape || FULL_BOX;
}

/** A full opaque-or-glass cube that torches, wires, doors etc. can rest against. */
export function isSturdy(id) {
  const b = getBlock(id);
  return !!b && b.solid === true && !b.shape && id !== BLOCK.LEAVES.id && id !== BLOCK.CACTUS.id;
}

// The id the inventory holds for a placed block (one entry per family, not one
// per direction or state).
const CANONICAL = new Map([
  [121, 120], [123, 122], [125, 124], [127, 126], [129, 128], [134, 133],
]);
export function canonicalId(id) {
  const b = getBlock(id);
  if (!b) return id;
  if (b.cart) return BLOCK.CARGO_WAGON.id;
  if (b.stairs !== undefined) return b.stairs;
  if (b.parked) return b.parked.item;
  if (b.door) return BLOCK.DOOR.id;
  if (b.repeater) return BLOCK.REPEATER.id;
  if (b.signalTorch) return BLOCK.SIGNAL_TORCH.id;
  if (b.piston) return b.piston.sticky ? BLOCK.STICKY_PISTON.id : BLOCK.PISTON.id;
  if (b.torch) return BLOCK.TORCH.id;
  if (b.ladder) return BLOCK.LADDER.id;
  if (b.gate) return BLOCK.FENCE_GATE.id;
  if (b.bed) return BLOCK.BED.id;
  if (b.sign) return BLOCK.SIGN.id;
  if (b.openable) return BLOCK.TRAPDOOR.id;
  if (isWater(id)) return BLOCK.WATER.id;
  if (id === BLOCK.PLACED_LEAVES.id) return BLOCK.LEAVES.id;
  if (b.generator) return b.generator.base;
  if (b.device) return b.device.base;
  return CANONICAL.get(id) ?? id;
}

/** What breaking this block gives back, as [{ id, count }]. */
// ---- Mining tiers -----------------------------------------------------------
// Stone gives nothing to bare hands; better ores need a better pickaxe.
const PICK_TIER = { WOODEN_PICKAXE: 1, STONE_PICKAXE: 2, IRON_PICKAXE: 3, DIAMOND_PICKAXE: 4 };
const TIER_NAME = ['', 'wooden', 'stone', 'iron', 'diamond'];

export function harvestTier(id) {
  if (id === BLOCK.DIAMOND.id || id === BLOCK.GOLD.id || id === BLOCK.SIGNAL_ORE.id) return 3;
  if (id === BLOCK.IRON.id || id === BLOCK.COPPER_ORE.id) return 2;
  if (id === BLOCK.LIMESTONE.id) return 1;
  const b = getBlock(id);
  return b && !b.item && /\b(Stone|Cobble|Sandstone|Bricks?|Furnace|Ore)\b/.test(b.name) ? 1 : 0;
}

/** What is missing to get a drop from this block, e.g. "stone pickaxe", or null. */
export function toolNeeded(id, heldId) {
  const tier = harvestTier(id);
  const held = Object.keys(PICK_TIER).find((k) => BLOCK[k].id === heldId);
  return tier > (held ? PICK_TIER[held] : 0) ? `${TIER_NAME[tier]} pickaxe` : null;
}

export function getDrops(id, random = Math.random) {
  const one = (i, count = 1) => [{ id: i, count }];
  const between = (min, max) => min + Math.floor(random() * (max - min + 1));
  const b = getBlock(id);
  if (!b || id === BLOCK.AIR.id || isWater(id) || id === BLOCK.BEDROCK.id
    || id === BLOCK.FIRE.id || id === BLOCK.TNT_PRIMED.id || b.pistonHead) return [];
  if (b.crop) {
    const ripe = b.crop.stage === 3;
    if (b.crop.kind === 'carrot') return one(BLOCK.CARROT.id, ripe ? between(2, 3) : 1);
    return ripe ? [{ id: BLOCK.WHEAT.id, count: 1 }, { id: BLOCK.WHEAT_SEEDS.id, count: between(1, 2) }] : one(BLOCK.WHEAT_SEEDS.id);
  }
  // Taking a train or wagon off the line takes the piece of rail under it too.
  if (b.cart || b.parked?.type === 'train') return [...one(canonicalId(id)), ...one(BLOCK.RAIL.id)];
  if (id === BLOCK.STONE.id) return one(BLOCK.COBBLE.id);
  if (id === BLOCK.FARMLAND.id) return one(BLOCK.DIRT.id);
  if (id === BLOCK.SIGNAL_ORE.id) return one(BLOCK.WIRE.id, between(3, 5));
  if (id === BLOCK.LEAVES.id) {
    const out = [{ id, count: 1 }];
    if (random() < 0.15) out.push({ id: BLOCK.APPLE.id, count: 1 });
    if (random() < 0.08) out.push({ id: BLOCK.SAPLING.id, count: 1 });
    return out;
  }
  if (id === BLOCK.TALL_GRASS.id) {
    const roll = random();
    if (roll < 0.06) return one(BLOCK.CARROT.id);
    return roll < 0.46 ? one(BLOCK.WHEAT_SEEDS.id) : [];
  }
  return one(canonicalId(id));
}

export function getBlockColor(blockId, face) {
  const b = getBlock(blockId);
  if (!b) return 0xffffff;
  if (b.colors) return b.colors[face] || b.colors.top || b.color || 0xffffff;
  return b.color || 0xffffff;
}

// Passive mobs: maxHealth + fleeSpeed only (see mobs.js's non-hostile wander
// AI). Hostile mobs additionally carry attackDamage/attackRange/aggroRange/
// chaseSpeed and only spawn at night (see MobManager.spawnOne in mobs.js
// and the equivalent server/index.js logic) - a real "danger at night"
// loop was one of the biggest gaps in play.
const RAW_MEAT_LOOT = { id: BLOCK.RAW_MEAT.id, min: 1, max: 2 };

// `loot` is always an array of {id, min, max} entries now (even for a
// single drop) - MobManager.update (mobs.js) and killMob (server/index.js)
// both iterate it. Cows additionally drop Leather, which is what
// LEATHER_ARMOR is crafted from - previously there was no leather source
// in the game at all, so leather armor had nothing to make it from.
export const MOB_TYPES = {
  PIG:     { id: 'pig',     name: 'Pig',     colors: { body: 0xf2b0b0, head: 0xe89a9a, leg: 0xc68080 }, maxHealth: 10, loot: [RAW_MEAT_LOOT] },
  COW:     { id: 'cow',     name: 'Cow',     colors: { body: 0x6a4a32, head: 0x4a3322, leg: 0x5a3f2c, spot: 0xeeeedd }, maxHealth: 10, loot: [RAW_MEAT_LOOT, { id: BLOCK.LEATHER.id, min: 0, max: 2 }] },
  SHEEP:   { id: 'sheep',   name: 'Sheep',   colors: { body: 0xeeeef0, head: 0xd6d2c8, leg: 0xb8b4aa }, maxHealth: 8, loot: [RAW_MEAT_LOOT, { id: BLOCK.WOOL.id, min: 1, max: 2 }] },
  CHICKEN: { id: 'chicken', name: 'Chicken', colors: { body: 0xfaf3e0, head: 0xfafafa, beak: 0xff9a00, leg: 0xff9a00 }, maxHealth: 4, loot: [{ id: BLOCK.RAW_MEAT.id, min: 1, max: 1 }] },
  DOG:     { id: 'dog',     name: 'Dog',     colors: { body: 0xb98a5a, head: 0xc9996a, leg: 0x9a7048, ear: 0x6a4528 }, maxHealth: 20, pet: true },
  FOXFLY:  { id: 'foxfly',  name: 'Emberfox', colors: { body: 0xff7a2c, head: 0xff9a4a, leg: 0xb84a1a, glow: 0xffe066 }, maxHealth: 6 },
  WRAITH:  {
    id: 'wraith', name: 'Wraith',
    colors: { body: 0x241a30, head: 0x150f1c, leg: 0x0d0912, eye: 0x8a2be2, glow: 0xb266ff },
    maxHealth: 20, loot: [{ id: BLOCK.BONE_MEAL.id, min: 1, max: 3 }], hostile: true, attackDamage: 3, attackRange: 1.3, aggroRange: 14, chaseSpeed: 2.6,
  },
  // Villagers never enter the ambient wildlife spawn pool (pickMobType in
  // mobs.js skips anything flagged noAmbientSpawn) - they only ever appear
  // via MobManager.spawnVillager(), called once per house when a village is
  // built (see main.js's start()). colors.robe/hat are picked per instance
  // from VILLAGER_PROFESSIONS below, not fixed here like other mobs.
  VILLAGER: {
    id: 'villager', name: 'Villager', colors: { body: 0xe0c39a, head: 0xe0b088, leg: 0x8a6a4a },
    maxHealth: 10, noAmbientSpawn: true,
  },
};

// A villager's profession decides its robe/hat color and what it trades.
// Trades are direct item-for-item barter (no currency item exists in this
// game) - each is a flat { give, get } pair, always available, not the
// escalating-price-per-use system some games have. Picked randomly per
// villager at spawn time (see MobManager.spawnVillager).
export const VILLAGER_PROFESSIONS = {
  FARMER: {
    id: 'farmer', name: 'Farmer', robeColor: 0x4a8a3f, hatColor: 0x8a6a3a,
    trades: [
      { give: { id: BLOCK.COAL.id, count: 3 }, get: { id: BLOCK.APPLE.id, count: 5 } },
      { give: { id: BLOCK.COAL.id, count: 3 }, get: { id: BLOCK.RAW_MEAT.id, count: 3 } },
      { give: { id: BLOCK.APPLE.id, count: 2 }, get: { id: BLOCK.WHEAT_SEEDS.id, count: 4 } },
      { give: { id: BLOCK.APPLE.id, count: 3 }, get: { id: BLOCK.CARROT.id, count: 2 } },
    ],
  },
  ARMORER: {
    id: 'armorer', name: 'Armorer', robeColor: 0x5a5a6a, hatColor: 0x8a8a9a,
    trades: [
      // Cheaper than crafting it yourself (which costs 5 Iron Ingot for the
      // same armor) - the actual reason to bother trading instead of just
      // crafting at a table.
      { give: { id: BLOCK.IRON_INGOT.id, count: 4 }, get: { id: BLOCK.IRON_ARMOR.id, count: 1 } },
      { give: { id: BLOCK.LEATHER.id, count: 4 }, get: { id: BLOCK.LEATHER_ARMOR.id, count: 1 } },
    ],
  },
  MERCHANT: {
    id: 'merchant', name: 'Merchant', robeColor: 0x3a5a9a, hatColor: 0xd4a840,
    trades: [
      { give: { id: BLOCK.COBBLE.id, count: 10 }, get: { id: BLOCK.DIAMOND.id, count: 1 } },
      { give: { id: BLOCK.SAND.id, count: 5 }, get: { id: BLOCK.GLASS.id, count: 3 } },
    ],
  },
};
