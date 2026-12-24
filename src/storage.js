// World & Player Persistence Manager

const STORAGE_KEY_WORLD = 'voxel_world_edits';
const STORAGE_KEY_PLAYER = 'voxel_player_state';
const STORAGE_KEY_CHESTS = 'voxel_chests';
const STORAGE_KEY_SIGNS = 'voxel_signs';

// Saves made before the game was renamed move across to the keys above.
for (const key of [STORAGE_KEY_WORLD, STORAGE_KEY_PLAYER, STORAGE_KEY_CHESTS, STORAGE_KEY_SIGNS]) {
  try {
    const old = key.replace('voxel_', 'voxel_minecraft_');
    const saved = localStorage.getItem(old);
    if (saved === null) continue;
    if (localStorage.getItem(key) === null) {
      localStorage.removeItem(old); // free the room first: a world can be large
      try { localStorage.setItem(key, saved); } catch (e) { localStorage.setItem(old, saved); throw e; }
    }
  } catch (e) {
    console.warn('[storage] could not move an old save:', e);
  }
}
const STORAGE_KEY_PETS = 'voxel_pets';
const STORAGE_KEY_ORDERS = 'voxel_village_orders';

export class StorageManager {
  constructor() {
    this.modifiedBlocks = new Map(); // "cx,cz" -> Map("lx,y,lz", blockId)
  }

  savePlayerState(player, inventory, gameMode = 'survival', seed = 1337, villagerReputation = 0) {
    try {
      const state = {
        pos: { x: player.position.x, y: player.position.y, z: player.position.z },
        yaw: player.yaw,
        pitch: player.pitch,
        health: player.health,
        hunger: player.hunger,
        gameMode: gameMode,
        inventory: inventory.serialize(),
        seed: seed,
        villagerReputation: villagerReputation,
        savedAt: Date.now(),
      };
      localStorage.setItem(STORAGE_KEY_PLAYER, JSON.stringify(state));
    } catch (e) {
      console.warn('Failed to save player state:', e);
    }
  }

  loadPlayerState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PLAYER);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      console.warn('Failed to load player state:', e);
      return null;
    }
  }

  // Solo-play chest contents, keyed "x,y,z".
  _chests() {
    if (!this.chests) {
      try { this.chests = JSON.parse(localStorage.getItem(STORAGE_KEY_CHESTS)) || {}; } catch { this.chests = {}; }
    }
    return this.chests;
  }

  _saveChests() {
    try { localStorage.setItem(STORAGE_KEY_CHESTS, JSON.stringify(this.chests)); }
    catch (e) { console.warn('Failed to persist chests:', e); }
  }

  getChest(x, y, z, size) {
    const saved = this._chests()[`${x},${y},${z}`];
    return Array.from({ length: size }, (_, i) => saved?.[i] || null);
  }

  setChest(x, y, z, slots) {
    this._chests()[`${x},${y},${z}`] = slots;
    this._saveChests();
  }

  /** Removes a chest and returns what was in it (or undefined). */
  removeChest(x, y, z) {
    const key = `${x},${y},${z}`;
    const slots = this._chests()[key];
    if (slots) { delete this.chests[key]; this._saveChests(); }
    return slots;
  }

  // Solo-play sign texts, { "x,y,z": [lines] }.
  getSigns() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY_SIGNS)) || {}; } catch { return {}; }
  }

  setSign(key, lines) {
    const signs = this.getSigns();
    if (lines?.length) signs[key] = lines; else delete signs[key];
    try { localStorage.setItem(STORAGE_KEY_SIGNS, JSON.stringify(signs)); }
    catch (e) { console.warn('Failed to persist signs:', e); }
  }

  // Solo-play tamed dogs.
  getPets() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY_PETS)) || []; } catch { return []; }
  }

  savePets(pets) {
    try { localStorage.setItem(STORAGE_KEY_PETS, JSON.stringify(pets)); }
    catch (e) { console.warn('Failed to persist dogs:', e); }
  }

  // How many orders each village has had filled.
  getOrders() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY_ORDERS)) || []; } catch { return []; }
  }

  saveOrders(levels) {
    try { localStorage.setItem(STORAGE_KEY_ORDERS, JSON.stringify(levels)); }
    catch (e) { console.warn('Failed to persist village orders:', e); }
  }

  // `persist: false` lets a caller making many edits write them out once.
  saveBlockEdit(wx, wy, wz, blockId, persist = true) {
    const cx = Math.floor(wx / 16);
    const cz = Math.floor(wz / 16);
    const lx = ((wx % 16) + 16) % 16;
    const lz = ((wz % 16) + 16) % 16;

    const chunkKey = `${cx},${cz}`;
    const blockKey = `${lx},${wy},${lz}`;

    if (!this.modifiedBlocks.has(chunkKey)) {
      this.modifiedBlocks.set(chunkKey, new Map());
    }
    this.modifiedBlocks.get(chunkKey).set(blockKey, blockId);

    if (persist) this.persistWorldEdits();
  }

  persistWorldEdits() {
    try {
      const serialized = {};
      for (const [cKey, map] of this.modifiedBlocks.entries()) {
        serialized[cKey] = {};
        for (const [bKey, id] of map.entries()) {
          serialized[cKey][bKey] = id;
        }
      }
      localStorage.setItem(STORAGE_KEY_WORLD, JSON.stringify(serialized));
    } catch (e) {
      console.warn('Failed to persist world edits:', e);
    }
  }

  loadWorldEdits() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_WORLD);
      if (!raw) return;
      const data = JSON.parse(raw);
      for (const cKey in data) {
        const map = new Map();
        for (const bKey in data[cKey]) {
          map.set(bKey, data[cKey][bKey]);
        }
        this.modifiedBlocks.set(cKey, map);
      }
    } catch (e) {
      console.warn('Failed to load world edits:', e);
    }
  }

  applyEditsToChunk(chunk) {
    const chunkKey = `${chunk.cx},${chunk.cz}`;
    if (!this.modifiedBlocks.has(chunkKey)) return;

    const edits = this.modifiedBlocks.get(chunkKey);
    for (const [bKey, blockId] of edits.entries()) {
      const [lx, y, lz] = bKey.split(',').map(Number);
      chunk.setBlock(lx, y, lz, blockId);
    }
  }

  resetWorld() {
    try {
      localStorage.removeItem(STORAGE_KEY_WORLD);
      localStorage.removeItem(STORAGE_KEY_PLAYER);
      localStorage.removeItem(STORAGE_KEY_CHESTS);
      localStorage.removeItem(STORAGE_KEY_SIGNS);
      localStorage.removeItem(STORAGE_KEY_PETS);
      localStorage.removeItem(STORAGE_KEY_ORDERS);
      localStorage.removeItem('voxel_map');
      this.chests = {};
      this.modifiedBlocks.clear();
    } catch (e) {
      console.warn('Failed to reset world:', e);
    }
  }
}

export const storage = new StorageManager();
