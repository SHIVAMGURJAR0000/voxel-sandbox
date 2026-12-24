// Everything about making things: using items on blocks, chests, the recipe
// book, feeding animals, and saving what the player carries. main.js owns the
// game loop and calls in here.
//
// In solo play the world rules (sim.js) run here; in multiplayer the server
// runs them and this class only sends requests and applies what comes back.
import * as THREE from 'three';
import { BLOCK, getBlock, getBlockColor, getDrops, toolNeeded, harvestTier, canonicalId, parkedId, PAINTED_BASE } from './blocks.js';
import { createWeather, stepWeather, setRain } from './weather.js';
import { PET_FOOD, MAX_PETS } from './pets.js';
import { raycastBlocks } from './raycast.js';
import { SignLayer } from './signs.js';
import { cleanSignLines } from './signText.js';
import { Sim } from './sim.js';
import { VillageOrders, orderFor, progressText, villageNear, ORDER_RADIUS } from './orders.js';
import { MACHINES, isContainer, lostContainer, describe, recipeText } from './industry.js';
import { planUse } from './placement.js';
import { canFeed, feed } from './animals.js';
import { Inventory, swapStack } from './inventory.js';
import { howToMake } from './howTo.js';
import { RECIPES, matchRecipe, layout, gridSizeFor, ingredientsOf } from './recipes.js';
import { storage } from './storage.js';
import { audio } from './audio.js';
import { CHUNK_SIZE } from './chunkConsts.js';

const CHEST_SLOTS = 27;
const SYNC_SECONDS = 1;
const AUTOSAVE_SECONDS = 3;
const HIDDEN_FROM_PALETTE = new Set([
  BLOCK.AIR.id, BLOCK.WATER.id, BLOCK.FIRE.id, BLOCK.TNT_PRIMED.id, BLOCK.RAIL_STEEL.id,
  BLOCK.WHEAT_CROP_0.id, BLOCK.WHEAT_CROP_1.id, BLOCK.WHEAT_CROP_2.id, BLOCK.WHEAT_CROP_3.id,
  BLOCK.CARROT_CROP_0.id, BLOCK.CARROT_CROP_1.id, BLOCK.CARROT_CROP_2.id, BLOCK.CARROT_CROP_3.id,
]);

const $ = (id) => document.getElementById(id);

export class Creation {
  constructor(game) {
    this.game = game;
    this.saveInventory = false; // set by the server's welcome
    this.chest = null;          // { x, y, z, slots } while a chest is open
    this.chestPending = false;
    this._syncClock = 0;
    this._saveClock = 0;
    this._lastSent = '';
    this._bookTab = 'recipes';
    this.sim = new Sim({
      getBlock: (x, y, z) => game.world.getBlockAt(x, y, z),
      setBlock: (x, y, z, id) => {
        game.world.setBlockAt(x, y, z, id);
        storage.saveBlockEdit(x, y, z, id, false);
      },
      isLoaded: (x, z) => !!game.world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)),
      getSlots: (x, y, z) => storage.getChest(x, y, z, CHEST_SLOTS),
      setSlots: (x, y, z, slots) => { // null: the container is gone (a wagon moved on)
        if (slots) storage.setChest(x, y, z, slots); else storage.removeChest(x, y, z);
        const open = this.chest;
        if (slots && open && open.x === x && open.y === y && open.z === z) { open.slots = slots.slice(); this.renderChest(); }
      },
    });
    for (const [chunkKey, edits] of storage.modifiedBlocks) {
      const [cx, cz] = chunkKey.split(',').map(Number);
      for (const [blockKey, id] of edits) {
        const [lx, y, lz] = blockKey.split(',').map(Number);
        this.sim.track(cx * CHUNK_SIZE + lx, y, cz * CHUNK_SIZE + lz, id);
      }
    }
    this.weather = createWeather(); // solo play; a room's weather comes from its server
    this.signs = new SignLayer(game.scene, () => game.world);
    for (const [key, lines] of Object.entries(storage.getSigns())) this.signs.set(key, cleanSignLines(lines));
    this.editingSign = null; // [x, y, z] while the sign editor is open
    this._setupUI();
    window.addEventListener('beforeunload', () => this.saveSolo());
  }

  get multiplayer() { return this.game.multiplayer && !!this.game.net; }

  // ---- using and breaking blocks -------------------------------------------

  /** Right click with a block in the crosshair. */
  use(target) {
    const { game } = this;
    const { x, y, z, blockId } = target;
    const sneaking = game.input.keys.has('ShiftLeft') || game.input.keys.has('ShiftRight');
    const held = game.inventory.getSelectedItem();
    const item = held ? getBlock(held.id) : null;

    if (item?.paint !== undefined && this.paint(x, y, z, blockId, item)) return;
    // Shift + right click sends a wagon along the line (plain right click opens it).
    if (sneaking && getBlock(blockId)?.cart) { this.interact(x, y, z); audio.playBlockPlace('Wood'); return; }
    if (!sneaking) {
      if (getBlock(blockId)?.parked) { game.vehicles.board(x, y, z); return; }
      if (blockId === BLOCK.CRAFTING_TABLE.id) { game.toggleInventory(true); return; }
      if (blockId === BLOCK.FURNACE.id) { game.toggleFurnaceModal(); return; }
      if (isContainer(blockId)) { this.openChest(x, y, z); return; }
      if (getBlock(blockId)?.tv) { game.video.use(target); return; }
      if (getBlock(blockId)?.bed) { this.sleep(x, y, z); return; }
      if (getBlock(blockId)?.sign) { this.openSignEditor(x, y, z); return; }
      if (getBlock(blockId)?.interactive) { this.interact(x, y, z); return; }
    }
    if (!item) return;
    if (item.heals || item.camera || item.phone) { this.useHeld(item); return; }

    if (item.isBoneMeal && getBlock(blockId)?.sapling) {
      this.interact(x, y, z);
      if (game.gameMode !== 'creative') this.consumeSelected();
      return;
    }

    if (item.isFireStarter) {
      if (blockId === BLOCK.TNT.id) {
        if (this.multiplayer) game.net.send({ type: 'ignite', x, y, z });
        else { this.sim.ignite(x, y, z); this.flushSim(); }
        return;
      }
      const { prevX, prevY, prevZ } = target;
      if (game.world.getBlockAt(prevX, prevY, prevZ) !== BLOCK.AIR.id) return;
      this.edit(prevX, prevY, prevZ, BLOCK.FIRE.id);
      audio.playBlockPlace('Fire');
      return;
    }

    const mobs = this.multiplayer ? [...(game.mobs.netMobs?.values() || [])] : game.mobs.mobs;
    const plan = planUse(game.world, target, held.id, game.player.yaw, game.player.position, mobs.map((m) => m.position), game.player.pitch);
    if (plan) {
      for (const [ex, ey, ez, id] of plan.edits) this.edit(ex, ey, ez, id);
      audio.playBlockPlace(getBlock(plan.edits[0][3])?.name || 'Stone');
      if (plan.consume && game.gameMode !== 'creative') this.consumeSelected();
      const [sx, sy, sz, placed] = plan.edits[0];
      if (getBlock(placed)?.cart) this.say('Right-click to load it, Shift + right-click to send it along the line.');
      if (getBlock(placed)?.sign) this.openSignEditor(sx, sy, sz);
      return;
    }
    if (item.cart || item.vehicle === 'train') { this.say('Put it on a rail.'); return; }
    if (item.fishingRod) { this.say('Aim at water and right-click to cast.'); return; }
    if (item.isFood) this.eat(item);
  }

  /** A tin of paint on a block or a parked vehicle. True if it took. */
  paint(x, y, z, blockId, item) {
    const def = getBlock(blockId);
    let next = null;
    if (def?.parked) next = parkedId(def.parked.type, def.parked.facing, item.paint);
    else if (def?.paintable) next = PAINTED_BASE + item.paint;
    if (next === null || next === blockId) return false;
    this.edit(x, y, z, next);
    audio.playSplash();
    this.game.particles.burst(new THREE.Vector3(x + 0.5, y + 0.8, z + 0.5), item.color, 12);
    if (this.game.gameMode !== 'creative') this.consumeSelected();
    return true;
  }

  /** Right click with something that works in the hand. */
  useHeld(item) {
    const { game } = this;
    const { player } = game;
    if (item.isFood) this.eat(item);
    else if (item.heals) {
      if (player.health >= player.maxHealth) return;
      player.health = Math.min(player.maxHealth, player.health + item.heals);
      if (game.gameMode !== 'creative') this.consumeSelected();
    } else if (item.camera) game.video.toggleRecording();
    else if (item.phone) {
      const { x, y, z } = player.position;
      this.say(`You are at ${Math.floor(x)}, ${Math.floor(y)}, ${Math.floor(z)}. It is ${game.dayNight.daylight > 0.3 ? 'day' : 'night'}.`);
    }
  }

  eat(item) {
    const { player } = this.game;
    if (player.hunger >= player.maxHunger) return; // not hungry
    this.game.player.eatFood(item.foodValue || 4);
    this.consumeSelected();
  }

  consumeSelected() {
    this.game.inventory.removeItem(this.game.selectedSlot, 1);
    this.game.updateHotbarUI();
  }

  /** One block edit made by this player. */
  edit(x, y, z, id) {
    const { game } = this;
    const before = game.world.getBlockAt(x, y, z);
    game.world.setBlockAt(x, y, z, id);
    const placed = Object.keys(BLOCK).find((k) => BLOCK[k].id === canonicalId(id));
    if (id !== BLOCK.AIR.id && placed) game.guide?.note(`placed:${placed}`);
    game.persistBlockEdit(x, y, z, id);
    game.markAroundDirty(x, z);
    this.afterOwnEdit(x, y, z, before);
    this.forgetSign(x, y, z, before);
  }

  forgetSign(x, y, z, before) {
    if (!getBlock(before)?.sign || getBlock(this.game.world.getBlockAt(x, y, z))?.sign) return;
    const key = `${x},${y},${z}`;
    this.signs.remove(key);
    if (!this.game.multiplayer) storage.setSign(key, null);
  }

  // ---- buckets ---------------------------------------------------------------

  /** Right click holding a bucket: scoops or pours water. True if it did. */
  tryBucket() {
    const { game } = this;
    const held = game.inventory.getSelectedItem();
    const bucket = held && getBlock(held.id)?.bucket;
    if (!bucket) return false;
    const dir = new THREE.Vector3();
    game.camera.getWorldDirection(dir);
    const hit = raycastBlocks(game.world, game.camera.position, dir, 4.5, { water: bucket === 'empty' });
    if (!hit) return false;
    const sneaking = game.input.keys.has('ShiftLeft') || game.input.keys.has('ShiftRight');
    if (!sneaking && getBlock(hit.blockId)?.interactive) return false;
    let filled;
    if (bucket === 'empty') {
      if (hit.blockId !== BLOCK.WATER.id) return false;
      this.edit(hit.x, hit.y, hit.z, BLOCK.AIR.id);
      filled = BLOCK.WATER_BUCKET.id;
    } else {
      const { prevX, prevY, prevZ } = hit;
      if (getBlock(game.world.getBlockAt(prevX, prevY, prevZ))?.replaceable !== true) return false;
      this.edit(prevX, prevY, prevZ, BLOCK.WATER.id);
      filled = BLOCK.BUCKET.id;
    }
    audio.playSplash();
    if (game.gameMode !== 'creative') {
      this.consumeSelected();
      const inv = game.inventory;
      if (!inv.slots[game.selectedSlot]) inv.slots[game.selectedSlot] = { id: filled, count: 1 };
      else inv.addPartial(filled, 1);
      game.updateHotbarUI();
    }
    return true;
  }

  // ---- beds --------------------------------------------------------------------

  say(text) {
    this.game.addNetworkChatMessage('World', text);
  }

  /** Right click on a bed: respawn here from now on, and skip the night. */
  sleep(x, y, z) {
    const { game } = this;
    const near = !this.multiplayer && game.mobs.mobs.some((m) => m.def.hostile
      && Math.hypot(m.position.x - x, m.position.y - y, m.position.z - z) < 8);
    if (near) { this.say('You may not rest now: there are monsters nearby.'); return; }
    game.inventory.bed = [x, y, z];
    this.say('Spawn point set. You will wake up here if you die.');
    if (this.multiplayer) { game.net.send({ type: 'sleep', x, y, z }); this.syncInventory(); return; }
    const t = game.dayNight.t;
    if (t > 0.78 || t < 0.2) { game.dayNight.setTime(0.25); this.say('Good morning!'); }
    else this.say('You can only sleep at night.');
    this.saveSolo();
  }

  /** Everything you carried falls where you died. */
  dropOnDeath() {
    const { game } = this;
    if (game.gameMode !== 'survival') return;
    const at = game.player.position.clone();
    at.y += 0.5;
    let dropped = false;
    const slots = game.inventory.slots;
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i]) continue;
      game.items.spawnDrop(slots[i].id, at, slots[i].count);
      slots[i] = null;
      dropped = true;
    }
    if (!dropped) return;
    game.updateHotbarUI();
    this.say(`Your items are where you died (${Math.floor(at.x)}, ${Math.floor(at.y)}, ${Math.floor(at.z)}). They last 5 minutes.`);
  }

  respawn() {
    const { game } = this;
    const bed = game.inventory.bed;
    if (bed) {
      const [x, y, z] = bed;
      game.world.ensureChunk(...game.world.worldToChunk(x, z));
      if (getBlock(game.world.getBlockAt(x, y, z))?.bed) {
        game.player.respawn({ x: x + 0.5, y: y + 1, z: z + 0.5 });
        return;
      }
      this.say('Your bed is gone, so you start at the world spawn.');
    }
    game.player.respawn();
  }

  // ---- signs -------------------------------------------------------------------

  openSignEditor(x, y, z) {
    this.editingSign = [x, y, z];
    const box = $('signText');
    box.value = this.signs.lines(x, y, z).join('\n');
    $('signModal').classList.remove('hidden');
    document.exitPointerLock();
    this.game.input.keys.clear();
    setTimeout(() => box.focus(), 0);
  }

  closeSignEditor(save) {
    if (!this.editingSign) return;
    const [x, y, z] = this.editingSign;
    this.editingSign = null;
    $('signModal').classList.add('hidden');
    if (save && getBlock(this.game.world.getBlockAt(x, y, z))?.sign) {
      const lines = cleanSignLines($('signText').value);
      const key = `${x},${y},${z}`;
      if (this.multiplayer) this.game.net.send({ type: 'signText', x, y, z, lines });
      else {
        this.signs.set(key, lines);
        storage.setSign(key, lines);
      }
    }
    $('signText').blur();
    this.game.renderer.domElement.requestPointerLock();
  }

  /** Solo play: let the world rules react to an edit the player just made. */
  afterOwnEdit(x, y, z, before) {
    if (this.multiplayer) return; // the server does this
    const id = this.game.world.getBlockAt(x, y, z);
    if (lostContainer(before, id)) this.spillSoloChest(x, y, z);
    this.sim.afterChange(x, y, z, before);
    this.flushSim();
  }

  interact(x, y, z) {
    if (this.multiplayer) { this.game.net.send({ type: 'interact', x, y, z }); return; }
    if (this.sim.interact(x, y, z)) this.flushSim();
  }

  // Applies what the solo simulation did.
  flushSim() {
    const { changes, drops, explosions } = this.sim.flush();
    if (changes.length) storage.persistWorldEdits();
    for (const [x, y, z, , old] of changes) this.forgetSign(x, y, z, old);
    for (const [x, y, z, id, old] of changes) {
      if (lostContainer(old, id)) this.spillSoloChest(x, y, z);
    }
    this.showChanges(changes);
    for (const d of drops) this.spawnDrops(d);
    for (const [x, y, z] of explosions) this.explosion(x, y, z);
  }

  // Remesh, neighbouring physics and sound for blocks changed by the rules.
  showChanges(changes) {
    for (const [x, , z] of changes) this.game.markAroundDirty(x, z);
    const door = changes.find(([, , , id, old]) => getBlock(id)?.door && getBlock(old)?.door);
    if (door) audio.playBlockPlace('Wood');
  }

  spawnDrops({ x, y, z, items }) {
    if (this.game.gameMode === 'creative') return;
    const pos = new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5);
    for (const { id, count } of items) this.game.items.spawnDrop(id, pos, count);
  }

  explosion(x, y, z) {
    const { game } = this;
    const centre = new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5);
    for (let i = 0; i < 6; i++) {
      const at = centre.clone().add(new THREE.Vector3(Math.random() * 4 - 2, Math.random() * 3 - 1, Math.random() * 4 - 2));
      game.particles.burst(at, i % 2 ? 0xffaa33 : 0x777777, 24);
    }
    audio.playBlockBreak('Stone');
    audio.playGunshot();
    const away = game.player.position.clone().sub(centre);
    const dist = away.length();
    if (dist < 6 && game.gameMode !== 'creative') game.player.takeDamage(Math.max(0, Math.round(16 - dist * 2.5)), 'explosion');
    if (!this.multiplayer) {
      for (const mob of game.mobs.mobs) {
        const d = mob.position.distanceTo(centre);
        if (d < 5) mob.takeDamage(14 - d * 2.5, centre);
      }
    }
  }

  // ---- animals ---------------------------------------------------------------

  /** Right click on an animal while holding its food. True if it was fed. */
  tryFeed() {
    const { game } = this;
    if (this.tryPet()) return true;
    const held = game.inventory.getSelectedItem();
    if (!held || !getBlock(held.id)) return false;
    const dir = new THREE.Vector3();
    game.camera.getWorldDirection(dir);
    const origin = game.camera.position;
    if (this.multiplayer) {
      const hit = game.raycastNetworkedMobs(origin, dir, 4);
      // The server knows who is hungry; it answers with 'fed' when it takes the food.
      if (!hit || !canFeed({ type: hit.mob.type }, held.id)) return false;
      game.net.send({ type: 'feedMob', mobId: hit.id, itemId: held.id });
      return true;
    }
    const hit = game.mobs.raycastLocal(origin, dir, 4, (m) => canFeed(m, held.id));
    if (!hit) return false;
    feed(hit.mob);
    this.hearts(hit.mob.position);
    if (game.gameMode !== 'creative') this.consumeSelected();
    return true;
  }

  /** Right click on a dog: tame a wild one with meat, or tell yours to sit or come. */
  tryPet() {
    const { game } = this;
    const dir = new THREE.Vector3();
    game.camera.getWorldDirection(dir);
    const origin = game.camera.position;
    const held = game.inventory.getSelectedItem();
    const meat = held && PET_FOOD.includes(held.id);
    let mob = null;
    if (this.multiplayer) {
      const hit = game.raycastNetworkedMobs(origin, dir, 4);
      if (hit?.mob.def.pet) mob = hit.mob;
    } else mob = game.mobs.raycastLocal(origin, dir, 4, (m) => m.def.pet)?.mob || null;
    if (!mob) return false;
    if (mob.tamed && !mob.mine) return false;
    if (!mob.tamed) {
      if (!meat) { this.say('A wild dog. Offer it some meat (right-click with meat in hand).'); return true; }
      if (this.multiplayer) { game.net.send({ type: 'feedMob', mobId: mob.netId, itemId: held.id }); return true; }
      if (game.mobs.mobs.filter((m) => m.mine).length >= MAX_PETS) { this.say(`You can have ${MAX_PETS} dogs.`); return true; }
      mob.setTame(true, false);
      mob.kept = true;
      this.hearts(mob.position);
      if (game.gameMode !== 'creative') this.consumeSelected();
      this.say('The dog is yours now. It follows you and fights monsters. Right-click it to make it sit.');
      this.saveSolo();
      return true;
    }
    if (this.multiplayer) { game.net.send({ type: 'petSit', mobId: mob.netId }); return true; }
    mob.setTame(true, !mob.sitting);
    this.say(mob.sitting ? 'Your dog sits and waits.' : 'Your dog is following you.');
    this.saveSolo();
    return true;
  }

  hearts(position) {
    this.game.particles.burst(position.clone().add(new THREE.Vector3(0, 1.6, 0)), 0xff5588, 14);
    audio.playPickup();
  }

  // ---- messages from the server ------------------------------------------------

  /** Is it raining where this session is played? */
  get raining() { return this.multiplayer ? this.roomRain : this.weather.raining; }

  toggleRain() {
    if (this.multiplayer) { this.say('The weather of a room is decided by its server.'); return; }
    setRain(this.weather, !this.weather.raining);
    this.say(this.weather.raining ? 'It started to rain.' : 'The rain stopped.');
  }

  onWelcome(welcome) {
    this.roomRain = !!welcome.raining;
    this.roomOrders = welcome.orders || null;
    this.saveInventory = !!welcome.saveInventory;
    this.chestPending = false; // a swap sent on an earlier connection gets no answer
    // The room's signs replace whatever solo play had written.
    this.signs.clear();
    for (const [key, lines] of welcome.signs || []) this.signs.set(key, cleanSignLines(lines));
    if (this.saveInventory) {
      // Saved rooms: what you carry belongs to your account on the server.
      if (welcome.inventory) this.game.inventory.deserialize(welcome.inventory);
      else this.game.inventory.initDefaultStarterItems();
      this.game.selectedSlot = this.game.inventory.selectedSlot;
      this.game.updateHotbarUI();
      this._lastSent = '';
    }
  }

  onMessage(msg) {
    const { game } = this;
    switch (msg.type) {
      case 'blocks': {
        const applied = [];
        for (const [x, y, z, id] of msg.changes) {
          game.recordPendingEdit(x, y, z, id);
          const [cx, cz] = game.world.worldToChunk(x, z);
          if (!game.world.getChunk(cx, cz)) continue;
          const old = game.world.getBlockAt(x, y, z);
          if (old === id) continue;
          game.world.setBlockAt(x, y, z, id);
          applied.push([x, y, z, id, old]);
          this.forgetSign(x, y, z, old);
        }
        this.showChanges(applied);
        break;
      }
      case 'drops': this.spawnDrops(msg); break;
      case 'sign': this.signs.set(`${msg.x},${msg.y},${msg.z}`, cleanSignLines(msg.lines)); break;
      case 'explosion': this.explosion(msg.x, msg.y, msg.z); break;
      case 'chestData':
        if (this.chest && msg.x === this.chest.x && msg.y === this.chest.y && msg.z === this.chest.z) {
          this.chest.slots = msg.slots;
          this.renderChest();
        }
        break;
      case 'chestSwapped': {
        this.chestPending = false;
        const inv = game.inventory;
        if (msg.held) {
          if (!inv.heldItem) inv.heldItem = msg.held;
          else inv.addPartial(msg.held.id, msg.held.count);
        }
        if (this.chest && msg.slots) this.chest.slots = msg.slots;
        if (!this.chest) { inv.stowLooseItems(); game.updateHotbarUI(); }
        this.renderChest();
        this.syncInventory();
        break;
      }
      case 'chestClosed':
        if (this.chest && msg.x === this.chest.x && msg.y === this.chest.y && msg.z === this.chest.z) this.closeChest();
        break;
      case 'fed': if (game.gameMode !== 'creative') {
        const slot = game.inventory.slots.findIndex((s) => s?.id === msg.itemId);
        if (slot >= 0) game.inventory.removeItem(slot, 1);
        game.updateHotbarUI();
      } break;
      case 'mobLove': { const mob = game.mobs.netMobs.get(msg.id); if (mob) this.hearts(mob.position); break; }
      case 'mobGrow': game.mobs.netGrow(msg.id); break;
      case 'weather': this.roomRain = !!msg.raining; break;
      case 'orders': this.roomOrders = { levels: msg.levels, have: msg.have }; break;
      case 'mobTame': {
        const mob = game.mobs.netMobs.get(msg.id);
        if (!mob) break;
        if (!mob.tamed) this.hearts(mob.position);
        else if (msg.mine && mob.sitting !== !!msg.sitting) this.say(msg.sitting ? 'Your dog sits and waits.' : 'Your dog is following you.');
        mob.setTame(!!msg.mine, !!msg.sitting);
        break;
      }
    }
  }

  // ---- saving what you carry ---------------------------------------------------

  // The inventory as it would be with everything on the cursor, the crafting
  // grid and the furnace put away, so none of it can be lost.
  snapshot() {
    const inv = this.game.inventory;
    const copy = new Inventory();
    copy.deserialize(JSON.parse(JSON.stringify(inv.serialize())));
    copy.heldItem = inv.heldItem && { ...inv.heldItem };
    copy.crafting2x2 = inv.crafting2x2.map((s) => s && { ...s });
    copy.crafting3x3 = inv.crafting3x3.map((s) => s && { ...s });
    copy.stowLooseItems();
    const f = this.game.furnace;
    for (const s of [f.inputSlot, f.fuelSlot, f.outputSlot]) if (s) copy.addPartial(s.id, s.count);
    if (this.game.vehicles?.active) copy.addPartial(this.game.vehicles.active.item, 1);
    return copy.serialize();
  }

  syncInventory() {
    if (!this.multiplayer || !this.saveInventory || this.game.arcadeMode || this.chestPending) return;
    const inventory = this.snapshot();
    const text = JSON.stringify(inventory);
    if (text === this._lastSent) return;
    this._lastSent = text;
    this.game.net.send({ type: 'inventory', inventory });
  }

  saveSolo() {
    const { game } = this;
    if (game.multiplayer || game.arcadeMode || !game._playing || game._noAutosave || game.player.isDead) return;
    const data = this.snapshot();
    const ride = game.vehicles?.active;
    const who = ride ? { ...game.player, position: ride.ground } : game.player;
    storage.savePlayerState(who, { serialize: () => data }, game.gameMode, 1337, game.villagerReputation);
    storage.savePets(game.mobs.savedPets());
  }

  update(dt) {
    const { game } = this;
    if (!game.multiplayer && !game.arcadeMode) {
      if (game._playing && stepWeather(this.weather, dt)) this.say(this.weather.raining ? 'It started to rain.' : 'The rain stopped.');
      this.sim.raining = this.weather.raining;
      const feet = [game.player.position, ...game.mobs.mobs.map((m) => m.position)];
      this.sim.tick(dt, feet);
      this._stepOrders(dt);
      this.flushSim();
    }
    this._syncClock += dt;
    if (this._syncClock >= SYNC_SECONDS) { this._syncClock = 0; this.syncInventory(); }
    this._saveClock += dt;
    if (this._saveClock >= AUTOSAVE_SECONDS) { this._saveClock = 0; this.saveSolo(); }
    this._drawCursor();
    this.renderStatus();
    this._renderOrderCard();
    this.signs.update(dt);
  }

  // ---- village orders ----------------------------------------------------------

  _stepOrders(dt) {
    const { villages } = this.game;
    if (!villages || !this.game._playing) return;
    this.orders ||= new VillageOrders(villages, storage.getOrders());
    const filled = this.orders.step(dt, this.sim);
    if (!filled.length) return;
    storage.saveOrders(this.orders.levels);
    for (const f of filled) this.say(`Village ${f.village + 1}: ${f.done}. Your reward is in the depot.`);
    audio.playPickup();
  }

  /** What has been filled and delivered, from the room's server or from here. */
  get orderState() {
    return this.multiplayer ? this.roomOrders : this.orders;
  }

  _renderOrderCard() {
    const card = $('orderCard');
    const { game } = this;
    const state = this.orderState;
    const p = game.player.position;
    const near = state && game.villages && game._playing && !game.arcadeMode ? villageNear(game.villages, p.x, p.z, 60) : -1;
    const text = near < 0 ? '' : `Village ${near + 1} needs: ${orderFor(state.levels[near]).name}\n${progressText(state.levels[near], state.have[near])}`;
    if (text === this._orderText) return;
    this._orderText = text;
    card.classList.toggle('hidden', !text);
    const [title = '', needs = ''] = text.split('\n');
    card.querySelector('.order-title').textContent = title;
    card.querySelector('.order-needs').textContent = needs;
  }

  // What the open depot is collecting.
  _depotLines(x, z) {
    const state = this.orderState;
    const near = state && this.game.villages ? villageNear(this.game.villages, x, z, ORDER_RADIUS) : -1;
    if (near < 0) return ['No village is close enough: set a depot down near a village well.'];
    return [`Village ${near + 1} needs: ${orderFor(state.levels[near]).name}. In the depot: ${progressText(state.levels[near], state.have[near])}`];
  }

  // ---- chests ------------------------------------------------------------------

  openChest(x, y, z) {
    if (this.game.world.getBlockAt(x, y, z) === BLOCK.CHEST.id) {
      const lid = getBlock(this.game.world.getBlockAt(x, y + 1, z));
      if (lid?.solid && !lid.transparent && !lid.shape) return; // no room to lift the lid
    }
    const slots = this.multiplayer ? new Array(CHEST_SLOTS).fill(null) : storage.getChest(x, y, z, CHEST_SLOTS);
    this.chest = { x, y, z, slots };
    if (this.multiplayer) this.game.net.send({ type: 'chestOpen', x, y, z });
    $('chestModal').classList.remove('hidden');
    document.exitPointerLock();
    audio.playBlockPlace('Wood');
    this.renderChest();
  }

  closeChest() {
    if (!this.chest) return;
    this.chest = null;
    $('chestModal').classList.add('hidden');
    if (this.multiplayer) this.game.net.send({ type: 'chestClose' });
    this.game.inventory.stowLooseItems();
    this.game.updateHotbarUI();
    this.syncInventory();
    this.game.renderer.domElement.requestPointerLock();
  }

  spillSoloChest(x, y, z) {
    const items = storage.removeChest(x, y, z)?.filter(Boolean) || [];
    if (this.chest && this.chest.x === x && this.chest.y === y && this.chest.z === z) this.closeChest();
    if (items.length) this.spawnDrops({ x, y, z, items });
  }

  _chestClick(index, rightClick) {
    if (this.chestPending || !this.chest) return;
    const inv = this.game.inventory;
    let item = inv.heldItem;
    const slot = this.chest.slots[index];
    // Right click puts down a single item.
    let keep = null;
    if (rightClick && item && (!slot || slot.id === item.id) && (slot?.count || 0) < 64) {
      keep = item.count > 1 ? { id: item.id, count: item.count - 1 } : null;
      item = { id: item.id, count: 1 };
    }
    if (this.multiplayer) {
      const { x, y, z } = this.chest;
      inv.heldItem = keep;
      this.game.net.send({ type: 'chestSwap', x, y, z, slot: index, item });
      // Tell the server what left the inventory before it can be saved twice.
      this.syncInventory();
      this.chestPending = true;
    } else {
      const result = swapStack(slot, item);
      this.chest.slots[index] = result.slot;
      inv.heldItem = keep || result.held;
      storage.setChest(this.chest.x, this.chest.y, this.chest.z, this.chest.slots);
    }
    this.renderChest();
  }

  // What the open container is and, for a machine, what it is waiting for.
  renderStatus() {
    if (!this.chest) return;
    const { x, y, z, slots } = this.chest;
    const world = this.game.world;
    const title = getBlock(world.getBlockAt(x, y, z))?.name || 'Chest';
    const [first = '', ...rest] = world.getBlockAt(x, y, z) === BLOCK.DEPOT.id
      ? this._depotLines(x, z)
      : describe((a, b, c) => world.getBlockAt(a, b, c), x, y, z, slots);
    const text = [title, first, ...rest].join('\n');
    if (text === this._status) return;
    this._status = text;
    $('chestTitle').textContent = title;
    $('chestStatus').textContent = first;
    $('chestRecipes').textContent = rest.join('\n');
  }

  renderChest() {
    if (!this.chest) return;
    this.renderStatus();
    const grid = $('chestGrid');
    grid.innerHTML = '';
    this.chest.slots.forEach((item, i) => {
      const el = this.slotElement(item);
      this.onSlotClicks(el, (right) => this._chestClick(i, right));
      grid.appendChild(el);
    });
    for (const [id, from, to] of [['chestStorageGrid', 9, 36], ['chestHotbarGrid', 0, 9]]) {
      const box = $(id);
      box.innerHTML = '';
      for (let i = from; i < to; i++) {
        const el = this.slotElement(this.game.inventory.slots[i]);
        this.onSlotClicks(el, (right) => {
          if (this.chestPending) return;
          this.clickSlot(this.game.inventory.slots, i, right);
          this.game.updateHotbarUI();
          this.renderChest();
        });
        box.appendChild(el);
      }
    }
  }

  // ---- slots -------------------------------------------------------------------

  /**
   * The usual two clicks on a slot of `list`: left moves or merges whole
   * stacks, right picks up half or puts down one.
   */
  clickSlot(list, index, rightClick) {
    const inv = this.game.inventory;
    const slot = list[index];
    const held = inv.heldItem;
    if (!rightClick) {
      const result = swapStack(slot, held);
      list[index] = result.slot;
      inv.heldItem = result.held;
    } else if (!held) {
      if (!slot) return;
      const take = Math.ceil(slot.count / 2);
      inv.heldItem = { id: slot.id, count: take };
      list[index] = slot.count > take ? { id: slot.id, count: slot.count - take } : null;
    } else if (!slot || (slot.id === held.id && slot.count < 64)) {
      list[index] = { id: held.id, count: (slot?.count || 0) + 1 };
      inv.heldItem = held.count > 1 ? { id: held.id, count: held.count - 1 } : null;
    }
  }

  onSlotClicks(el, handler) {
    el.addEventListener('click', () => handler(false));
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); handler(true); });
  }

  slotElement(item, extraClass = '') {
    const el = document.createElement('div');
    el.className = `item-slot ${extraClass}`;
    if (item) {
      el.appendChild(this.icon(item.id, item.count));
      el.title = getBlock(item.id)?.name || '';
    }
    return el;
  }

  icon(id, count = 1) {
    const b = getBlock(id);
    const icon = document.createElement('div');
    icon.className = 'block-icon';
    this.game._paintHotbarIcon(icon, b?.tiles?.top || b?.tiles?.side || 'stone', b);
    if (count > 1) {
      const n = document.createElement('span');
      n.className = 'item-count';
      n.textContent = count;
      icon.appendChild(n);
    }
    return icon;
  }

  // The stack you are holding follows the mouse.
  _drawCursor() {
    const el = $('cursorItem');
    const held = this.game.inventory.heldItem;
    const open = this.game.inventory.isOpen || this.chest || !$('furnaceModal').classList.contains('hidden');
    const show = open && held ? `${held.id}:${held.count}` : '';
    if (el.dataset.show === show) return;
    el.dataset.show = show;
    el.innerHTML = '';
    if (show) el.appendChild(this.icon(held.id, held.count));
  }

  // ---- recipe book -------------------------------------------------------------

  _setupUI() {
    const cursor = $('cursorItem');
    document.addEventListener('mousemove', (e) => {
      cursor.style.transform = `translate(${e.clientX - 16}px, ${e.clientY - 16}px)`;
    });
    $('closeChestBtn').addEventListener('click', () => this.closeChest());
    $('signDoneBtn').addEventListener('click', () => this.closeSignEditor(true));
    $('signText').addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.code === 'Escape') this.closeSignEditor(false);
      else if (e.code === 'Enter' && (e.ctrlKey || e.target.value.split('\n').length >= 4)) {
        e.preventDefault();
        this.closeSignEditor(true);
      }
    });
    $('bookSearch').addEventListener('input', () => { this._howTo = null; this.renderBook(); });
    $('bookTabRecipes').addEventListener('click', () => { this._howTo = null; this._bookTab = 'recipes'; this.renderBook(); });
    $('bookTabAll').addEventListener('click', () => { this._howTo = null; this._bookTab = 'all'; this.renderBook(); });
  }

  // Items available for crafting: the slots plus whatever is already on the grid.
  _available() {
    const inv = this.game.inventory;
    const have = new Map();
    for (const s of [...inv.slots, ...inv.crafting2x2, ...inv.crafting3x3]) {
      if (s) have.set(s.id, (have.get(s.id) || 0) + s.count);
    }
    return have;
  }

  renderBook() {
    const creative = this.game.gameMode === 'creative';
    if (!creative) this._bookTab = 'recipes';
    $('bookTabAll').classList.toggle('hidden', !creative);
    $('bookTabRecipes').classList.toggle('active', this._bookTab === 'recipes');
    $('bookTabAll').classList.toggle('active', this._bookTab === 'all');
    const list = $('bookList');
    const scroll = list.scrollTop;
    list.innerHTML = '';
    if (this._howTo) { this._renderHowTo(list, this._howTo); return; }
    const query = $('bookSearch').value.trim().toLowerCase();
    const matches = (id) => getBlock(id).name.toLowerCase().includes(query);
    if (this._bookTab === 'all') this._renderPalette(list, matches);
    else this._renderRecipes(list, matches);
    list.scrollTop = scroll;
  }

  _renderPalette(list, matches) {
    const ids = Object.values(BLOCK).map((b) => b.id)
      .filter((id) => canonicalId(id) === id && !HIDDEN_FROM_PALETTE.has(id) && matches(id));
    const grid = document.createElement('div');
    grid.className = 'palette';
    for (const id of ids) {
      const def = getBlock(id);
      const el = this.slotElement({ id, count: 1 });
      el.addEventListener('click', () => {
        const single = def.isTool || def.isWeapon || def.isArmor || def.isHoe || def.isGun || def.isFireStarter || def.bucket || def.bed
          || def.vehicle || def.camera || def.phone || def.fishingRod;
        this.game.inventory.addPartial(id, single ? 1 : 64);
        this.game.updateHotbarUI();
        this.game.renderInventoryModal();
      });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.showHowTo(id); });
      el.title += ' (right-click: how to make it)';
      grid.appendChild(el);
    }
    list.appendChild(grid);
  }

  _renderRecipes(list, matches) {
    const have = this._available();
    const size = this.game.inventory.isCraftingTableOpen ? 3 : 2;
    const rows = RECIPES.filter((r) => matches(r.out)).map((recipe) => {
      const enough = [...ingredientsOf(recipe)].every(([id, n]) => (have.get(id) || 0) >= n);
      return { recipe, enough, fits: gridSizeFor(recipe) <= size };
    });
    rows.sort((a, b) => Number(b.enough && b.fits) - Number(a.enough && a.fits) || Number(b.enough) - Number(a.enough));
    for (const { recipe, enough, fits } of rows) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `recipe${enough && fits ? ' ready' : ''}${enough ? '' : ' missing'}`;
      row.appendChild(this.icon(recipe.out, recipe.count));
      const text = document.createElement('div');
      text.className = 'recipe-text';
      const name = document.createElement('div');
      name.className = 'recipe-name';
      name.textContent = getBlock(recipe.out).name;
      const needs = document.createElement('div');
      needs.className = 'recipe-needs';
      needs.textContent = [...ingredientsOf(recipe)].map(([id, n]) => `${n} ${getBlock(id).name}`).join(' + ')
        + (fits ? '' : ' · needs Crafting Table');
      text.append(name, needs);
      row.appendChild(text);
      row.appendChild(this._howButton(recipe.out));
      row.addEventListener('click', () => this.fillRecipe(recipe));
      list.appendChild(row);
    }
    this._renderProcesses(list, matches);
  }

  // What the machines turn into what: to read, not to click.
  _renderProcesses(list, matches) {
    for (const machine of Object.values(MACHINES)) {
      for (const recipe of machine.recipes) {
        if (!matches(recipe.out[0].id)) continue;
        const row = document.createElement('div');
        row.className = 'recipe process';
        row.appendChild(this.icon(recipe.out[0].id, recipe.out[0].n));
        const text = document.createElement('div');
        text.className = 'recipe-text';
        const name = document.createElement('div');
        name.className = 'recipe-name';
        name.textContent = `${getBlock(recipe.out[0].id).name} · in the ${machine.name}`;
        const needs = document.createElement('div');
        needs.className = 'recipe-needs';
        needs.textContent = recipeText(recipe);
        text.append(name, needs);
        row.appendChild(text);
        row.appendChild(this._howButton(recipe.out[0].id));
        list.appendChild(row);
      }
    }
  }

  showHowTo(id) {
    this._howTo = id;
    $('bookList').scrollTop = 0;
    this.renderBook();
  }

  _howButton(id) {
    const button = document.createElement('span');
    button.className = 'recipe-how';
    button.textContent = '?';
    button.title = 'How do I make it, from the start?';
    button.addEventListener('click', (e) => { e.stopPropagation(); this.showHowTo(id); });
    return button;
  }

  // Raw material first, then every step in order.
  _renderHowTo(list, target) {
    const name = (id) => getBlock(id).name;
    const line = (className, text) => {
      const el = document.createElement('div');
      el.className = className;
      el.textContent = text;
      list.appendChild(el);
      return el;
    };
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'how-back';
    back.textContent = '← Back';
    back.addEventListener('click', () => { this._howTo = null; this.renderBook(); });
    list.appendChild(back);
    line('how-title', `How to make: ${name(target)}`);
    const plan = howToMake(target);
    if (!plan) { line('how-line', 'This one is found in the world.'); return; }
    line('how-head', '1. Collect');
    for (const r of plan.raw) line('how-line', `${r.n} × ${name(r.id)} (${r.hint})`);
    if (plan.stations.length) {
      line('how-head', '2. You need');
      for (const id of plan.stations) {
        const el = line('how-line how-link', name(id));
        el.title = 'How to make this';
        el.addEventListener('click', () => this.showHowTo(id));
      }
      line('how-note', 'Machines need power next to them. A furnace needs fuel.');
    }
    if (plan.steps.length) line('how-head', `${plan.stations.length ? 3 : 2}. Make, in this order`);
    plan.steps.forEach((s, i) => {
      line('how-line', `${i + 1}) ${s.where}: ${s.inputs.map((p) => `${p.n} ${name(p.id)}`).join(' + ')} → ${s.n} ${name(s.id)}`);
    });
  }

  /** Lays a recipe out on the crafting grid from the inventory. */
  fillRecipe(recipe) {
    const inv = this.game.inventory;
    const size = inv.isCraftingTableOpen ? 3 : 2;
    if (gridSizeFor(recipe) > size) return;
    const grid = size === 3 ? inv.crafting3x3 : inv.crafting2x2;
    // Clicking the same recipe again adds one more set.
    if (matchRecipe(grid, size) !== recipe) inv.stowLooseItems();
    const cells = layout(recipe, size);
    const need = ingredientsOf(recipe);
    const enough = [...need].every(([id, n]) => inv.countItem(id) >= n);
    const room = cells.every(({ index }) => !grid[index] || grid[index].count < 64);
    if (enough && room) {
      for (const { index, id } of cells) {
        inv.removeItemById(id, 1);
        grid[index] = { id, count: (grid[index]?.count || 0) + 1 };
      }
    }
    inv.checkCrafting();
    this.game.updateHotbarUI();
    this.game.renderInventoryModal();
  }

  /** Shift-click on the result: craft as many as the grid allows, straight into the inventory. */
  craftAll() {
    const inv = this.game.inventory;
    while (inv.craftResult) {
      const { id, count } = inv.craftResult;
      const before = inv.heldItem;
      inv.heldItem = null;
      inv.takeCraftingResult();
      const left = inv.addPartial(id, count);
      inv.heldItem = before;
      if (left) break;
    }
  }

  /** Items dropped by breaking a block with `id` at `pos`. */
  dropBlock(id, pos, placed = false) {
    if (this.game.gameMode === 'creative') return;
    // What somebody put down comes back as it was, whatever you break it with.
    if (placed && harvestTier(id)) { this.game.items.spawnDrop(canonicalId(id), pos, 1); return; }
    const needs = toolNeeded(id, this.game.inventory.getSelectedItem()?.id);
    if (needs) { this.say(`You need a ${needs} to collect this.`); return; }
    for (const d of getDrops(id)) this.game.items.spawnDrop(d.id, pos, d.count);
  }

  /** Effects for a block this player just broke. */
  brokenEffects(id, pos) {
    audio.playBlockBreak(getBlock(id)?.name || 'Stone');
    this.game.particles.burst(pos, getBlockColor(id, 'top'), 14);
  }
}
