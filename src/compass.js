// Two arrows at the top of the screen: the way home (your bed, or where you
// started) and the way back to where you died, for as long as the dropped items
// last. It only shows what you are far enough from to need.
import { SPAWN_PLAZA } from './world.js';

const ITEMS_LAST = 300; // seconds, as long as dropped items do
const HOME_FROM = 25;   // blocks: nearer than this you can see it
const THERE = 3;        // close enough to have found the death spot

export class Compass {
  constructor(game) {
    this.game = game;
    this.death = null;
    this._clock = 0;
  }

  died() {
    const p = this.game.player.position;
    this.death = { x: p.x, z: p.z, left: ITEMS_LAST };
  }

  home() {
    const bed = this.game.inventory.bed;
    return bed ? { x: bed[0] + 0.5, z: bed[2] + 0.5 } : SPAWN_PLAZA;
  }

  update(dt) {
    if (this.death) {
      this.death.left -= dt;
      if (this.death.left <= 0) this.death = null;
    }
    this._clock -= dt;
    if (this._clock > 0) return;
    this._clock = 0.1;
    const { game } = this;
    const off = game.arcadeMode || game.player.isDead;
    this._point('compassHome', off ? null : this.home(), HOME_FROM);
    if (this._point('compassDeath', off ? null : this.death, 0) < THERE) this.death = null;
  }

  // Turns the arrow towards `target` as seen from where the player looks; returns the distance.
  _point(id, target, showFrom) {
    const el = document.getElementById(id);
    const { position: p, yaw } = this.game.player;
    const dx = target ? target.x - p.x : 0, dz = target ? target.z - p.z : 0;
    const far = target ? Math.hypot(dx, dz) : Infinity;
    if (!el) return far;
    el.classList.toggle('hidden', !target || far < showFrom);
    if (!target) return far;
    const ahead = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
    const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    el.querySelector('.arrow').style.transform = `rotate(${Math.atan2(right, ahead)}rad)`;
    el.querySelector('.dist').textContent = `${Math.round(far)} m`;
    return far;
  }
}
