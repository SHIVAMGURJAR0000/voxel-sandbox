import * as THREE from 'three';
import { getBlock, BLOCK } from './blocks.js';
import { audio } from './audio.js';

export class ItemEntity {
  constructor(blockId, position, scene) {
    this.blockId = blockId;
    this.blockDef = getBlock(blockId) || BLOCK.STONE;
    this.scene = scene;
    this.position = position.clone();
    this.velocity = new THREE.Vector3(
      (Math.random() - 0.5) * 1.5,
      1.8 + Math.random() * 1.5,
      (Math.random() - 0.5) * 1.5
    );

    this.age = 0;
    this.maxAge = 300; // 5 minutes
    this.collected = false;
    this.inWater = false;

    // Build miniature 3D mesh
    const size = 0.28;
    const geom = new THREE.BoxGeometry(size, size, size);
    const mat = new THREE.MeshLambertMaterial({
      color: this.blockDef.color || 0xffffff,
    });
    this.mesh = new THREE.Mesh(geom, mat);
    this.mesh.position.copy(this.position);
    this.scene.add(this.mesh);

    this.bobPhase = Math.random() * Math.PI * 2;
    this.baseY = this.position.y;
  }

  update(dt, playerPos, inventory, world) {
    if (this.collected) return true;
    this.age += dt;
    if (this.age > this.maxAge) {
      this.dispose();
      return true;
    }

    const currentBlock = world.getBlockAt(Math.floor(this.position.x), Math.floor(this.position.y), Math.floor(this.position.z));
    const isWater = (currentBlock === BLOCK.WATER.id);

    if (isWater) {
      this.inWater = true;
      // Buoyant upward force in water! Items float to top of water surface
      this.velocity.y = Math.min(2.5, this.velocity.y + 16.0 * dt);
      this.velocity.x *= 0.88;
      this.velocity.z *= 0.88;

      const nextPos = this.position.clone().addScaledVector(this.velocity, dt);
      const aboveBlock = world.getBlockAt(Math.floor(nextPos.x), Math.floor(nextPos.y + 0.3), Math.floor(nextPos.z));
      
      // Floating on surface of water
      if (aboveBlock === BLOCK.AIR.id) {
        this.baseY = Math.floor(nextPos.y) + 0.1;
        this.velocity.set(0, 0, 0);
      } else {
        this.position.copy(nextPos);
        this.baseY = this.position.y;
      }
    } else {
      // Normal physics on land / air
      this.inWater = false;
      if (this.velocity.lengthSq() > 0.001) {
        this.velocity.y -= 12 * dt;
        const nextPos = this.position.clone().addScaledVector(this.velocity, dt);

        const checkBlock = world.getBlockAt(Math.floor(nextPos.x), Math.floor(nextPos.y), Math.floor(nextPos.z));
        if (checkBlock !== BLOCK.AIR.id && checkBlock !== BLOCK.WATER.id) {
          this.velocity.set(0, 0, 0);
          this.baseY = Math.floor(nextPos.y) + 1.15;
        } else {
          this.position.copy(nextPos);
          this.baseY = this.position.y;
        }
      }
    }

    // Magnet pull toward player if within 2.2 blocks
    const distToPlayer = this.position.distanceTo(playerPos);
    if (distToPlayer < 2.2) {
      const dir = playerPos.clone().sub(this.position).normalize();
      const pullSpeed = Math.max(4.0, (2.2 - distToPlayer) * 8.0);
      this.position.addScaledVector(dir, pullSpeed * dt);

      if (distToPlayer < 0.6) {
        const added = inventory.addItem(this.blockId, 1);
        if (added) {
          audio.playPickup();
          this.collected = true;
          this.dispose();
          return true;
        }
      }
    } else {
      // Idle bobbing & rotation (gentle water ripple if floating in water)
      const bobSpeed = this.inWater ? 4.5 : 3.0;
      const bobAmp = this.inWater ? 0.05 : 0.08;
      this.bobPhase += dt * bobSpeed;
      this.mesh.rotation.y += dt * (this.inWater ? 1.2 : 2.0);
      this.mesh.position.x = this.position.x;
      this.mesh.position.z = this.position.z;
      this.mesh.position.y = this.baseY + Math.sin(this.bobPhase) * bobAmp;
    }

    if (!this.collected) {
      this.mesh.position.copy(this.position);
    }
    return false;
  }

  dispose() {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      if (this.mesh.geometry) this.mesh.geometry.dispose();
      if (this.mesh.material) this.mesh.material.dispose();
    }
  }
}

export class ItemManager {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.items = [];
  }

  spawnDrop(blockId, position) {
    if (blockId === BLOCK.AIR.id || blockId === BLOCK.WATER.id || blockId === BLOCK.BEDROCK.id) return;

    if (blockId === BLOCK.LEAVES.id && Math.random() < 0.15) {
      this.items.push(new ItemEntity(BLOCK.APPLE.id, position, this.scene));
    }

    this.items.push(new ItemEntity(blockId, position, this.scene));
  }

  update(dt, playerPos, inventory) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const dead = this.items[i].update(dt, playerPos, inventory, this.world);
      if (dead) {
        this.items.splice(i, 1);
      }
    }
  }
}
