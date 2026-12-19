import { BLOCK, getBlock } from './blocks.js';

export const INVENTORY_SIZE = 36; // 9 hotbar + 27 main inventory

export class Inventory {
  constructor() {
    this.slots = new Array(INVENTORY_SIZE).fill(null);
    this.crafting2x2 = new Array(4).fill(null);
    this.crafting3x3 = new Array(9).fill(null);
    this.craftResult = null;
    this.selectedSlot = 0;
    this.isOpen = false;
    this.isCraftingTableOpen = false;

    this.heldItem = null; // Item currently picked up on cursor in inventory UI
    this.equippedArmor = null; // { id, count } - a single combined armor item, see blocks.js's isArmor

    this.initDefaultStarterItems();
  }

  // Swaps whatever's in the given slot with the currently-equipped armor -
  // click an armor item's slot to wear it (and get back whatever you had
  // on before, if anything), same swap-in-place feel as every other
  // inventory click. Refuses non-armor items instead of silently eating them.
  equipArmorFromSlot(slotIndex) {
    const item = this.slots[slotIndex];
    if (!item) return false;
    const def = getBlock(item.id);
    if (!def || !def.isArmor) return false;
    const previous = this.equippedArmor;
    this.equippedArmor = item;
    this.slots[slotIndex] = previous;
    return true;
  }

  getArmorReduction() {
    if (!this.equippedArmor) return 0;
    const def = getBlock(this.equippedArmor.id);
    return def && def.armorReduction ? def.armorReduction : 0;
  }

  initDefaultStarterItems() {
    // Fill hotbar with default items for immediate playability
    this.slots[0] = { id: BLOCK.GRASS.id, count: 64 };
    this.slots[1] = { id: BLOCK.DIRT.id, count: 64 };
    this.slots[2] = { id: BLOCK.STONE.id, count: 64 };
    this.slots[3] = { id: BLOCK.WOOD.id, count: 32 };
    this.slots[4] = { id: BLOCK.PLANKS.id, count: 64 };
    this.slots[5] = { id: BLOCK.CRAFTING_TABLE.id, count: 4 };
    this.slots[6] = { id: BLOCK.BRICK.id, count: 32 };
    this.slots[7] = { id: BLOCK.GLASS.id, count: 32 };
    this.slots[8] = { id: BLOCK.DIAMOND_PICKAXE.id, count: 1 };
  }

  addItem(blockId, count = 1) {
    if (blockId === BLOCK.AIR.id || blockId === BLOCK.WATER.id) return false;

    // First try stacking into existing non-full slots of same type
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      if (this.slots[i] && this.slots[i].id === blockId && this.slots[i].count < 64) {
        const canAdd = Math.min(count, 64 - this.slots[i].count);
        this.slots[i].count += canAdd;
        count -= canAdd;
        if (count <= 0) return true;
      }
    }

    // Then try empty slots
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      if (!this.slots[i]) {
        this.slots[i] = { id: blockId, count: Math.min(count, 64) };
        count -= this.slots[i].count;
        if (count <= 0) return true;
      }
    }

    return count === 0;
  }

  removeItem(slotIndex, count = 1) {
    if (slotIndex < 0 || slotIndex >= INVENTORY_SIZE || !this.slots[slotIndex]) return false;
    this.slots[slotIndex].count -= count;
    if (this.slots[slotIndex].count <= 0) {
      this.slots[slotIndex] = null;
    }
    return true;
  }

  // Total count of a given item across every slot - addItem/removeItem work
  // by slot index (crafting-grid style), but villager trading (see main.js's
  // renderVillagerTradeModal) needs "does the player have enough of X
  // anywhere in their inventory", not "in this one specific slot".
  countItem(blockId) {
    let total = 0;
    for (const item of this.slots) {
      if (item && item.id === blockId) total += item.count;
    }
    return total;
  }

  // Consumes `count` of `blockId` from wherever it's found, left to right.
  // Returns false (and removes nothing) if the player doesn't have enough -
  // a trade should never partially charge the player.
  removeItemById(blockId, count) {
    if (this.countItem(blockId) < count) return false;
    let remaining = count;
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      const item = this.slots[i];
      if (!item || item.id !== blockId) continue;
      const take = Math.min(item.count, remaining);
      item.count -= take;
      remaining -= take;
      if (item.count <= 0) this.slots[i] = null;
    }
    return true;
  }

  getSelectedItem() {
    return this.slots[this.selectedSlot] || null;
  }

  getSelectedBlockId() {
    const item = this.getSelectedItem();
    if (!item) return BLOCK.AIR.id;
    const def = getBlock(item.id);
    if (def && def.item) return BLOCK.AIR.id; // Item cannot be placed as block
    return item.id;
  }

  checkCrafting() {
    const grid = this.isCraftingTableOpen ? this.crafting3x3 : this.crafting2x2;
    const is3x3 = this.isCraftingTableOpen;

    // Helper: get item at grid position
    const getAt = (r, c, maxCols) => {
      const idx = r * maxCols + c;
      return grid[idx] ? grid[idx].id : null;
    };

    const cols = is3x3 ? 3 : 2;
    const rows = is3x3 ? 3 : 2;

    // Count non-empty items
    const totalItems = grid.filter(x => x !== null).length;
    if (totalItems === 0) {
      this.craftResult = null;
      return;
    }

    // Recipe 1: 1 Log -> 4 Planks
    if (totalItems === 1) {
      const single = grid.find(x => x !== null);
      if (single.id === BLOCK.WOOD.id) {
        this.craftResult = { id: BLOCK.PLANKS.id, count: 4 };
        return;
      }
    }

    // Recipe 2: 2 Planks vertical -> 4 Sticks
    if (totalItems === 2) {
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows - 1; r++) {
          if (getAt(r, c, cols) === BLOCK.PLANKS.id && getAt(r + 1, c, cols) === BLOCK.PLANKS.id) {
            this.craftResult = { id: BLOCK.STICK.id, count: 4 };
            return;
          }
        }
      }
    }

    // Recipe 2b: Flint and Steel - Iron Ingot + Coal on either diagonal of
    // any 2x2 sub-square (vanilla's real recipe is a strict diagonal; this
    // accepts both diagonals so placement in either corner pair works).
    if (totalItems === 2) {
      const isIronCoalPair = (x, y) => (x === BLOCK.IRON_INGOT.id && y === BLOCK.COAL.id) ||
                                        (x === BLOCK.COAL.id && y === BLOCK.IRON_INGOT.id);
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          if (isIronCoalPair(getAt(r, c, cols), getAt(r + 1, c + 1, cols)) ||
              isIronCoalPair(getAt(r, c + 1, cols), getAt(r + 1, c, cols))) {
            this.craftResult = { id: BLOCK.FLINT_AND_STEEL.id, count: 1 };
            return;
          }
        }
      }
    }

    // Recipe 3: 4 Planks (2x2) -> 1 Crafting Table
    if (totalItems === 4) {
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          if (getAt(r, c, cols) === BLOCK.PLANKS.id &&
              getAt(r, c + 1, cols) === BLOCK.PLANKS.id &&
              getAt(r + 1, c, cols) === BLOCK.PLANKS.id &&
              getAt(r + 1, c + 1, cols) === BLOCK.PLANKS.id) {
            this.craftResult = { id: BLOCK.CRAFTING_TABLE.id, count: 1 };
            return;
          }
        }
      }
    }

    // Recipe 4: Wooden Pickaxe (3 Planks top row, 2 Sticks center column)
    if (is3x3 && totalItems === 5) {
      if (getAt(0,0,3) === BLOCK.PLANKS.id && getAt(0,1,3) === BLOCK.PLANKS.id && getAt(0,2,3) === BLOCK.PLANKS.id &&
          getAt(1,1,3) === BLOCK.STICK.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.WOODEN_PICKAXE.id, count: 1 };
        return;
      }
      if (getAt(0,0,3) === BLOCK.COBBLE.id && getAt(0,1,3) === BLOCK.COBBLE.id && getAt(0,2,3) === BLOCK.COBBLE.id &&
          getAt(1,1,3) === BLOCK.STICK.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.STONE_PICKAXE.id, count: 1 };
        return;
      }
      if (getAt(0,0,3) === BLOCK.DIAMOND.id && getAt(0,1,3) === BLOCK.DIAMOND.id && getAt(0,2,3) === BLOCK.DIAMOND.id &&
          getAt(1,1,3) === BLOCK.STICK.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.DIAMOND_PICKAXE.id, count: 1 };
        return;
      }
      if (getAt(0,0,3) === BLOCK.IRON_INGOT.id && getAt(0,1,3) === BLOCK.IRON_INGOT.id && getAt(0,2,3) === BLOCK.IRON_INGOT.id &&
          getAt(1,1,3) === BLOCK.STICK.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.IRON_PICKAXE.id, count: 1 };
        return;
      }
    }

    // Recipe 5: Swords (material, material, stick - stacked in the center
    // column). Same wood/stone/iron/diamond tiers as the pickaxe recipes.
    if (is3x3 && totalItems === 3) {
      if (getAt(0,1,3) === BLOCK.PLANKS.id && getAt(1,1,3) === BLOCK.PLANKS.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.WOODEN_SWORD.id, count: 1 };
        return;
      }
      if (getAt(0,1,3) === BLOCK.COBBLE.id && getAt(1,1,3) === BLOCK.COBBLE.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.STONE_SWORD.id, count: 1 };
        return;
      }
      if (getAt(0,1,3) === BLOCK.IRON_INGOT.id && getAt(1,1,3) === BLOCK.IRON_INGOT.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.IRON_SWORD.id, count: 1 };
        return;
      }
      if (getAt(0,1,3) === BLOCK.DIAMOND.id && getAt(1,1,3) === BLOCK.DIAMOND.id && getAt(2,1,3) === BLOCK.STICK.id) {
        this.craftResult = { id: BLOCK.DIAMOND_SWORD.id, count: 1 };
        return;
      }
    }

    // Recipe 6: Furnace - 8 Cobblestone in a ring around an empty center.
    if (is3x3 && totalItems === 8) {
      let isRing = true;
      for (let i = 0; i < 9; i++) {
        const item = grid[i];
        if (i === 4) { if (item) { isRing = false; break; } }
        else if (!item || item.id !== BLOCK.COBBLE.id) { isRing = false; break; }
      }
      if (isRing) {
        this.craftResult = { id: BLOCK.FURNACE.id, count: 1 };
        return;
      }
    }

    // Recipe 7: Armor - same shape as a real Minecraft chestplate (both
    // top corners + the full middle row), leather/iron/diamond tiers.
    if (is3x3 && totalItems === 5) {
      const tiers = [
        [BLOCK.LEATHER.id, BLOCK.LEATHER_ARMOR.id],
        [BLOCK.IRON_INGOT.id, BLOCK.IRON_ARMOR.id],
        [BLOCK.DIAMOND.id, BLOCK.DIAMOND_ARMOR.id],
      ];
      for (const [matId, resultId] of tiers) {
        if (getAt(0,0,3) === matId && getAt(0,2,3) === matId &&
            getAt(1,0,3) === matId && getAt(1,1,3) === matId && getAt(1,2,3) === matId &&
            !getAt(0,1,3) && !getAt(2,0,3) && !getAt(2,1,3) && !getAt(2,2,3)) {
          this.craftResult = { id: resultId, count: 1 };
          return;
        }
      }
    }

    this.craftResult = null;
  }

  takeCraftingResult() {
    if (!this.craftResult) return;

    const result = { ...this.craftResult };

    // Consume 1 item from each non-empty crafting grid slot
    const grid = this.isCraftingTableOpen ? this.crafting3x3 : this.crafting2x2;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i]) {
        grid[i].count -= 1;
        if (grid[i].count <= 0) grid[i] = null;
      }
    }

    // Add result to cursor held item or inventory
    if (!this.heldItem) {
      this.heldItem = result;
    } else if (this.heldItem.id === result.id) {
      this.heldItem.count += result.count;
    } else {
      this.addItem(result.id, result.count);
    }

    this.checkCrafting();
  }

  serialize() {
    return {
      slots: this.slots,
      selectedSlot: this.selectedSlot,
    };
  }

  deserialize(data) {
    if (!data) return;
    if (Array.isArray(data.slots)) {
      this.slots = data.slots;
    }
    if (typeof data.selectedSlot === 'number') {
      this.selectedSlot = data.selectedSlot;
    }
  }
}

// Smelting recipes: {input block id -> output block id, seconds to smelt}.
// Ore mining previously had nowhere to go but straight into diamond-tier
// tools with iron/gold ore just sitting there as decoration - this closes
// that gap (see blocks.js's IRON_INGOT/GOLD_INGOT/IRON_PICKAXE/IRON_SWORD).
const SMELT_RECIPES = [
  { input: BLOCK.IRON.id, output: BLOCK.IRON_INGOT.id, time: 4 },
  { input: BLOCK.GOLD.id, output: BLOCK.GOLD_INGOT.id, time: 4 },
  { input: BLOCK.SAND.id, output: BLOCK.GLASS.id, time: 3 },
];

// Seconds of burn time per single unit of fuel consumed.
const FUEL_VALUES = {
  [BLOCK.COAL.id]: 8,
  [BLOCK.WOOD.id]: 4,
  [BLOCK.PLANKS.id]: 3,
};

// A single furnace's state: one input slot, one fuel slot, one output
// slot, ticked every frame while its inventory modal is open (see
// main.js's renderFurnaceModal/loop). Placed furnaces in the world don't
// each keep their own Furnace instance - like the crafting table, this is
// a single shared "the furnace UI you currently have open" state, matching
// how nothing here tracks per-placement block state elsewhere either.
export class Furnace {
  constructor() {
    this.inputSlot = null;
    this.fuelSlot = null;
    this.outputSlot = null;
    this.burnTimeLeft = 0;
    this.burnTimeMax = 0;
    this.smeltProgress = 0;
  }

  _recipeFor(inputId) {
    return SMELT_RECIPES.find((r) => r.input === inputId) || null;
  }

  isValidFuel(id) {
    return !!FUEL_VALUES[id];
  }

  update(dt) {
    const recipe = this.inputSlot ? this._recipeFor(this.inputSlot.id) : null;
    if (!recipe) { this.smeltProgress = 0; return; }
    if (this.outputSlot && (this.outputSlot.id !== recipe.output || this.outputSlot.count >= 64)) {
      return; // output full or holding something else - don't burn fuel for nothing
    }
    if (this.burnTimeLeft <= 0) {
      if (this.fuelSlot && FUEL_VALUES[this.fuelSlot.id]) {
        this.burnTimeMax = FUEL_VALUES[this.fuelSlot.id];
        this.burnTimeLeft = this.burnTimeMax;
        this.fuelSlot.count -= 1;
        if (this.fuelSlot.count <= 0) this.fuelSlot = null;
      } else {
        this.smeltProgress = 0;
        return;
      }
    }
    this.burnTimeLeft -= dt;
    this.smeltProgress += dt;
    if (this.smeltProgress >= recipe.time) {
      this.smeltProgress = 0;
      this.inputSlot.count -= 1;
      if (this.inputSlot.count <= 0) this.inputSlot = null;
      if (this.outputSlot) this.outputSlot.count += 1;
      else this.outputSlot = { id: recipe.output, count: 1 };
    }
  }

  get isBurning() { return this.burnTimeLeft > 0; }
  get burnFraction() { return this.burnTimeMax > 0 ? Math.max(0, this.burnTimeLeft / this.burnTimeMax) : 0; }
  get smeltFraction() {
    const recipe = this.inputSlot ? this._recipeFor(this.inputSlot.id) : null;
    return recipe ? Math.min(1, this.smeltProgress / recipe.time) : 0;
  }
}
