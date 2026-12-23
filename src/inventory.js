import { BLOCK, getBlock } from './blocks.js';
import { matchRecipe, SMELT_RECIPES, FUEL_VALUES } from './recipes.js';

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
    this.bed = null; // [x, y, z] of the bed last slept in: where you respawn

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
    // A small kit: enough to get going, everything else is mined or crafted.
    const kit = [
      [BLOCK.WOODEN_PICKAXE, 1], [BLOCK.WOOD, 16], [BLOCK.DIRT, 16],
      [BLOCK.CRAFTING_TABLE, 1], [BLOCK.TORCH, 8], [BLOCK.APPLE, 5],
    ];
    this.slots = new Array(INVENTORY_SIZE).fill(null);
    kit.forEach(([block, count], i) => { this.slots[i] = { id: block.id, count }; });
    this.equippedArmor = null;
    this.bed = null;
  }

  // Adds as much as fits and returns how many did NOT fit.
  addPartial(blockId, count = 1) {
    if (blockId === BLOCK.AIR.id || blockId === BLOCK.WATER.id) return count;
    for (let i = 0; i < INVENTORY_SIZE && count > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === blockId && s.count < 64) {
        const n = Math.min(count, 64 - s.count);
        s.count += n;
        count -= n;
      }
    }
    for (let i = 0; i < INVENTORY_SIZE && count > 0; i++) {
      if (!this.slots[i]) {
        this.slots[i] = { id: blockId, count: Math.min(count, 64) };
        count -= this.slots[i].count;
      }
    }
    return count;
  }

  // Puts the crafting grid and the cursor back into the slots, so closing the
  // inventory (and saving it) never loses items.
  stowLooseItems() {
    for (const grid of [this.crafting2x2, this.crafting3x3]) {
      for (let i = 0; i < grid.length; i++) {
        if (!grid[i]) continue;
        const left = this.addPartial(grid[i].id, grid[i].count);
        grid[i] = left ? { id: grid[i].id, count: left } : null;
      }
    }
    if (this.heldItem) {
      const left = this.addPartial(this.heldItem.id, this.heldItem.count);
      this.heldItem = left ? { id: this.heldItem.id, count: left } : null;
    }
    this.craftResult = null;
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
    const size = this.isCraftingTableOpen ? 3 : 2;
    const grid = this.isCraftingTableOpen ? this.crafting3x3 : this.crafting2x2;
    const recipe = matchRecipe(grid, size);
    this.craftResult = recipe ? { id: recipe.out, count: recipe.count } : null;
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
      armor: this.equippedArmor,
      bed: this.bed,
    };
  }

  deserialize(data) {
    const clean = sanitizeInventory(data);
    if (!clean) return;
    this.slots = clean.slots;
    this.selectedSlot = clean.selectedSlot;
    this.equippedArmor = clean.armor;
    this.bed = clean.bed;
  }
}

/** One inventory stack read from untrusted data, or null. */
export function sanitizeStack(item) {
  if (!item || typeof item !== 'object') return null;
  const { id, count } = item;
  if (!Number.isInteger(id) || !Number.isInteger(count) || count < 1) return null;
  if (id === BLOCK.AIR.id || !getBlock(id)) return null;
  return { id, count: Math.min(count, 64) };
}

/** A saved inventory read from untrusted data, or null if it is not one. */
export function sanitizeInventory(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.slots)) return null;
  const slots = Array.from({ length: INVENTORY_SIZE }, (_, i) => sanitizeStack(data.slots[i]));
  const selected = Number.isInteger(data.selectedSlot) && data.selectedSlot >= 0 && data.selectedSlot < 9 ? data.selectedSlot : 0;
  const armor = sanitizeStack(data.armor);
  const bed = Array.isArray(data.bed) && data.bed.length === 3 && data.bed.every(Number.isInteger) ? [...data.bed] : null;
  return { slots, selectedSlot: selected, armor: armor && getBlock(armor.id).isArmor ? armor : null, bed };
}

/**
 * Click on a slot while holding `held`: equal stacks merge (up to 64),
 * otherwise the two swap. Returns { slot, held }.
 */
export function swapStack(slot, held) {
  if (slot && held && slot.id === held.id) {
    const n = Math.min(held.count, 64 - slot.count);
    const rest = held.count - n;
    return { slot: { id: slot.id, count: slot.count + n }, held: rest ? { id: held.id, count: rest } : null };
  }
  return { slot: held, held: slot };
}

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
