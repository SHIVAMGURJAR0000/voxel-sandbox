// One system for everything you can sit in. A vehicle is a list of parts, and
// the parts decide what it can do, the way they do outside the game:
//   wheels  roll on the ground, climb no more than a slab, cannot turn standing still
//   hull    floats and moves on water, and barely drags on land
//   rotor   goes straight up and hovers
//   wings   need speed along a runway to lift, and stall without it
//   motor   runs on batteries;  pedals and oars run on your food
//   rails   follows the track, steering only picks the way at a fork
//   steam   runs on coal
// Parked ones are blocks, so saving and multiplayer already handle them.
import * as THREE from 'three';
import { BLOCK, getBlock, isWater, parkedId, nextRail } from './blocks.js';
import { facingFromYaw } from './placement.js';
import { buildVehicle } from './vehicleModels.js';
import { GRAVITY } from './world.js';
import { storage } from './storage.js';
import { CHUNK_SIZE } from './chunkConsts.js';

export const VEHICLES = {
  bicycle: { parts: ['wheels', 'pedals'], top: 8, accel: 4, turn: 2.6, width: 0.6, height: 1.8, camera: 5 },
  scooter: { parts: ['wheels', 'motor'], top: 11, accel: 5, turn: 2.6, width: 0.6, height: 1.8, camera: 5 },
  car: { parts: ['wheels', 'motor'], top: 18, accel: 6, turn: 1.8, width: 1.4, height: 1.8, camera: 7 },
  boat: { parts: ['hull', 'oars'], top: 6, accel: 3, turn: 1.6, width: 1.3, height: 1.8, camera: 6 },
  helicopter: { parts: ['rotor', 'motor'], top: 14, width: 1.4, height: 2.4, camera: 8 },
  plane: { parts: ['wheels', 'wings', 'motor'], top: 20, accel: 5, turn: 1.2, takeoff: 11, width: 1.4, height: 1.8, camera: 9 },
  train: { parts: ['rails', 'steam'], top: 10, accel: 3, width: 0.8, height: 1.8, camera: 8 },
};

const STEP_HEIGHT = 0.6;
const BATTERY_SECONDS = 60;
const COAL_SECONDS = 30;
const CEILING = 110;
const CRASH_SPEED = 9;

const yawOfFacing = (facing) => -facing * Math.PI / 2;
const approach = (from, to, step) => (from < to ? Math.min(to, from + step) : Math.max(to, from - step));

export class Vehicles {
  constructor(game) {
    this.game = game;
    this.active = null;       // the ride, while someone is in the seat
    this.charge = 0;          // seconds of motor left in the current battery
    this.steam = 0;           // seconds of fire left from the last coal
    this.parked = new Map();  // "x,y,z" -> model
    this._scan = 0;
    this._at = new THREE.Vector3();
    this._back = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  toggleView() { if (this.active) this.active.firstPerson = !this.active.firstPerson; }

  _water(x, y, z) { return isWater(this.game.world.getBlockAt(Math.floor(x), Math.floor(y), Math.floor(z))); }

  // ---- parked ones -----------------------------------------------------------

  /** Draws a model wherever a parked vehicle block is. */
  updateParked(dt) {
    this._scan -= dt;
    if (this._scan > 0) return;
    this._scan = 0.5;
    const { game } = this;
    const seen = new Set();
    // They are never part of the terrain, so only edited cells need a look.
    const source = game.multiplayer ? game.pendingEdits : storage.modifiedBlocks;
    for (const [chunkKey, edits] of source) {
      const [cx, cz] = chunkKey.split(',').map(Number);
      for (const [blockKey, id] of edits) {
        const parked = getBlock(id)?.parked;
        if (!parked) continue;
        const [lx, y, lz] = blockKey.split(',').map(Number);
        const x = cx * CHUNK_SIZE + lx, z = cz * CHUNK_SIZE + lz;
        if (game.world.getBlockAt(x, y, z) !== id) continue;
        const key = `${x},${y},${z},${id}`; // the id says which colour it is
        seen.add(key);
        let model = this.parked.get(key);
        if (!model) {
          model = buildVehicle(parked.type, parked.paint);
          game.scene.add(model.group);
          this.parked.set(key, model);
        }
        // A boat left on the water sits down into it.
        model.group.position.set(x + 0.5, this._water(x, y - 1, z) ? y - 0.35 : y, z + 0.5);
        model.group.rotation.y = yawOfFacing(parked.facing);
      }
    }
    for (const [key, model] of this.parked) {
      if (seen.has(key)) continue;
      this._remove(model);
      this.parked.delete(key);
    }
  }

  _remove(model) {
    this.game.scene.remove(model.group);
    model.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }

  // ---- getting in and out -----------------------------------------------------

  board(x, y, z) {
    const { game } = this;
    const { player, creation } = game;
    const id = game.world.getBlockAt(x, y, z);
    const parked = getBlock(id)?.parked;
    if (this.active || !parked) return false;
    const def = VEHICLES[parked.type];
    // A train leaves its rail behind.
    creation.edit(x, y, z, parked.type === 'train' ? BLOCK.RAIL.id : BLOCK.AIR.id);
    const size = { width: player.width, height: player.height };
    player.width = def.width;
    player.height = def.height;
    if (player.collidesAt(x + 0.5, y, z + 0.5)) {
      Object.assign(player, size);
      creation.edit(x, y, z, id);
      creation.say('Not enough room here: clear the blocks around it.');
      return false;
    }
    player.position.set(x + 0.5, y, z + 0.5);
    player.velocity.set(0, 0, 0);
    player.yaw = yawOfFacing(parked.facing);
    player.pitch = -0.25;
    player.flying = false;
    const model = buildVehicle(parked.type, parked.paint);
    model.rider.visible = true;
    game.scene.add(model.group);
    this.active = {
      type: parked.type, item: parked.item, def, model, size,
      has: (part) => def.parts.includes(part),
      heading: player.yaw, speed: 0, spin: 0, velocity: new THREE.Vector3(),
      onGround: true, afloat: false, fallFrom: y, ground: player.position.clone(),
      firstPerson: false, empty: false, paint: parked.paint ?? null,
    };
    if (parked.type === 'train') this.active.rail = { x, y, z, dir: parked.facing, t: 0, back: false };
    this._scan = 0;
    game.guide?.note('ride');
    const controls = def.parts.includes('rails') ? 'W to go, S to brake and back up, hold A or D to take a fork'
      : def.parts.includes('rotor') ? 'Space up, Shift down, W A S D to fly, mouse turns'
      : def.parts.includes('wings') ? 'W to speed up, A D to turn, Space to take off, Shift to come down'
        : 'W to go, S to brake and reverse, A D to steer';
    creation.say(`${getBlock(parked.item).name}: ${controls}. V changes view, right-click to get out.`);
    return true;
  }

  exit() {
    const { game } = this;
    const { player, creation } = game;
    const ride = this.active;
    if (!ride) return false;
    if (!ride.onGround && !ride.afloat) { creation.say('Land before you get out.'); return false; }
    if (Math.abs(ride.speed) > 4) { creation.say('Slow down before you get out.'); return false; }
    const p = player.position;
    let x = Math.floor(p.x), z = Math.floor(p.z), y = Math.floor(p.y + 0.05);
    let facing = facingFromYaw(ride.heading);
    if (ride.rail) { // it stays on the track: the nearer of the two cells it is between
      const at = this._railCell();
      ({ x, y, z } = at);
      facing = at.dir;
      if (game.world.getBlockAt(x, y, z) !== BLOCK.RAIL.id) { creation.say('No rail to stand on here.'); return false; }
    } else {
      const free = (by) => game.world.getBlockAt(x, by, z) === BLOCK.AIR.id
        || (getBlock(game.world.getBlockAt(x, by, z))?.replaceable === true && !this._water(x, by, z));
      for (let i = 0; i < 2 && !free(y); i++) y += 1;
      if (!free(y)) { creation.say('No room to park here.'); return false; }
    }
    this._leave();
    creation.edit(x, y, z, parkedId(ride.type, facing, ride.paint));
    // Step out to whichever side is open.
    const side = [Math.cos(ride.heading), -Math.sin(ride.heading)];
    const spots = [[side[0], side[1]], [-side[0], -side[1]], [-side[1], side[0]], [side[1], -side[0]]]
      .map(([dx, dz]) => [x + 0.5 + dx * 1.6, y, z + 0.5 + dz * 1.6]);
    const spot = spots.find(([sx, sy, sz]) => !player.collidesAt(sx, sy, sz)) || [x + 0.5, y + 1, z + 0.5];
    player.position.set(...spot);
    player.velocity.set(0, 0, 0);
    player.lastY = player.position.y;
    player.fallDistance = 0;
    this._scan = 0;
    return true;
  }

  _leave() {
    Object.assign(this.game.player, this.active.size);
    this._remove(this.active.model);
    this.active = null;
  }

  // ---- what drives it ----------------------------------------------------------

  // Whether it can push itself right now; `working` is when that costs something.
  _power(dt, working) {
    const { game } = this;
    const { player } = game;
    const ride = this.active;
    if (game.gameMode === 'creative') return true;
    if (ride.has('steam')) {
      if (this.steam <= 0) {
        if (!working) return game.inventory.countItem(BLOCK.COAL.id) > 0;
        if (!game.inventory.countItem(BLOCK.COAL.id)) return false;
        game.inventory.removeItemById(BLOCK.COAL.id, 1);
        game.updateHotbarUI();
        this.steam = COAL_SECONDS;
      }
      if (working) this.steam -= dt;
      return true;
    }
    if (!ride.has('motor')) { // pedals and oars
      if (working) player.exhaustion += dt * 0.15;
      player._updateHunger(dt, 0);
      return player.hunger > 0;
    }
    if (this.charge <= 0) {
      if (!working) return game.inventory.countItem(BLOCK.BATTERY.id) > 0;
      if (!game.inventory.countItem(BLOCK.BATTERY.id)) return false;
      game.inventory.removeItemById(BLOCK.BATTERY.id, 1);
      game.updateHotbarUI();
      this.charge = BATTERY_SECONDS;
    }
    if (working) this.charge -= dt;
    return true;
  }

  _hurt(amount) {
    const { player, gameMode, creation } = this.game;
    if (amount <= 0) return;
    creation.say('Crash!');
    if (gameMode !== 'creative') player.takeDamage(Math.round(amount), 'fall');
  }

  update(dt) {
    const { game } = this;
    const ride = this.active;
    if (!ride) return;
    const { player } = game;
    dt = Math.min(dt, 0.05);
    if (player.isDead) {
      const at = player.position.clone();
      this._leave();
      game.items.spawnDrop(ride.item, at, 1);
      return;
    }
    const keys = game.input.keys;
    const input = {
      go: keys.has('KeyW'), back: keys.has('KeyS'), left: keys.has('KeyA'), right: keys.has('KeyD'),
      up: keys.has('Space'), down: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    };
    const working = ride.has('rotor') ? !ride.onGround || input.up : input.go || input.back || (ride.has('wings') && !ride.onGround);
    const powered = this._power(dt, working);
    if (!powered && !ride.empty) {
      game.creation.say(ride.has('steam') ? 'Out of coal.' : ride.has('motor') ? 'Out of battery.' : 'Too hungry to keep going.');
    }
    ride.empty = !powered;
    if (ride.has('rails')) this._rail(dt, input, powered);
    else if (ride.has('rotor')) this._fly(dt, input, powered);
    else this._roll(dt, input, powered);

    const p = player.position;
    if (ride.onGround || ride.afloat) ride.ground.copy(p);
    else if ((ride.has('rotor') || ride.has('wings')) && ride.velocity.y > 1) game.guide?.note('fly'); // rising, not falling
    player.velocity.set(0, 0, 0);
    player.onGround = ride.onGround;
    player.lastY = p.y;
    player.fallDistance = 0;
    player.inWater = false;
    player.isSubmerged = false;
    this._draw(dt, input);
  }

  // The cell of track the train counts as standing in.
  _railCell() {
    const { rail } = this.active;
    const next = rail.t >= 0.5 ? this._ahead(rail, this.active.steer) : null;
    const at = next || rail;
    return { x: at.x, y: at.y, z: at.z, dir: rail.back ? (at.dir + 2) % 4 : at.dir };
  }

  _ahead(rail, prefer) {
    const get = (a, b, c) => this.game.world.getBlockAt(a, b, c);
    const next = nextRail(get, rail.x, rail.y, rail.z, rail.dir, prefer);
    // Something built across the line stops it.
    return next && !getBlock(get(next.x, next.y + 1, next.z))?.solid ? next : null;
  }

  // Turning about: the far cell becomes the near one.
  _reverse(rail) {
    const next = rail.t > 0 ? this._ahead(rail, this.active.steer) : null;
    if (next) Object.assign(rail, { x: next.x, y: next.y, z: next.z, dir: (next.dir + 2) % 4, t: 1 - rail.t });
    else Object.assign(rail, { dir: (rail.dir + 2) % 4, t: 0 });
    rail.back = !rail.back;
  }

  // Rails: speed along the line, backwards being the same thing turned about.
  _rail(dt, input, powered) {
    const { player } = this.game;
    const ride = this.active;
    const rail = ride.rail;
    ride.steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let { speed } = ride;
    const toward = rail.back ? -1 : 1; // +1 while moving nose first
    const push = powered ? (input.go ? 1 : input.back ? -1 : 0) : 0;
    if (push && (speed === 0 || push === toward)) {
      if (speed === 0 && push !== toward) this._reverse(rail);
      speed = Math.min(push > 0 ? ride.def.top : 3, speed + ride.def.accel * dt);
    } else speed = approach(speed, 0, (input.go || input.back ? 6 : 1.5) * dt); // brakes, or coasting

    let move = speed * dt;
    while (move > 0) {
      const next = this._ahead(rail, ride.steer);
      if (!next) { speed = 0; rail.t = 0; break; }
      const step = Math.min(move, 1 - rail.t);
      rail.t += step;
      move -= step;
      if (rail.t >= 1 - 1e-6) Object.assign(rail, { x: next.x, y: next.y, z: next.z, dir: next.dir, t: 0 });
    }
    ride.speed = speed;
    const next = rail.t > 0 ? this._ahead(rail, ride.steer) : null;
    const to = next || rail;
    player.position.set(
      rail.x + 0.5 + (to.x - rail.x) * rail.t,
      rail.y + (to.y - rail.y) * rail.t,
      rail.z + 0.5 + (to.z - rail.z) * rail.t,
    );
    // Nose follows the line round the bends.
    const ahead = next ? next.dir : rail.dir;
    const want = yawOfFacing(rail.back ? (ahead + 2) % 4 : ahead);
    const off = Math.atan2(Math.sin(want - ride.heading), Math.cos(want - ride.heading));
    const turned = off * Math.min(1, dt * 8);
    ride.heading += turned;
    player.yaw += turned;
    ride.onGround = true;
  }

  // Rotor: lifts straight up once the blades are up to speed.
  _fly(dt, input, powered) {
    const { player } = this.game;
    const ride = this.active;
    ride.spin = powered ? Math.min(1, ride.spin + dt / 2) : Math.max(0.4, ride.spin - dt / 4);
    const lifting = powered && ride.spin >= 1;
    ride.heading = player.yaw;
    const v = ride.velocity;
    const fx = -Math.sin(ride.heading), fz = -Math.cos(ride.heading);
    const ahead = (input.go ? 1 : 0) - (input.back ? 1 : 0);
    const across = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let tx = fx * ahead - fz * across, tz = fz * ahead + fx * across;
    const length = Math.hypot(tx, tz);
    const speed = length && lifting && !ride.onGround ? ride.def.top / length : 0;
    tx *= speed; tz *= speed;
    // It keeps its momentum: it takes a moment to get going and to stop.
    const ease = Math.min(1, dt * 1.5);
    v.x += (tx - v.x) * ease;
    v.z += (tz - v.z) * ease;
    let want = -3; // no power: the blades keep turning and it settles
    if (lifting) want = input.up ? 5 : input.down ? -4 : 0;
    else if (powered) want = 0;
    v.y += (want - v.y) * Math.min(1, dt * 3);
    if (ride.onGround && v.y <= 0.05) { v.x = 0; v.z = 0; }

    const p = player.position;
    for (const axis of ['x', 'z']) {
      if (!v[axis]) continue;
      const next = this._at.copy(p);
      next[axis] += v[axis] * dt;
      if (!player.collidesAt(next.x, next.y, next.z)) p.copy(next);
      else {
        if (Math.abs(v[axis]) > CRASH_SPEED) this._hurt(Math.abs(v[axis]) - 8);
        v[axis] = 0;
      }
    }
    ride.speed = ride.onGround ? 0 : Math.hypot(v.x, v.z) > 4 ? 4 : Math.hypot(v.x, v.z);
    const newY = Math.min(CEILING, p.y + v.y * dt);
    // It cannot set down on water, so it hovers just above.
    if (v.y < 0 && this._water(p.x, newY, p.z)) v.y = 0;
    else if (!player.collidesAt(p.x, newY, p.z)) {
      p.y = newY;
      ride.onGround = v.y <= 0.05 && player.collidesAt(p.x, p.y - 0.06, p.z);
    } else if (v.y < 0) {
      while (!player.collidesAt(p.x, p.y - 0.02, p.z)) p.y -= 0.02;
      ride.onGround = true;
      v.y = 0;
    } else v.y = 0;
  }

  // Wheels, hull and wings: it goes where its nose points.
  _roll(dt, input, powered) {
    const { player, world } = this.game;
    const ride = this.active;
    const { def, velocity: v } = ride;
    const p = player.position;
    const wet = this._water(p.x, p.y + 0.35, p.z);
    ride.afloat = ride.has('hull') && (wet || this._water(p.x, p.y - 0.15, p.z));
    const held = ride.onGround || ride.afloat; // something to push against
    const under = world.getBlockAt(Math.floor(p.x), Math.floor(p.y - 0.1), Math.floor(p.z));
    let top = def.top * (under === BLOCK.ROAD.id ? 1.3 : 1);
    if (ride.has('hull') && !ride.afloat) top = 0.8;
    if (ride.has('wheels') && wet) top = 0.8; // bogged down
    const flyer = ride.has('wings');

    let { speed } = ride;
    if (input.go && powered && (held || flyer)) speed = Math.min(Math.max(speed, top), speed + def.accel * dt);
    else if (input.back && held) {
      speed = speed > 0 ? Math.max(0, speed - def.accel * 2 * dt) : powered ? Math.max(-3, speed - def.accel * dt) : 0;
    } else if (input.back && flyer) speed = Math.max(0, speed - def.accel * dt);
    else if (held) speed = approach(speed, 0, (ride.afloat ? 1.5 : 3) * dt);
    else if (flyer) speed = approach(speed, 0, dt);
    if (speed > top) speed = approach(speed, top, 8 * dt);

    const steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (steer && (held || flyer)) {
      const grip = !held ? 1 : Math.min(1, Math.abs(speed) / 3);
      const turned = -steer * def.turn * grip * dt * (speed < 0 ? -1 : 1);
      ride.heading += turned;
      player.yaw += turned; // the view comes round with it; the mouse still looks about
    }
    ride.steer = steer;

    // Up and down.
    if (flyer && input.up && powered && speed >= def.takeoff) {
      v.y += (4 - v.y) * Math.min(1, dt * 3);
      ride.onGround = false;
    } else if (flyer && !ride.onGround) {
      if (speed < def.takeoff) v.y = Math.max(-9, v.y + GRAVITY * 0.3 * dt); // stalling
      else v.y += ((input.down ? -4 : 0) - v.y) * Math.min(1, dt * 3);
    } else if (ride.afloat) v.y = wet ? 2 : 0;
    else v.y = Math.max(-30, v.y + GRAVITY * dt);

    // Along the ground, in short steps so that nothing is jumped through.
    const steps = Math.ceil(Math.abs(speed * dt) / 0.3);
    for (let i = 0; i < steps && speed; i++) {
      const x = p.x - Math.sin(ride.heading) * speed * dt / steps;
      const z = p.z - Math.cos(ride.heading) * speed * dt / steps;
      if (!player.collidesAt(x, p.y, z)) { p.x = x; p.z = z; continue; }
      if (ride.has('wheels') && ride.onGround && !player.collidesAt(p.x, p.y + STEP_HEIGHT, p.z) && !player.collidesAt(x, p.y + STEP_HEIGHT, z)) {
        let y = p.y + STEP_HEIGHT;
        while (y - 0.05 > p.y && !player.collidesAt(x, y - 0.05, z)) y -= 0.05;
        p.set(x, y, z);
        ride.fallFrom = y;
        continue;
      }
      if (Math.abs(speed) > CRASH_SPEED) this._hurt(Math.abs(speed) - 8);
      speed = 0;
    }
    ride.speed = speed;

    const newY = Math.min(CEILING, p.y + v.y * dt);
    if (!player.collidesAt(p.x, newY, p.z)) {
      p.y = newY;
      ride.onGround = v.y <= 0 && player.collidesAt(p.x, p.y - 0.06, p.z);
    } else if (v.y < 0) {
      while (!player.collidesAt(p.x, p.y - 0.02, p.z)) p.y -= 0.02;
      if (flyer && v.y < -6) this._hurt((-v.y - 5) * 2);
      ride.onGround = true;
      v.y = 0;
    } else v.y = 0;
    // Driving off a height hurts; a plane lands, and water breaks the fall.
    if (ride.onGround || ride.afloat || wet) {
      const drop = ride.fallFrom - p.y;
      if (!flyer && !ride.afloat && !wet && drop > 3.5) this._hurt(Math.floor(drop - 3));
      ride.fallFrom = p.y;
    } else ride.fallFrom = Math.max(ride.fallFrom, p.y);
  }

  // ---- what you see -------------------------------------------------------------

  _draw(dt, input) {
    const { player, camera, world } = this.game;
    const ride = this.active;
    const { group, body, rider, spinners } = ride.model;
    group.position.copy(player.position);
    if (ride.afloat) group.position.y -= 0.35;
    let pitch = 0, roll = 0;
    if (ride.has('rotor')) {
      const v = ride.velocity;
      const fx = -Math.sin(ride.heading), fz = -Math.cos(ride.heading);
      pitch = -(v.x * fx + v.z * fz) * 0.014;
      roll = (v.x * fz - v.z * fx) * 0.014;
    } else if (ride.has('wings') && !ride.onGround) {
      pitch = ride.velocity.y * 0.05;
      roll = -(ride.steer || 0) * 0.35;
    }
    group.rotation.set(pitch, ride.heading, roll);
    for (const s of spinners) {
      if (s.driven === 'wheel') s.part.rotation[s.axis] -= (ride.speed * dt) / s.radius;
      else if (s.driven === 'rotor') s.part.rotation[s.axis] += ride.spin * s.rate * dt;
      else if (!ride.empty && (input.go || !ride.onGround)) s.part.rotation[s.axis] += s.rate * dt;
    }
    body.visible = !ride.firstPerson;
    rider.visible = !ride.firstPerson;

    this._euler.set(player.pitch, player.yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(this._euler);
    camera.position.copy(player.position);
    camera.position.y += 1.6;
    if (ride.firstPerson) return;
    this._back.set(0, 0, 1).applyQuaternion(camera.quaternion);
    // Keep the camera out of walls and hills.
    let distance = 0;
    while (distance < ride.def.camera) {
      const at = this._at.copy(camera.position).addScaledVector(this._back, distance + 0.5);
      if (getBlock(world.getBlockAt(Math.floor(at.x), Math.floor(at.y), Math.floor(at.z)))?.solid) break;
      distance += 0.5;
    }
    camera.position.addScaledVector(this._back, distance);
  }
}
