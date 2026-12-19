// Block type registry. Inspired by Minecraft, not affiliated.
// Each block references procedural tiles by name. The TextureAtlas in world.js
// renders each tile to a 16x16 canvas and uploads a single texture used for
// all chunk meshes. Per-face culling + per-vertex AO + UVs give the world a
// real "Minecraft feel" without requiring external texture assets.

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
  STICK:   { id: 26, name: 'Stick', item: true, color: 0x8b5a2b },
  WOODEN_PICKAXE: { id: 27, name: 'Wooden Pickaxe', item: true, isTool: true, toolSpeed: 2.0, color: 0xc4a35a },
  STONE_PICKAXE:  { id: 28, name: 'Stone Pickaxe',  item: true, isTool: true, toolSpeed: 3.5, color: 0x606060 },
  DIAMOND_PICKAXE:{ id: 29, name: 'Diamond Pickaxe',item: true, isTool: true, toolSpeed: 6.0, color: 0x9be7ff },
  APPLE:   { id: 30, name: 'Apple', item: true, isFood: true, foodValue: 4, color: 0xff3333 },
  RAW_MEAT:{ id: 31, name: 'Raw Meat', item: true, isFood: true, foodValue: 3, color: 0xaa5544 },
  // Combat damage read by main.js's _meleeDamage() when this item is
  // selected. wood/stone/diamond originally skipped an iron tier entirely
  // because there was no furnace/smelting yet to produce an iron ingot -
  // now there is (see FURNACE/IRON_INGOT below), so iron slots into its
  // real place between stone and diamond.
  WOODEN_SWORD:  { id: 32, name: 'Wooden Sword',  item: true, isWeapon: true, combatDamage: 3, color: 0xc4a35a },
  STONE_SWORD:   { id: 33, name: 'Stone Sword',   item: true, isWeapon: true, combatDamage: 4, color: 0x606060 },
  DIAMOND_SWORD: { id: 34, name: 'Diamond Sword', item: true, isWeapon: true, combatDamage: 6, color: 0x9be7ff },
  // Arcade-only hitscan guns (see main.js's handleGunFire / Arcade mode).
  // fireRate is the minimum seconds between shots; range is in blocks and
  // is enforced server-side too (with a line-of-sight block-occlusion
  // check - see server/index.js's gunHit handler), not just client-side.
  PISTOL: { id: 35, name: 'Pistol', item: true, isGun: true, gunDamage: 9,  gunRange: 40, fireRate: 0.30, color: 0x3a3a3a },
  RIFLE:  { id: 36, name: 'Rifle',  item: true, isGun: true, gunDamage: 15, gunRange: 70, fireRate: 0.14, color: 0x2a2a22 },

  // ---- Furnace / smelting (see inventory.js's Furnace class) ----
  FURNACE: { id: 37, name: 'Furnace', solid: true, interactive: true, isFurnace: true, tiles: { top: 'furnace_top', side: 'furnace_side', bottom: 'furnace_top' }, color: 0x555555 },
  IRON_INGOT: { id: 38, name: 'Iron Ingot', item: true, color: 0xe0d8c8 },
  GOLD_INGOT: { id: 39, name: 'Gold Ingot', item: true, color: 0xf4d35e },

  IRON_PICKAXE: { id: 40, name: 'Iron Pickaxe', item: true, isTool: true, toolSpeed: 4.5, color: 0xd8d0c0 },
  IRON_SWORD:   { id: 41, name: 'Iron Sword',   item: true, isWeapon: true, combatDamage: 5, color: 0xd8d0c0 },

  // ---- Armor (see player.js's armorReduction) ----
  LEATHER: { id: 42, name: 'Leather', item: true, color: 0x8a5a3a },
  LEATHER_ARMOR: { id: 43, name: 'Leather Armor', item: true, isArmor: true, armorReduction: 0.15, color: 0x8a5a3a },
  IRON_ARMOR:    { id: 44, name: 'Iron Armor',    item: true, isArmor: true, armorReduction: 0.30, color: 0xd8d0c0 },
  DIAMOND_ARMOR: { id: 45, name: 'Diamond Armor', item: true, isArmor: true, armorReduction: 0.45, color: 0x9be7ff },

  // ---- Fire (see world.js's physics tick: notifyBlockChanged/_processFire) ----
  // Placed by right-clicking a block while holding Flint and Steel. Spreads
  // to adjacent `flammable` blocks (wood/planks/leaves/tall grass), burns
  // out after a random lifespan, and is extinguished instantly by adjacent
  // water - not solid, so it has no collision, matching real fire.
  FIRE: { id: 46, name: 'Fire', solid: false, tiles: { top: 'fire', side: 'fire', bottom: 'fire' }, transparent: true, cross: true, color: 0xff6a1a },
  // A reusable tool (not consumed on use), unlike a real Flint and Steel's
  // durability - simpler, and this game has no other tool with durability
  // either (pickaxes/swords don't wear out).
  FLINT_AND_STEEL: { id: 47, name: 'Flint and Steel', item: true, isFireStarter: true, color: 0x888888 },
};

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
const BLOCK_BY_ID = [];
for (const k of Object.keys(BLOCK)) BLOCK_BY_ID[BLOCK[k].id] = BLOCK[k];
export function getBlock(id) {
  return BLOCK_BY_ID[id] || null;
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
// loop was one of the biggest gaps versus actual Minecraft.
const RAW_MEAT_LOOT = { id: BLOCK.RAW_MEAT.id, min: 1, max: 2 };

// `loot` is always an array of {id, min, max} entries now (even for a
// single drop) - MobManager.update (mobs.js) and killMob (server/index.js)
// both iterate it. Cows additionally drop Leather, which is what
// LEATHER_ARMOR is crafted from - previously there was no leather source
// in the game at all, so leather armor had nothing to make it from.
export const MOB_TYPES = {
  PIG:     { id: 'pig',     name: 'Pig',     colors: { body: 0xf2b0b0, head: 0xe89a9a, leg: 0xc68080 }, maxHealth: 10, loot: [RAW_MEAT_LOOT] },
  COW:     { id: 'cow',     name: 'Cow',     colors: { body: 0x6a4a32, head: 0x4a3322, leg: 0x5a3f2c, spot: 0xeeeedd }, maxHealth: 10, loot: [RAW_MEAT_LOOT, { id: BLOCK.LEATHER.id, min: 0, max: 2 }] },
  SHEEP:   { id: 'sheep',   name: 'Sheep',   colors: { body: 0xeeeef0, head: 0xd6d2c8, leg: 0xb8b4aa }, maxHealth: 8, loot: [RAW_MEAT_LOOT] },
  CHICKEN: { id: 'chicken', name: 'Chicken', colors: { body: 0xfaf3e0, head: 0xfafafa, beak: 0xff9a00, leg: 0xff9a00 }, maxHealth: 4, loot: [{ id: BLOCK.RAW_MEAT.id, min: 1, max: 1 }] },
  FOXFLY:  { id: 'foxfly',  name: 'Emberfox', colors: { body: 0xff7a2c, head: 0xff9a4a, leg: 0xb84a1a, glow: 0xffe066 }, maxHealth: 6 },
  WRAITH:  {
    id: 'wraith', name: 'Wraith',
    colors: { body: 0x241a30, head: 0x150f1c, leg: 0x0d0912, eye: 0x8a2be2, glow: 0xb266ff },
    maxHealth: 20, hostile: true, attackDamage: 3, attackRange: 1.3, aggroRange: 14, chaseSpeed: 2.6,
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
// escalating-price-per-use system real Minecraft has. Picked randomly per
// villager at spawn time (see MobManager.spawnVillager).
export const VILLAGER_PROFESSIONS = {
  FARMER: {
    id: 'farmer', name: 'Farmer', robeColor: 0x4a8a3f, hatColor: 0x8a6a3a,
    trades: [
      { give: { id: BLOCK.COAL.id, count: 3 }, get: { id: BLOCK.APPLE.id, count: 5 } },
      { give: { id: BLOCK.COAL.id, count: 3 }, get: { id: BLOCK.RAW_MEAT.id, count: 3 } },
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
