// Cast a rod at water, wait for the bobber to dip, and pull while it does.
import * as THREE from 'three';
import { BLOCK, getBlock, isWater } from './blocks.js';
import { raycastBlocks } from './raycast.js';
import { audio } from './audio.js';

const CAST_REACH = 12;
const LOSE_AT = 16;                 // walking this far pulls the line out of the water
const WAIT_SECONDS = [3, 10];
const BITE_SECONDS = 1.6;           // how long there is to pull

export function catchFrom(random = Math.random) {
  const r = random();
  if (r < 0.02) return BLOCK.DIAMOND.id;
  if (r < 0.07) return BLOCK.IRON_INGOT.id;
  return BLOCK.RAW_FISH.id;
}

export class Fishing {
  constructor(game) {
    this.game = game;
    this.cast = null;
    this.bobber = new THREE.Group();
    const top = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.18), new THREE.MeshLambertMaterial({ color: 0xd63031 }));
    const bottom = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.18), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    top.position.y = 0.05;
    bottom.position.y = -0.05;
    this.bobber.add(top, bottom);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xeeeeee }));
    this.line.frustumCulled = false;
    this.bobber.visible = this.line.visible = false;
    game.scene.add(this.bobber, this.line);
  }

  _holdingRod() {
    const held = this.game.inventory.getSelectedItem();
    return !!held && !!getBlock(held.id)?.fishingRod;
  }

  _wait() {
    const [min, max] = WAIT_SECONDS;
    return (min + Math.random() * (max - min)) * (this.game.creation.raining ? 0.6 : 1); // fish bite better in rain
  }

  stop() {
    this.cast = null;
    this.bobber.visible = this.line.visible = false;
  }

  /** Right click with the rod. False when there was nothing for it to do. */
  use() {
    if (!this._holdingRod()) return false;
    if (this.cast) { this._pull(); return true; }
    const { game } = this;
    const dir = new THREE.Vector3();
    game.camera.getWorldDirection(dir);
    const hit = raycastBlocks(game.world, game.camera.position, dir, CAST_REACH, { water: true });
    if (!hit || !isWater(hit.blockId)) return false;
    let { y } = hit;
    while (isWater(game.world.getBlockAt(hit.x, y + 1, hit.z))) y++;
    this.cast = { x: hit.x + 0.5, y: y + 0.92, z: hit.z + 0.5, wait: this._wait(), bite: 0, age: 0 };
    this.bobber.visible = this.line.visible = true;
    this.bobber.position.set(this.cast.x, this.cast.y, this.cast.z);
    audio.playSplash();
    game.creation.say('Line cast. Wait for the float to dip, then right-click.');
    return true;
  }

  _pull() {
    const { game } = this;
    const { cast } = this;
    if (cast.bite > 0) {
      const id = catchFrom();
      game.inventory.addItem(id, 1);
      game.updateHotbarUI();
      audio.playPickup();
      game.creation.say(id === BLOCK.RAW_FISH.id ? 'You caught a fish!' : `Treasure! You pulled up: ${getBlock(id).name}.`);
      game.guide?.note('fish');
    } else game.creation.say('Pulled in too early.');
    audio.playSplash();
    this.stop();
  }

  update(dt) {
    const { cast, game } = this;
    if (!cast) return;
    const p = game.player.position;
    if (!this._holdingRod() || game.player.isDead || game.vehicles.active || Math.hypot(cast.x - p.x, cast.z - p.z) > LOSE_AT
      || !isWater(game.world.getBlockAt(Math.floor(cast.x), Math.floor(cast.y), Math.floor(cast.z)))) {
      this.stop();
      return;
    }
    cast.age += dt;
    if (cast.bite > 0) {
      cast.bite -= dt;
      if (cast.bite <= 0) { cast.wait = this._wait(); game.creation.say('It got away.'); }
    } else {
      cast.wait -= dt;
      if (cast.wait <= 0) {
        cast.bite = BITE_SECONDS;
        audio.playSplash();
        game.particles.burst(new THREE.Vector3(cast.x, cast.y + 0.2, cast.z), 0xaecbe8, 14);
        game.creation.say('A bite! Right-click now!');
      }
    }
    this.bobber.position.y = cast.y + (cast.bite > 0 ? -0.18 : Math.sin(cast.age * 2.5) * 0.025);
    // The line runs from the rod's tip, low on the right of the view.
    const tip = new THREE.Vector3(0.36, 0.03, -0.9).applyQuaternion(game.camera.quaternion).add(game.camera.position);
    const array = this.line.geometry.attributes.position.array;
    array.set([tip.x, tip.y, tip.z, this.bobber.position.x, this.bobber.position.y, this.bobber.position.z]);
    this.line.geometry.attributes.position.needsUpdate = true;
  }
}
