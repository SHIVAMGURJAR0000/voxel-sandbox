// Rain around the player: it builds from a drizzle, leans with the wind,
// splashes where it lands and, at its heaviest, brings lightning. A drop stops
// at the first block under the sky, so it stays dry under a roof or in a cave.
import * as THREE from 'three';
import { BLOCK } from './blocks.js';
import { CHUNK_SIZE, CHUNK_HEIGHT } from './chunkConsts.js';
import { audio } from './audio.js';

const DROPS = 3600;        // in a downpour; a drizzle shows a few of them
const REACH = 20;          // blocks to each side
const TOP = 16;            // drops start this far above the eyes
const SPEED = 24;
const SPLASHES = 700;
const STORM = 0.75;        // heavier than this and lightning starts

export class Rain {
  constructor(scene) {
    this.scene = scene;
    this.level = 0;        // 0 dry .. 1 pouring
    this.flash = 0;        // how much a strike lights the sky right now
    this.time = 0;
    this.wind = { x: 0, z: 0 };

    this.drops = Array.from({ length: DROPS }, () => ({
      x: 0, y: -1000, z: 0, speed: 0.8 + Math.random() * 0.4, length: 0.35 + Math.random() * 0.55,
    }));
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DROPS * 6), 3));
    // Each streak is bright at the drop and fades away behind it.
    const colors = new Float32Array(DROPS * 8);
    for (let i = 0; i < DROPS; i++) colors.set([0.75, 0.83, 0.95, 0.7, 0.75, 0.83, 0.95, 0], i * 8);
    lines.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    this.lines = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));

    this.splashes = Array.from({ length: SPLASHES }, () => ({ x: 0, y: -1000, z: 0, vx: 0, vy: 0, vz: 0, left: 0 }));
    this._nextSplash = 0;
    const points = new THREE.BufferGeometry();
    points.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPLASHES * 3).fill(-1000), 3));
    this.spray = new THREE.Points(points, new THREE.PointsMaterial({
      color: 0xd5e6f8, size: 0.07, transparent: true, opacity: 0.75, depthWrite: false,
    }));

    this.bolt = new THREE.Group();
    this.boltPiece = new THREE.BoxGeometry(1, 1, 1);
    this.boltPaint = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.9, 2.8), fog: false, toneMapped: false });
    this.boltLeft = 0;
    this.nextStrike = 4;

    for (const o of [this.lines, this.spray, this.bolt]) { o.frustumCulled = false; o.visible = false; scene.add(o); }
    this.roofs = new Map(); // "x,z" -> { y: height the rain reaches down to, until }
  }

  // The top of the highest block in this column: rain goes no lower.
  roof(world, x, z) {
    const key = `${x},${z}`;
    let known = this.roofs.get(key);
    if (!known || known.until < this.time) { // blocks come and go: look again now and then
      let y = CHUNK_HEIGHT - 1;
      while (y > 0 && world.getBlockAt(x, y, z) === BLOCK.AIR.id) y--;
      // Not all at once, or every column would be looked up in the same frame.
      known = { y: y + 1, until: this.time + 0.6 + Math.random() };
      this.roofs.set(key, known);
    }
    return known.y;
  }

  /** `raining` is the weather; `overcast` says how far the clouds have closed. */
  update(dt, world, eye, raining, overcast = 1) {
    this.time += dt;
    // Downpours and lulls, never the same strength for long.
    const gust = 0.74 + 0.2 * Math.sin(this.time * 0.11) + 0.12 * Math.sin(this.time * 0.047 + 2);
    const want = raining && overcast > 0.45 ? Math.min(1, gust) : 0; // the clouds come first
    const most = dt / (want > this.level ? 9 : 7);
    this.level += Math.max(-most, Math.min(most, want - this.level));
    const turn = this.time * 0.02;
    const blow = this.level * (3.5 + 2 * Math.sin(this.time * 0.31));
    this.wind.x = Math.cos(turn) * blow;
    this.wind.z = Math.sin(turn) * blow;

    const under = this.level > 0 && this.roof(world, Math.floor(eye.x), Math.floor(eye.z)) > eye.y + 0.5;
    audio.rain(this.level * (under ? 0.6 : 1), under);
    if (under && Math.random() < this.level * dt * 14) audio.playDrip(); // patter on the roof
    this.lines.visible = this.level > 0.01;

    if (this.roofs.size > 6000) this.roofs.clear(); // left behind as you walk
    if (this.lines.visible) this._fall(dt, world, eye);
    this._splash(dt);
    this._lightning(dt, world, eye, raining, under);
  }

  _fall(dt, world, eye) {
    const { x: wx, z: wz } = this.wind;
    const attribute = this.lines.geometry.attributes.position;
    const array = attribute.array;
    const showing = Math.floor(DROPS * this.level);
    for (let i = 0; i < showing; i++) {
      const d = this.drops[i];
      const fall = SPEED * d.speed * dt;
      d.x += wx * dt; d.y -= fall; d.z += wz * dt;
      let gone = Math.abs(d.x - eye.x) > REACH || Math.abs(d.z - eye.z) > REACH || d.y < eye.y - 22;
      if (!gone) {
        const floor = this.roof(world, Math.floor(d.x), Math.floor(d.z));
        if (d.y < floor) {
          gone = true;
          // Landed from above (not blown into a wall's side): it splashes.
          if (i % 2 === 0 && floor - d.y <= fall + 0.3 && Math.abs(d.x - eye.x) < 13 && Math.abs(d.z - eye.z) < 13) {
            this._hit(d.x, floor, d.z);
          }
        }
      }
      if (gone) {
        // More of them close by, where each one can be seen.
        const reach = i % 3 ? REACH : 8;
        d.x = eye.x + (Math.random() * 2 - 1) * reach - wx * 0.3;
        d.z = eye.z + (Math.random() * 2 - 1) * reach - wz * 0.3;
        d.y = eye.y - 4 + Math.random() * (TOP + 4);
        if (d.y < this.roof(world, Math.floor(d.x), Math.floor(d.z))) d.y = -1000; // under cover: try again next frame
      }
      const back = d.length / SPEED;
      const at = i * 6;
      array[at] = d.x; array[at + 1] = d.y; array[at + 2] = d.z;
      array[at + 3] = d.x - wx * back; array[at + 4] = d.y + d.length; array[at + 5] = d.z - wz * back;
    }
    this.lines.geometry.setDrawRange(0, showing * 2);
    attribute.needsUpdate = true;
  }

  _hit(x, y, z) {
    for (let i = 0; i < 3; i++) {
      const s = this.splashes[this._nextSplash];
      this._nextSplash = (this._nextSplash + 1) % SPLASHES;
      const a = Math.random() * Math.PI * 2;
      Object.assign(s, {
        x, y: y + 0.03, z, vx: Math.cos(a) * 0.9, vy: 1.2 + Math.random(), vz: Math.sin(a) * 0.9, left: 0.16 + Math.random() * 0.08,
      });
    }
  }

  _splash(dt) {
    const attribute = this.spray.geometry.attributes.position;
    const array = attribute.array;
    let live = false;
    for (let i = 0; i < SPLASHES; i++) {
      const s = this.splashes[i];
      s.left -= dt;
      if (s.left > 0) {
        live = true;
        s.vy -= 14 * dt;
        s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
        array[i * 3] = s.x; array[i * 3 + 1] = s.y; array[i * 3 + 2] = s.z;
      } else array[i * 3 + 1] = -1000;
    }
    this.spray.visible = live;
    attribute.needsUpdate = true;
  }

  // ---- lightning -------------------------------------------------------------
  // Light and noise only: it never burns what you have built.

  _lightning(dt, world, eye, raining, under) {
    this.flash = Math.max(0, this.flash - dt * 3);
    if (this.boltLeft > 0) {
      this.boltLeft -= dt;
      // It flickers: on, off, on.
      this.bolt.visible = this.boltLeft > 0.22 || (this.boltLeft > 0 && this.boltLeft < 0.13);
      if (this.boltLeft <= 0) this.bolt.clear();
    }
    if (!raining || this.level < STORM) return;
    this.nextStrike -= dt;
    if (this.nextStrike > 0) return;
    this.nextStrike = 7 + Math.random() * 15;
    this.strike(world, eye, under);
  }

  strike(world, eye, under = false) {
    const angle = Math.random() * Math.PI * 2;
    const far = 30 + Math.random() * 70;
    const x = eye.x + Math.cos(angle) * far, z = eye.z + Math.sin(angle) * far;
    const floor = world.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE))
      ? this.roof(world, Math.floor(x), Math.floor(z)) : eye.y - 6;
    const jag = (spread) => (Math.random() * 2 - 1) * spread;
    const top = new THREE.Vector3(x + jag(12), floor + 65, z + jag(12));
    const end = new THREE.Vector3(x, floor, z);
    this.bolt.clear();
    let from = top;
    for (let i = 1; i <= 14; i++) {
      const to = i === 14 ? end : top.clone().lerp(end, i / 14).add(new THREE.Vector3(jag(3), jag(1.5), jag(3)));
      this._piece(from, to, 0.45);
      if (i % 4 === 2) { // a side branch
        let twig = to;
        for (let j = 0; j < 3; j++) {
          const next = twig.clone().add(new THREE.Vector3(jag(5), -3 - Math.random() * 3, jag(5)));
          this._piece(twig, next, 0.14);
          twig = next;
        }
      }
      from = to;
    }
    this.boltLeft = 0.34;
    this.flash = under ? 0.3 : 1;
    audio.playThunder(far, under); // the sound arrives after the light
  }

  _piece(from, to, width) {
    const along = to.clone().sub(from);
    const piece = new THREE.Mesh(this.boltPiece, this.boltPaint);
    piece.position.copy(from).addScaledVector(along, 0.5);
    piece.scale.set(width, along.length(), width);
    piece.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize());
    this.bolt.add(piece);
  }
}
