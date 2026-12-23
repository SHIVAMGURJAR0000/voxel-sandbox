import * as THREE from 'three';
import { BLOCK, getBlock, collisionBoxes, isWater, DIRS } from './blocks.js';
import { raycastBlocks } from './raycast.js';
import { GRAVITY, JUMP_VELOCITY, WATER_LEVEL } from './world.js';

const MAX_DT = 0.05;
const STEP_HEIGHT = 0.6; // slabs and stairs are walked up; full blocks need a jump

export class Player {
  constructor(camera, world) {
    this.camera = camera;
    this.world = world;
    this.position = new THREE.Vector3(0.5, 50, 0.5);
    this.velocity = new THREE.Vector3(0, 0, 0);
    this.onGround = false;
    this.flying = false;
    this.yaw = 0;
    this.pitch = 0;
    this.height = 1.8;
    this.eyeHeight = 1.62;
    this.width = 0.6;
    this.sprintMultiplier = 1.3;
    this.walkSpeed = 4.317;
    this.flySpeed = 10.0;
    // Radians of rotation per pixel of raw mouse movement. Previous defaults
    // (0.00035, then 0.0022) both read as sluggish - most of the old
    // [0.0004, 0.01] slider range felt barely responsive, with only the top
    // ~10% usable. Range and default raised so a full 360 degree turn takes
    // ~960px at the default (0.0065) instead of ~2860px, and the slider's
    // low/high ends are both still usable rather than "dead" zones.
    // Adjustable in-game via [ / ], the start screen slider, or the pause
    // menu (Esc) slider.
    this.mouseSensitivity = 0.0065;
    this.minSensitivity = 0.0008;
    this.maxSensitivity = 0.02;
    this._headBobPhase = 0;
    this._headBobAmount = 0;

    // Survival Stats
    this.maxHealth = 20;
    this.health = 20;
    this.maxHunger = 20;
    this.hunger = 20;
    this.exhaustion = 0;
    this.regenTimer = 0;
    this.buriedTimer = 0;
    this.sprinting = false;
    this.survival = false;
    this.maxOxygen = 20;
    this.oxygen = 20;
    this.isSubmerged = false;
    this.inWater = false;

    this.fallDistance = 0;
    this.lastY = 50;
    this.footstepTimer = 0;
    this.damageTimer = 0;
    this.fireDamageTimer = 0;

    // Dying now just freezes the player and records why (main.js shows a
    // death screen and only calls respawn() once the player clicks
    // Respawn) - takeDamage() used to call respawn() itself the instant
    // health hit 0, which reset health back to full in the same tick and
    // made it impossible for anything to ever observe "the player is dead".
    this.isDead = false;
    this.lastDamageCause = null;
    // Set every frame from Inventory.getArmorReduction() (0-1 fraction);
    // applied to combat damage in takeDamage() below.
    this.armorReduction = 0;

    // Camera Euler angles in YXZ order (yaw → pitch → roll)
    // Pre-allocate for performance
    this._cameraEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  toggleFly() { this.flying = !this.flying; this.velocity.y = 0; }

  // `factor` of 1.0 leaves sensitivity unchanged; used to scale from a 0-100
  // slider value. Clamped to [minSensitivity, maxSensitivity].
  setSensitivity(value) {
    this.mouseSensitivity = Math.min(this.maxSensitivity, Math.max(this.minSensitivity, value));
  }

  // Fall/drown/void bypass armor, matching the "environmental, not combat"
  // damage sources - armor only blunts hits from mobs, players, and guns.
  static NO_ARMOR_CAUSES = new Set(['drown', 'fall', 'void', 'starve', 'suffocate']);

  takeDamage(amount, cause = null) {
    if (this.isDead) return;
    if (this.armorReduction > 0 && !Player.NO_ARMOR_CAUSES.has(cause)) {
      amount *= (1 - this.armorReduction);
    }
    this.health = Math.max(0, this.health - amount);
    if (window.gameAudio) window.gameAudio.playHurt();
    if (this.health <= 0) {
      this.isDead = true;
      this.lastDamageCause = cause;
    }
  }

  heal(amount) {
    this.health = Math.min(this.maxHealth, this.health + amount);
  }

  eatFood(foodValue = 4) {
    this.hunger = Math.min(this.maxHunger, this.hunger + foodValue);
    if (window.gameAudio) window.gameAudio.playEat();
  }

  // `spawnOverride` (optional {x,y,z}) skips world.findSpawn() and puts the
  // player exactly there instead - used by Arcade mode (main.js's
  // respawnInArcade) to respawn into the gun-fight arena rather than the
  // ordinary overworld spawn point.
  respawn(spawnOverride = null) {
    this.isDead = false;
    this.lastDamageCause = null;
    this.health = this.maxHealth;
    this.hunger = this.maxHunger;
    this.oxygen = this.maxOxygen;
    if (spawnOverride) {
      this.position.set(spawnOverride.x, spawnOverride.y, spawnOverride.z);
      this.velocity.set(0, 0, 0);
      this.lastY = this.position.y;
      this.fallDistance = 0;
    } else {
      this.spawn();
    }
  }

  spawn() {
    // Search for a spawn point on land above water level
    const spawnPos = this.world.findSpawn();
    this.position.set(spawnPos.x, spawnPos.y + 2, spawnPos.z);
    this.velocity.set(0, 0, 0);
    this.lastY = this.position.y;
    this.fallDistance = 0;
  }

  setRotation(dx, dy) {
    this.yaw -= dx * this.mouseSensitivity;
    this.pitch -= dy * this.mouseSensitivity;
    const limit = Math.PI * 89 / 180; // exact ±89 degrees
    if (this.pitch > limit) this.pitch = limit;
    else if (this.pitch < -limit) this.pitch = -limit;
  }

  forwardVector(out) {
    out.x = -Math.sin(this.yaw);
    out.y = 0;
    out.z = -Math.cos(this.yaw);
    return out;
  }

  rightVector(out) {
    out.x = Math.cos(this.yaw);
    out.y = 0;
    out.z = -Math.sin(this.yaw);
    return out;
  }

  applyInput(input, dt) {
    const keys = input.keys;
    // Too hungry to run.
    this.sprinting = (keys.has('ShiftLeft') || keys.has('ShiftRight')) && !(this.survival && this.hunger <= 6);
    const sprint = this.sprinting ? this.sprintMultiplier : 1.0;
    // A road underfoot makes the same legs go further.
    const under = this.world.getBlockAt(Math.floor(this.position.x), Math.floor(this.position.y - 0.1), Math.floor(this.position.z));
    const boost = under === BLOCK.ROAD.id ? 1.3 : 1;
    const speed = this.flying ? this.flySpeed : (this.inWater ? this.walkSpeed * 0.6 * sprint : this.walkSpeed * sprint * boost);

    // Use e.code-style keys for movement (set by main.js).
    const f = this._fwd; this.forwardVector(f);
    const r = this._rgt; this.rightVector(r);
    let mx = 0, mz = 0;
    if (keys.has('KeyW')) { mx += f.x; mz += f.z; }
    if (keys.has('KeyS')) { mx -= f.x; mz -= f.z; }
    if (keys.has('KeyA')) { mx -= r.x; mz -= r.z; }
    if (keys.has('KeyD')) { mx += r.x; mz += r.z; }
    const mag = Math.hypot(mx, mz);
    if (mag > 0) { mx /= mag; mz /= mag; }
    this.velocity.x = mx * speed;
    this.velocity.z = mz * speed;

    if (this.flying) {
      let vy = 0;
      if (keys.has('Space')) vy += this.flySpeed;
      if (keys.has('ControlLeft') || keys.has('ControlRight')) vy -= this.flySpeed;
      this.velocity.y = vy;
    } else if (this.inWater) {
      // Fluid water resistance on horizontal motion
      this.velocity.x *= 0.93;
      this.velocity.z *= 0.93;

      if (keys.has('Space')) {
        // Swim upwards
        this.velocity.y = 3.8;
      } else if (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyC') || keys.has('ShiftLeft')) {
        // Dive downwards
        this.velocity.y = -3.2;
      } else {
        // Natural upward buoyancy: float smoothly up to the water surface
        if (this.isSubmerged) {
          this.velocity.y = Math.min(2.8, this.velocity.y + 16.0 * dt);
        } else {
          // Floating gracefully on top of the water surface
          const time = performance.now() * 0.003;
          const targetY = WATER_LEVEL + 0.35 + Math.sin(time * 2.5) * 0.06;
          if (this.position.y < targetY) {
            this.velocity.y = Math.min(1.5, (targetY - this.position.y) * 4.0);
          } else {
            this.velocity.y = Math.max(-0.2, (targetY - this.position.y) * 2.0);
          }
        }
      }
    } else {
      if (keys.has('Space') && this.onGround) {
        this.velocity.y = JUMP_VELOCITY;
        if (this.survival) this.exhaustion += this.sprinting ? 0.2 : 0.05;
        this.onGround = false;
        if (window.gameAudio) window.gameAudio.playJump();
      }
      this.velocity.y += GRAVITY * dt;
      this._climbLadder(keys);
    }
  }

  /** Camera at eye level, looking where the player looks. */
  syncCamera() {
    const pos = this.position;
    this.camera.position.set(pos.x, pos.y + this.eyeHeight + this._headBobAmount, pos.z);
    // YXZ order: yaw (Y) first, then pitch (X), roll (Z) stays 0
    this._cameraEuler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._cameraEuler);
  }

  // In a ladder cell: walk towards it (or hold jump) to climb, Shift to hold on.
  _climbLadder(keys) {
    const p = this.position;
    const ladder = [p.y, p.y + 1].map((y) => getBlock(this.world.getBlockAt(Math.floor(p.x), Math.floor(y), Math.floor(p.z))))
      .find((b) => b?.ladder);
    if (!ladder) return;
    const [dx, , dz] = DIRS[ladder.attach];
    if (keys.has('Space') || this.velocity.x * dx + this.velocity.z * dz > 0.5) this.velocity.y = 3;
    else if (keys.has('ShiftLeft')) this.velocity.y = 0;
    else this.velocity.y = Math.max(this.velocity.y, -2.4);
    this.fallDistance = 0;
  }

  collidesAt(x, y, z) {
    const half = this.width / 2;
    const top = y + this.height;
    const maxX = Math.floor(x + half);
    const maxY = Math.floor(top);
    const maxZ = Math.floor(z + half);
    for (let bx = Math.floor(x - half); bx <= maxX; bx++) {
      // From one cell lower: fences stick up into the cell above.
      for (let by = Math.floor(y) - 1; by <= maxY; by++) {
        for (let bz = Math.floor(z - half); bz <= maxZ; bz++) {
          const at = (dx, dz) => this.world.getBlockAt(bx + dx, by, bz + dz);
          const boxes = collisionBoxes(this.world.getBlockAt(bx, by, bz), at);
          if (!boxes) continue;
          for (const [x0, y0, z0, x1, y1, z1] of boxes) {
            if (x - half < bx + x1 && x + half >= bx + x0 && y < by + y1 && top >= by + y0
              && z - half < bz + z1 && z + half >= bz + z0) return true;
          }
        }
      }
    }
    return false;
  }

  // Moves sideways to (x, z); walks up a ledge no higher than STEP_HEIGHT.
  _moveHorizontal(x, z) {
    const pos = this.position;
    if (!this.collidesAt(x, pos.y, z)) { pos.x = x; pos.z = z; return; }
    // Already inside something (a door closed on us): let the player walk out.
    if (this.collidesAt(pos.x, pos.y, pos.z)) { pos.x = x; pos.z = z; return; }
    if (this.flying || !this.onGround) return;
    if (this.collidesAt(pos.x, pos.y + STEP_HEIGHT, pos.z) || this.collidesAt(x, pos.y + STEP_HEIGHT, z)) return;
    let y = pos.y + STEP_HEIGHT;
    while (y - 0.05 > pos.y && !this.collidesAt(x, y - 0.05, z)) y -= 0.05;
    pos.set(x, y, z);
    this.lastY = y;
    this.fallDistance = 0;
  }

  _overFan() {
    const x = Math.floor(this.position.x), z = Math.floor(this.position.z);
    for (let i = 0; i <= 5; i++) {
      const id = this.world.getBlockAt(x, Math.floor(this.position.y) - i, z);
      if (id === BLOCK.FAN_ON.id) return true;
      if (i > 0 && id !== BLOCK.AIR.id) return false;
    }
    return false;
  }

  // Moving costs food; a full stomach heals you, an empty one hurts.
  _updateHunger(dt, moved) {
    if (!this.survival || this.isDead) return;
    const running = this.sprinting && moved > 0;
    this.exhaustion += dt * 0.01 + moved * (running ? 0.1 : this.inWater ? 0.015 : 0.01);
    if (this.hunger >= 18 && this.health < this.maxHealth) {
      this.regenTimer += dt;
      if (this.regenTimer >= 4) { this.regenTimer = 0; this.heal(1); this.exhaustion += 3; }
    } else if (this.hunger <= 0 && this.health > 1) {
      this.regenTimer += dt;
      if (this.regenTimer >= 4) { this.regenTimer = 0; this.takeDamage(1, 'starve'); }
    } else {
      this.regenTimer = 0;
    }
    while (this.exhaustion >= 4) {
      this.exhaustion -= 4;
      this.hunger = Math.max(0, this.hunger - 1);
    }
  }

  update(dt) {
    if (dt > MAX_DT) dt = MAX_DT;
    const fromX = this.position.x, fromZ = this.position.z;

    // Buried in sand or gravel: you cannot breathe inside a block.
    const eyes = getBlock(this.world.getBlockAt(Math.floor(this.position.x), Math.floor(this.position.y + this.eyeHeight), Math.floor(this.position.z)));
    if (!this.flying && eyes?.solid && !eyes.transparent && !eyes.shape) {
      this.buriedTimer += dt;
      if (this.buriedTimer >= 0.5) { this.buriedTimer = 0; this.takeDamage(1, 'suffocate'); }
    } else {
      this.buriedTimer = 0;
    }
    const pos = this.position;
    const vel = this.velocity;

    // Water state detection
    const eyeY = pos.y + this.eyeHeight;
    const headBlock = this.world.getBlockAt(Math.floor(pos.x), Math.floor(eyeY), Math.floor(pos.z));
    const feetBlock = this.world.getBlockAt(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));

    const wasInWater = this.inWater;
    this.isSubmerged = isWater(headBlock);
    this.inWater = (isWater(feetBlock) || this.isSubmerged);

    if (!wasInWater && this.inWater && window.gameAudio) {
      window.gameAudio.playSplash();
    }

    // Oxygen depletion under water
    if (this.isSubmerged) {
      this.oxygen = Math.max(0, this.oxygen - dt * 2.5);
      if (this.oxygen <= 0) {
        this.damageTimer += dt;
        if (this.damageTimer >= 1.0) {
          this.takeDamage(1, 'drown');
          this.damageTimer = 0;
        }
      }
    } else {
      this.oxygen = Math.min(this.maxOxygen, this.oxygen + dt * 10.0);
    }

    // Standing in fire (see world.js's Fire physics) burns like a real
    // flame - periodic damage while touching it, same cadence as drowning.
    if (feetBlock === BLOCK.FIRE.id || headBlock === BLOCK.FIRE.id) {
      this.fireDamageTimer += dt;
      if (this.fireDamageTimer >= 0.5) {
        this.takeDamage(1, 'fire');
        this.fireDamageTimer = 0;
      }
    } else {
      this.fireDamageTimer = 0;
    }

    // A running fan blows upward: stand over it and it lifts you.
    if (!this.flying && this._overFan()) {
      vel.y = Math.min(6, vel.y + 40 * dt);
      this.fallDistance = 0;
      this.lastY = pos.y;
      this.onGround = false;
    }

    // Axis-aligned movement to allow wall sliding.
    if (vel.x !== 0) this._moveHorizontal(pos.x + vel.x * dt, pos.z);
    if (vel.z !== 0) this._moveHorizontal(pos.x, pos.z + vel.z * dt);
    if (!this.flying) {
      const newY = pos.y + vel.y * dt;
      if (!this.collidesAt(pos.x, newY, pos.z)) {
        pos.y = newY;
        if (vel.y < 0) {
          this.fallDistance += (this.lastY - pos.y);
        }
        this.onGround = false;
      } else {
        if (vel.y < 0) {
          this.onGround = true;
          // Fall damage check
          if (this.fallDistance > 3.5 && !this.inWater) {
            const damage = Math.floor(this.fallDistance - 3.0);
            this.takeDamage(damage, 'fall');
          } else if (this.fallDistance > 0.5 && window.gameAudio) {
            window.gameAudio.playLand();
          }
        }
        vel.y = 0;
        this.fallDistance = 0;
      }
    } else {
      const newY = pos.y + vel.y * dt;
      if (!this.collidesAt(pos.x, newY, pos.z)) pos.y = newY;
      this.fallDistance = 0;
    }
    this.lastY = pos.y;
    this._updateHunger(dt, this.flying ? 0 : Math.hypot(pos.x - fromX, pos.z - fromZ));

    if (pos.y < -10) {
      this.takeDamage(20, 'void');
    }

    // Footsteps audio
    const hSpeed = Math.hypot(vel.x, vel.z);
    if (this.onGround && hSpeed > 0.1) {
      this.footstepTimer += dt * hSpeed;
      if (this.footstepTimer > 2.2) {
        this.footstepTimer = 0;
        if (window.gameAudio) {
          const underBlock = this.world.getBlockAt(Math.floor(pos.x), Math.floor(pos.y - 0.2), Math.floor(pos.z));
          const blockDef = getBlock(underBlock);
          const surfName = blockDef ? blockDef.name.toLowerCase() : 'grass';
          window.gameAudio.playFootstep(surfName);
        }
      }
    }

    this.syncCamera();

    // Velocity-based head bob
    if (this.onGround && hSpeed > 0.1) {
      this._headBobPhase += dt * hSpeed * 8;
      this._headBobAmount = Math.sin(this._headBobPhase) * 0.035;
    } else {
      // Decay bob when standing still or airborne
      this._headBobAmount *= 0.85;
    }
  }

  getTargetBlock(maxDist = 4.5) {
    // Use the camera's world-space forward direction (set via quaternion above)
    const dir = this._dir;
    this.camera.getWorldDirection(dir);
    return raycastBlocks(this.world, this.camera.position, dir, maxDist);
  }
}

Player.prototype._fwd = new THREE.Vector3();
Player.prototype._rgt = new THREE.Vector3();
Player.prototype._dir = new THREE.Vector3();
