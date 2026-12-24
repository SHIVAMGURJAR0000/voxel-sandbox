import * as THREE from 'three';
import { CHUNK_SIZE, VIEW_DISTANCE } from './chunkConsts.js';
import { clearSight } from './raycast.js';
import { BLOCK, blocksMob, isWater, MOB_TYPES, VILLAGER_PROFESSIONS } from './blocks.js';
import { audio } from './audio.js';
import { stepBreeding, MAX_KEPT_ANIMALS } from './animals.js';
import { petStep, PET_DAMAGE, PET_BITE_SECONDS } from './pets.js';

const MOB_GRAVITY = -28;
const HURT_FLASH_DURATION = 0.25;

function makeBoxGeo(w, h, d) {
  return new THREE.BoxGeometry(w, h, d);
}

// Weighted type pick: hostile types only ever come up at night, and even
// then compete with passives rather than replacing them outright - a night
// that's ALL wraiths would feel like a spawner, not a biome. This is the
// "danger at night" loop a survival game needs that a purely decorative
// mob population (what this file had before) can't provide.
function pickMobType(sunIntensity) {
  const isNight = sunIntensity < 0.25;
  const hostileTypes = Object.keys(MOB_TYPES).filter((k) => MOB_TYPES[k].hostile);
  const passiveTypes = Object.keys(MOB_TYPES).filter((k) => !MOB_TYPES[k].hostile && !MOB_TYPES[k].noAmbientSpawn);
  if (isNight && hostileTypes.length && Math.random() < 0.35) {
    return hostileTypes[Math.floor(Math.random() * hostileTypes.length)];
  }
  return passiveTypes[Math.floor(Math.random() * passiveTypes.length)];
}

export class Mob {
  constructor(type, position, { networked = false, id = null, profession = null } = {}) {
    this.type = type;
    this.def = MOB_TYPES[type] || MOB_TYPES.PIG;
    // Only meaningful for type === 'villager' - one of VILLAGER_PROFESSIONS'
    // keys, decided once at spawn (see MobManager.spawnVillager) and never
    // changed, matching how this file treats everything else about a mob
    // as fixed for its lifetime.
    this.profession = profession;
    this.position = position.clone();
    this.velocity = new THREE.Vector3();
    this.onGround = false;
    this.inWater = false;
    this.wanderTimer = 0;
    this._legPhase = 0;
    this.soundTimer = 5 + Math.random() * 12;
    this.wanderDir = new THREE.Vector3();
    this.head = null;
    this.body = null;
    this.leg1 = null;
    this.leg2 = null;

    // Combat state (solo/local mobs only - networked mob health lives on
    // the server, see server/index.js's mob simulation).
    this.maxHealth = this.def.maxHealth || 10;
    this.health = this.maxHealth;
    this.dead = false;
    this.hurtFlashT = 0;
    this.attackCooldownT = 0;

    // Networked mobs (multiplayer) are driven by server broadcasts instead
    // of simulating their own AI/physics locally - every client rendering
    // the same server-authoritative position is what makes a shared world
    // actually shared instead of each player seeing their own independent
    // (and diverging) animal population.
    this.networked = networked;
    this.netId = id;
    this.targetPosition = this.position.clone();
    this.targetYaw = 0;

    this.build();
  }

  // A dog that has been given meat: it wears a collar, and sits when told.
  setTame(mine, sitting) {
    this.tamed = true;
    this.mine = mine;
    this.sitting = sitting;
    if (this.collar) this.collar.visible = true;
    if (!this.haunch) return;
    this.haunch.rotation.x = sitting ? -0.55 : 0; // the whole body tips back
    this.haunch.position.y = sitting ? -0.12 : 0;
  }

  buildDog() {
    const c = this.def.colors;
    const grp = new THREE.Group();
    const mats = {};
    const mat = (color) => (mats[color] ||= new THREE.MeshLambertMaterial({ color }));
    const box = (parent, w, h, d, x, y, z, color) => {
      const m = new THREE.Mesh(makeBoxGeo(w, h, d), mat(color));
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const haunch = new THREE.Group(); // everything but the legs, so it can sit
    grp.add(haunch);
    const body = box(haunch, 0.42, 0.38, 0.82, 0, 0.6, 0, c.body);
    const head = box(haunch, 0.4, 0.36, 0.34, 0, 0.86, 0.48, c.head);
    box(haunch, 0.2, 0.17, 0.2, 0, 0.79, 0.73, c.head);                 // muzzle
    box(haunch, 0.09, 0.07, 0.04, 0, 0.85, 0.84, 0x1a1a1a);             // nose
    for (const x of [-0.1, 0.1]) box(haunch, 0.06, 0.06, 0.04, x, 0.93, 0.66, 0x1a1a1a);
    for (const x of [-0.17, 0.17]) box(haunch, 0.1, 0.2, 0.1, x, 1.07, 0.42, c.ear);
    const tail = box(haunch, 0.1, 0.1, 0.34, 0, 0.82, -0.5, c.ear);
    tail.rotation.x = 0.7;
    this.collar = box(haunch, 0.45, 0.09, 0.36, 0, 0.69, 0.42, 0xd63031);
    this.collar.visible = false;
    const legs = [[0.14, 0.3], [-0.14, 0.3], [0.14, -0.3], [-0.14, -0.3]].map(([x, z]) => {
      const leg = new THREE.Group();
      leg.position.set(x, 0.42, z);
      box(leg, 0.13, 0.42, 0.13, 0, -0.21, 0, c.leg);
      grp.add(leg);
      return leg;
    });
    Object.assign(this, { group: grp, body, head, haunch, tail, leg1: legs[0], leg2: legs[1], leg3: legs[2], leg4: legs[3] });
  }

  build() {
    if (this.def.pet) { this.buildDog(); return; }
    const c = this.def.colors;
    const grp = new THREE.Group();
    const isWraith = this.def.id === 'wraith';
    const isVillager = this.def.id === 'villager';
    const isBiped = isWraith || isVillager;
    const profession = isVillager ? (VILLAGER_PROFESSIONS[this.profession] || null) : null;

    // Body
    const bodyGeo = isBiped ? makeBoxGeo(0.55, 1.35, 0.4) : makeBoxGeo(0.9, 0.6, 1.4);
    const bodyMat = new THREE.MeshLambertMaterial({ color: c.body });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = isBiped ? 0.95 : 0.9;
    grp.add(body);

    // Head
    const headGeo = makeBoxGeo(0.6, 0.6, 0.6);
    const headMat = new THREE.MeshLambertMaterial({ color: c.head });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.set(0, isBiped ? 1.85 : 1.5, isBiped ? 0.1 : 0.7);
    grp.add(head);

    // Legs
    const legGeo = isBiped ? makeBoxGeo(0.18, 0.95, 0.18) : makeBoxGeo(0.25, 0.7, 0.25);
    const legMat = new THREE.MeshLambertMaterial({ color: c.leg });
    const legY = isBiped ? 0.48 : 0.35;
    const legOffsets = isBiped
      ? [[0.16, 0], [-0.16, 0]]
      : [[0.25, 0.5], [-0.25, 0.5], [0.25, -0.5], [-0.25, -0.5]];
    const legs = legOffsets.map(([lx, lz]) => {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(lx, legY, lz);
      grp.add(leg);
      return leg;
    });
    const [leg1, leg2, leg3 = null, leg4 = null] = legs;

    // Eyes - glow-colored on the wraith (its most readable "this is
    // dangerous" tell at night, since its body color is otherwise near-
    // black and easy to lose against a dark sky).
    const eyeColor = isWraith ? (c.eye || 0xff0000) : 0x111111;
    const eyeMat = new THREE.MeshBasicMaterial({ color: eyeColor });
    const eyeGeo = isBiped ? makeBoxGeo(0.1, 0.1, 0.06) : makeBoxGeo(0.08, 0.08, 0.05);
    const eyeY = isBiped ? 1.9 : 1.55;
    const eyeZ = isBiped ? 0.31 : 1.0;
    const eyeX = isBiped ? 0.13 : 0.15;
    const e1 = new THREE.Mesh(eyeGeo, eyeMat);
    e1.position.set(eyeX, eyeY, eyeZ);
    grp.add(e1);
    const e2 = new THREE.Mesh(eyeGeo, eyeMat);
    e2.position.set(-eyeX, eyeY, eyeZ);
    grp.add(e2);

    if (isVillager) {
      // Big nose - the single most recognizable "villager" silhouette tell,
      // same reasoning as the wraith's glowing eyes being its readable tell.
      const noseMat = new THREE.MeshLambertMaterial({ color: c.head });
      const nose = new THREE.Mesh(makeBoxGeo(0.16, 0.22, 0.2), noseMat);
      nose.position.set(0, 1.8, 0.42);
      grp.add(nose);

      // Robe (a wider, shorter overlay box around the torso) and a flat hat
      // brim - both colored per profession, so trading partners are visually
      // distinguishable across a village at a glance.
      const robeColor = profession ? profession.robeColor : 0x8a8a8a;
      const robeMat = new THREE.MeshLambertMaterial({ color: robeColor });
      const robe = new THREE.Mesh(makeBoxGeo(0.62, 0.85, 0.46), robeMat);
      robe.position.y = 0.65;
      grp.add(robe);

      const hatColor = profession ? profession.hatColor : 0x6a6a6a;
      const hatMat = new THREE.MeshLambertMaterial({ color: hatColor });
      const hat = new THREE.Mesh(makeBoxGeo(0.66, 0.12, 0.66), hatMat);
      hat.position.y = 2.18;
      grp.add(hat);
    } else if (this.def.id === 'chicken') {
      const beakMat = new THREE.MeshLambertMaterial({ color: c.beak });
      const beak = new THREE.Mesh(makeBoxGeo(0.15, 0.15, 0.15), beakMat);
      beak.position.set(0, 1.45, 1.0);
      grp.add(beak);
    } else if (this.def.id === 'pig') {
      const snout = new THREE.Mesh(makeBoxGeo(0.35, 0.25, 0.1), bodyMat);
      snout.position.set(0, 1.4, 1.0);
      grp.add(snout);
    } else if (this.def.id === 'cow') {
      const spotMat = new THREE.MeshLambertMaterial({ color: c.spot });
      const s1 = new THREE.Mesh(makeBoxGeo(0.4, 0.2, 0.4), spotMat);
      s1.position.set(0.3, 1.05, 0.2);
      grp.add(s1);
      const s2 = new THREE.Mesh(makeBoxGeo(0.3, 0.2, 0.3), spotMat);
      s2.position.set(-0.3, 0.9, -0.3);
      grp.add(s2);
    } else if (this.def.id === 'sheep') {
      const woolMat = new THREE.MeshLambertMaterial({ color: c.body });
      const wool = new THREE.Mesh(makeBoxGeo(0.95, 0.65, 1.45), woolMat);
      wool.position.y = 0.92;
      grp.add(wool);
    } else if (isWraith) {
      // Tattered wisp trailing behind, plus a faint glowing halo - reads as
      // "spectral" at a glance instead of just "dark humanoid".
      const wispMat = new THREE.MeshBasicMaterial({ color: c.glow || 0xb266ff, transparent: true, opacity: 0.35 });
      const wisp = new THREE.Mesh(makeBoxGeo(0.4, 0.5, 0.15), wispMat);
      wisp.position.set(0, 0.5, -0.25);
      grp.add(wisp);
      const haloMat = new THREE.MeshBasicMaterial({ color: c.glow || 0xb266ff, wireframe: true, transparent: true, opacity: 0.5 });
      const halo = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.4, 10), haloMat);
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 2.15;
      grp.add(halo);
    }

    grp.traverse((obj) => {
      if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; }
    });

    this.group = grp;
    this.body = body;
    this.head = head;
    this.leg1 = leg1;
    this.leg2 = leg2;
    this.leg3 = leg3;
    this.leg4 = leg4;
  }

  setBaby(on) {
    this.baby = on;
    this.group.scale.setScalar(on ? 0.55 : 1);
  }

  pickWander() {
    const a = Math.random() * Math.PI * 2;
    this.wanderDir.set(Math.cos(a), 0, Math.sin(a));
    this.wanderTimer = 2 + Math.random() * 4;
  }

  // Called when a 'mobsUpdate'/'mobSpawn' broadcast reports this mob's
  // latest server position. update() below lerps toward it every frame.
  applyNetworkUpdate(x, y, z, yaw) {
    this.targetPosition.set(x, y, z);
    this.targetYaw = yaw;
  }

  // Local (solo-mode) melee damage. `fromPos` is the attacker's world
  // position, used to knock the mob away from the hit and, for passive
  // mobs, to flee in that direction for a moment - hostile mobs don't
  // flee, they keep pressing the attack.
  takeDamage(amount, fromPos) {
    if (this.dead || this.networked || this.tamed) return; // your dog cannot be hurt
    this.health = Math.max(0, this.health - amount);
    this.hurtFlashT = HURT_FLASH_DURATION;
    if (fromPos) {
      const away = new THREE.Vector3(this.position.x - fromPos.x, 0, this.position.z - fromPos.z);
      if (away.lengthSq() < 0.0001) away.set(Math.random() - 0.5, 0, Math.random() - 0.5);
      away.normalize();
      this.velocity.x = away.x * 5;
      this.velocity.z = away.z * 5;
      this.velocity.y = 4;
      if (!this.def.hostile) {
        this.wanderDir.copy(away);
        this.wanderTimer = 0.6;
      }
    }
    audio.playHurt();
    if (this.health <= 0) this.dead = true;
  }

  // Shared by both update() and updateNetworked() - a networked mob's
  // hurtFlashT is set by netHurt() (server-relayed 'mobHurt') but was
  // previously only ever decayed/rendered by the non-networked branch,
  // so hitting a mob in multiplayer (every mob, once networked) silently
  // never flashed.
  _updateHurtFlash(dt) {
    if (this.hurtFlashT <= 0) return;
    this.hurtFlashT = Math.max(0, this.hurtFlashT - dt);
    const t = this.hurtFlashT / HURT_FLASH_DURATION;
    this.group.traverse((o) => {
      if (o.isMesh && o.material && o.material.emissive) o.material.emissive.setRGB(t, 0, 0);
    });
  }

  update(dt, world, player) {
    if (this.networked) {
      this.updateNetworked(dt);
      return;
    }

    const playerPos = player ? player.position : null;

    this._updateHurtFlash(dt);

    this.soundTimer -= dt;
    if (this.soundTimer <= 0) {
      if (playerPos && this.position.distanceTo(playerPos) < 20.0) {
        audio.playMobSound(this.def.id);
      }
      this.soundTimer = 8 + Math.random() * 16;
    }

    // Water Buoyancy: Mobs float upward in water!
    const checkBlock = world.getBlockAt(Math.floor(this.position.x), Math.floor(this.position.y), Math.floor(this.position.z));
    this.inWater = isWater(checkBlock);
    // Fire burns animals and monsters too.
    this.burnTimer = checkBlock === BLOCK.FIRE.id ? (this.burnTimer || 0) + dt : 0;
    if (this.burnTimer >= 0.5) {
      this.burnTimer = 0;
      this.health -= 1;
      this.hurtFlashT = HURT_FLASH_DURATION;
      if (this.health <= 0) this.dead = true;
    }

    const pos = this.position;
    const distToPlayer = playerPos ? pos.distanceTo(playerPos) : Infinity;
    const isChasing = this.def.hostile && playerPos && distToPlayer < this.def.aggroRange;

    if (this.tamed) {
      this.followOwner(dt, world, player);
    } else if (isChasing) {
      const dir = new THREE.Vector3(playerPos.x - pos.x, 0, playerPos.z - pos.z);
      if (dir.lengthSq() > 0.0001) dir.normalize();
      const speed = this.def.chaseSpeed || 2.0;
      this.velocity.x = dir.x * speed;
      this.velocity.z = dir.z * speed;
      const angleToPlayer = Math.atan2(dir.x, dir.z);
      this.group.rotation.y = THREE.MathUtils.lerp(this.group.rotation.y, angleToPlayer, dt * 6);

      this.attackCooldownT = Math.max(0, this.attackCooldownT - dt);
      if (distToPlayer < (this.def.attackRange || 1.3) && this.attackCooldownT <= 0
        && clearSight((x, y, z) => world.getBlockAt(x, y, z), { x: pos.x, y: pos.y + 0.9, z: pos.z }, { x: playerPos.x, y: playerPos.y + 0.9, z: playerPos.z })) {
        this.attackCooldownT = 1.0;
        if (player && player.takeDamage) {
          player.takeDamage(this.def.attackDamage || 2, this.def.name);
          if (player.velocity) {
            player.velocity.x += dir.x * 4;
            player.velocity.z += dir.z * 4;
            player.velocity.y = Math.max(player.velocity.y, 3);
          }
        }
      }
    } else {
      this.wanderTimer -= dt;
      if (this.wanderTimer <= 0) this.pickWander();
      const speed = this.inWater ? 0.9 : 1.4;
      this.velocity.x = this.wanderDir.x * speed;
      this.velocity.z = this.wanderDir.z * speed;

      if (distToPlayer < 7.0 && playerPos) {
        const angleToPlayer = Math.atan2(playerPos.x - pos.x, playerPos.z - pos.z);
        this.group.rotation.y = THREE.MathUtils.lerp(this.group.rotation.y, angleToPlayer, dt * 4);
      } else if (Math.abs(this.velocity.x) + Math.abs(this.velocity.z) > 0.05) {
        const yaw = Math.atan2(this.wanderDir.x, this.wanderDir.z);
        this.group.rotation.y = yaw;
      }
    }

    if (this.inWater) {
      this.velocity.y = Math.min(3.0, this.velocity.y + 20 * dt);
    } else {
      this.velocity.y += MOB_GRAVITY * dt;
    }

    // Auto-step: with no real pathfinding, a mob walking into a single
    // low block (a hedge of leaves, a 1-tall ledge) would otherwise just
    // push against it forever (chasing) or instantly reverse (wandering,
    // which looks like nervous twitching against every little bump). A
    // grounded mob blocked at foot height but clear one block up hops -
    // cheap, but covers the vast majority of terrain snags.
    const blockedX = this.collidesAt(world, pos.x + this.velocity.x * dt, pos.y, pos.z);
    const blockedZ = this.collidesAt(world, pos.x, pos.y, pos.z + this.velocity.z * dt);
    if ((blockedX || blockedZ) && this.onGround) {
      const clearAbove = !this.collidesAt(world, pos.x + this.velocity.x * dt, pos.y + 1.05, pos.z)
        && !this.collidesAt(world, pos.x, pos.y + 1.05, pos.z + this.velocity.z * dt);
      if (clearAbove) {
        this.velocity.y = 6.2;
        this.onGround = false;
      }
    }

    const newX = pos.x + this.velocity.x * dt;
    if (!this.collidesAt(world, newX, pos.y, pos.z)) pos.x = newX;
    else if (!isChasing) this.wanderDir.x *= -1;

    const newZ = pos.z + this.velocity.z * dt;
    if (!this.collidesAt(world, pos.x, pos.y, newZ)) pos.z = newZ;
    else if (!isChasing) this.wanderDir.z *= -1;

    const newY = pos.y + this.velocity.y * dt;
    if (!this.collidesAt(world, pos.x, newY, pos.z)) {
      pos.y = newY;
      this.onGround = false;
    } else {
      if (this.velocity.y < 0) this.onGround = true;
      this.velocity.y = 0;
    }

    const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this._animateLegs(dt, this.inWater, hSpeed);
    this.group.position.copy(this.position);
  }

  followOwner(dt, world, player) {
    const step = petStep(this.position, player.position, this.foes || [], this.sitting);
    if (step.jumpTo && player.onGround && !this.collidesAt(world, step.jumpTo.x, step.jumpTo.y, step.jumpTo.z)) {
      this.position.set(step.jumpTo.x, step.jumpTo.y, step.jumpTo.z);
      this.velocity.set(0, 0, 0);
    }
    this.velocity.x = step.vx;
    this.velocity.z = step.vz;
    if (step.vx || step.vz) this.group.rotation.y = Math.atan2(step.vx, step.vz);
    this.attackCooldownT = Math.max(0, this.attackCooldownT - dt);
    if (step.foe && this.attackCooldownT <= 0) {
      this.attackCooldownT = PET_BITE_SECONDS;
      step.foe.mob.takeDamage(PET_DAMAGE, this.position);
      audio.playMobSound('dog');
    }
  }

  // Smoothly interpolates toward the last server-reported position/yaw
  // instead of running local AI - mirrors RemotePlayer's approach so every
  // client sees the same shared animal in the same place.
  updateNetworked(dt) {
    this._updateHurtFlash(dt);

    const distSq = this.position.distanceToSquared(this.targetPosition);
    const lerpT = distSq > 36 ? 1 : Math.min(1, dt * 10);
    const movedDist = Math.sqrt(distSq) * lerpT;
    this.position.lerp(this.targetPosition, lerpT);

    let dYaw = this.targetYaw - this.group.rotation.y;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.group.rotation.y += dYaw * Math.min(1, dt * 8);

    this.inWater = false;
    this._animateLegs(dt, false, movedDist / Math.max(dt, 1e-4));
    this.group.position.copy(this.position);
  }

  // `speed` is the mob's actual current horizontal speed (blocks/sec), not
  // a fixed animation rate - previously this used wall-clock time directly
  // (performance.now() * a constant), so a mob standing still mid-turn, one
  // slowly wandering, and one at full chase speed all cycled their legs at
  // the exact same rate. Real legged movement's stride rate scales with how
  // fast you're actually going (and stops when you stop) - phase now
  // advances by dt*speed instead, so faster movement genuinely reads as
  // faster, and a stationary mob's legs settle instead of endlessly cycling.
  _animateLegs(dt, inWater, speed = 0) {
    if (speed < 0.05) return;
    this._legPhase += dt * speed * (inWater ? 1.6 : 2.6);
    const t = this._legPhase;
    if (this.leg1) this.leg1.rotation.x = Math.sin(t) * 0.6;
    if (this.leg2) this.leg2.rotation.x = -Math.sin(t) * 0.6;
    if (this.leg3) this.leg3.rotation.x = -Math.sin(t) * 0.6;
    if (this.leg4) this.leg4.rotation.x = Math.sin(t) * 0.6;
  }

  collidesAt(world, x, y, z) {
    const half = 0.45;
    const minX = Math.floor(x - half);
    const maxX = Math.floor(x + half);
    const minY = Math.floor(y);
    const maxY = Math.floor(y + 1.7);
    const minZ = Math.floor(z - half);
    const maxZ = Math.floor(z + half);
    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          if (blocksMob(world.getBlockAt(bx, by, bz), world.getBlockAt(bx, by - 1, bz))) return true;
        }
      }
    }
    return false;
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }
}

const isLoaded = (world, p) => !!world.getChunk(Math.floor(p.x / CHUNK_SIZE), Math.floor(p.z / CHUNK_SIZE));

export class MobManager {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.mobs = [];
    this.spawnTimer = 0;

    // Set by main.js once ItemManager exists, so a killed mob can drop loot
    // without MobManager needing to know about item drops at construction
    // time (MobManager is built before ItemManager in Game's constructor).
    this.itemManager = null;

    // Multiplayer flips this on: the server is authoritative for mob
    // population/movement (see server/index.js), so local spawning/despawn-
    // by-distance and per-client AI must stop - otherwise every player
    // would see their own independently-simulated animals instead of one
    // shared population. Networked mobs are looked up by server id.
    this.networked = false;
    this.netMobs = new Map(); // server id -> Mob

    this._tmpVec = new THREE.Vector3();
  }

  setNetworked(on) {
    this.networked = on;
    if (on) this.clearLocal();
  }

  // Removes any locally-spawned (solo-mode) mobs. Needed when a session
  // that already spawned decorative mobs (start() always does, before the
  // player has chosen multiplayer) switches into a networked session.
  clearLocal() {
    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const m = this.mobs[i];
      this.scene.remove(m.group);
      m.dispose();
    }
    this.mobs.length = 0;
  }

  netGrow(id) {
    this.netMobs.get(id)?.setBaby(false);
  }

  savedPets() {
    return this.mobs.filter((m) => m.mine && !m.dead).map((m) => ({
      x: m.position.x, y: m.position.y, z: m.position.z, sitting: !!m.sitting,
    }));
  }

  spawnDog(x, y, z, tamed = false, sitting = false) {
    const mob = new Mob('DOG', new THREE.Vector3(x, y, z));
    mob.kept = true;
    if (tamed) mob.setTame(true, sitting);
    this.scene.add(mob.group);
    this.mobs.push(mob);
    return mob;
  }

  netSpawn(id, type, x, y, z, yaw = 0, baby = false) {
    if (this.netMobs.has(id)) return;
    const pos = new THREE.Vector3(x, y, z);
    const mob = new Mob(type, pos, { networked: true, id });
    mob.targetPosition.set(x, y, z);
    mob.targetYaw = yaw;
    mob.group.position.copy(pos);
    mob.group.rotation.y = yaw;
    if (baby) mob.setBaby(true);
    this.scene.add(mob.group);
    this.netMobs.set(id, mob);
  }

  netUpdate(id, x, y, z, yaw) {
    const mob = this.netMobs.get(id);
    if (mob) mob.applyNetworkUpdate(x, y, z, yaw);
  }

  netDespawn(id) {
    const mob = this.netMobs.get(id);
    if (!mob) return;
    this.scene.remove(mob.group);
    mob.dispose();
    this.netMobs.delete(id);
  }

  // netHurt: a networked mob was damaged (server-relayed), used purely for
  // the hurt-flash visual - health itself stays server-authoritative.
  netHurt(id) {
    const mob = this.netMobs.get(id);
    if (mob) mob.hurtFlashT = HURT_FLASH_DURATION;
  }

  spawnNear(playerPos, count = 15, sunIntensity = 1) {
    if (this.networked) return;
    for (let i = 0; i < count; i++) this.spawnOne(playerPos, sunIntensity);
  }

  spawnOne(playerPos, sunIntensity = 1) {
    const type = pickMobType(sunIntensity);
    const angle = Math.random() * Math.PI * 2;
    const dist = 5 + Math.random() * 18;
    const wx = playerPos.x + Math.cos(angle) * dist;
    const wz = playerPos.z + Math.sin(angle) * dist;
    const groundY = this.world.getHeightAt(wx, wz);
    if (groundY <= 14 || groundY >= 45) return;
    const pos = new THREE.Vector3(wx + 0.5, groundY + 1.0, wz + 0.5);
    const mob = new Mob(type, pos);
    this.scene.add(mob.group);
    this.mobs.push(mob);
  }

  // Explicit, non-random villager spawn - called once per house when a
  // village is built (see main.js's start()), never through the ambient
  // spawnOne/pickMobType path above (villagers are flagged noAmbientSpawn).
  // `professionKey` is one of VILLAGER_PROFESSIONS's keys (e.g. 'FARMER').
  spawnVillager(x, y, z, professionKey) {
    if (this.networked) return null;
    const pos = new THREE.Vector3(x, y, z);
    const mob = new Mob('VILLAGER', pos, { profession: professionKey });
    this.scene.add(mob.group);
    this.mobs.push(mob);
    return mob;
  }

  // Raycasts the local (solo-mode) mob population for melee targeting -
  // simple ray-vs-sphere test against each live mob's chest-height center,
  // good enough at melee range without needing full hitbox geometry.
  // `filter(mob) => bool` optionally restricts which mobs are eligible - used
  // by main.js's villager-trade interaction to raycast only villagers,
  // without duplicating this ray-vs-sphere math for a second entity type.
  raycastLocal(origin, dir, maxDist = 3.5, filter = null) {
    let best = null;
    let bestDist = Infinity;
    for (const m of this.mobs) {
      if (m.dead) continue;
      if (filter ? !filter(m) : m.tamed) continue; // a swing goes past your own dog
      const center = this._tmpVec.set(m.position.x, m.position.y + 0.9, m.position.z);
      const toCenter = center.clone().sub(origin);
      const proj = toCenter.dot(dir);
      if (proj < 0 || proj > maxDist) continue;
      const closest = origin.clone().addScaledVector(dir, proj);
      if (closest.distanceTo(center) < 0.9 && proj < bestDist) {
        best = m;
        bestDist = proj;
      }
    }
    return best ? { mob: best, dist: bestDist } : null;
  }

  update(dt, player, sunIntensity = 1) {
    if (this.networked) {
      for (const mob of this.netMobs.values()) mob.update(dt, this.world, player);
      return;
    }
    const playerPos = player.position;
    stepBreeding(this.mobs, dt, (type, a, b) => {
      if (this.mobs.filter((m) => m.kept).length >= MAX_KEPT_ANIMALS) return;
      const baby = new Mob(type, a.position.clone().lerp(b.position, 0.5));
      baby.kept = true;
      baby.growLeft = 120;
      baby.setBaby(true);
      this.scene.add(baby.group);
      this.mobs.push(baby);
    }, (m) => m.setBaby(false));
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0 && this.mobs.length < 30) {
      this.spawnOne(playerPos, sunIntensity);
      this.spawnTimer = 2 + Math.random() * 4;
    }
    const foes = this.mobs.filter((m) => m.def.hostile && !m.dead)
      .map((mob) => ({ x: mob.position.x, y: mob.position.y, z: mob.position.z, mob }));
    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const m = this.mobs[i];
      // Where the world is not loaded nothing would hold a dog up: one that was
      // told to sit waits, one that follows comes to you.
      if (m.tamed && !isLoaded(this.world, m.position)) {
        if (!m.sitting && player.onGround) m.position.set(player.position.x + 1, player.position.y, player.position.z + 1);
        continue;
      }
      m.foes = foes;
      m.update(dt, this.world, player);

      if (m.dead) {
        if (m.def.loot && this.itemManager && !m.baby) {
          for (const entry of m.def.loot) {
            const count = entry.min + Math.floor(Math.random() * (entry.max - entry.min + 1));
            for (let d = 0; d < count; d++) this.itemManager.spawnDrop(entry.id, m.position);
          }
        }
        this.scene.remove(m.group);
        m.dispose();
        this.mobs.splice(i, 1);
        continue;
      }

      // Villagers are anchored to a specific village, potentially far from
      // wherever the player currently is (villages sit well outside normal
      // view distance - see main.js's chunkBounds protection for the same
      // issue on the chunks themselves) - without this exemption, every
      // villager spawned at world-gen time was deleted on the very first
      // update() tick after loop() started, since 100% of them started out
      // beyond the ambient-wildlife despawn radius below.
      if (m.def.id === 'villager' || m.kept) continue;

      const dx = m.position.x - playerPos.x;
      const dz = m.position.z - playerPos.z;
      // Beyond the far end of the fog, or mobs visibly vanish instead of fading out.
      const gone = VIEW_DISTANCE * CHUNK_SIZE + 4;
      if (dx * dx + dz * dz > gone * gone) {
        this.scene.remove(m.group);
        m.dispose();
        this.mobs.splice(i, 1);
      }
    }
  }
}
