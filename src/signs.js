// The writing on signs: one textured plane in front of each sign's board.
import * as THREE from 'three';
import { getBlock, DIRS } from './blocks.js';

const WIDTH = 256, HEIGHT = 128;

function textTexture(lines) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH; canvas.height = HEIGHT;
  const g = canvas.getContext('2d');
  g.fillStyle = '#1c1206';
  g.font = 'bold 26px monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const top = HEIGHT / 2 - (lines.length - 1) * 15;
  lines.forEach((line, i) => g.fillText(line, WIDTH / 2, top + i * 30, WIDTH - 8));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class SignLayer {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world; // () => the current World
    this.signs = new Map(); // "x,y,z" -> { lines, mesh }
    this.geometry = new THREE.PlaneGeometry(0.96, 0.48);
    this.clock = 0;
  }

  lines(x, y, z) {
    return this.signs.get(`${x},${y},${z}`)?.lines || [];
  }

  set(key, lines) {
    this.remove(key);
    if (!lines?.length) return;
    const material = new THREE.MeshBasicMaterial({ map: textTexture(lines), transparent: true });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.visible = false;
    this.scene.add(mesh);
    this.signs.set(key, { lines, mesh });
    this._place(key, this.signs.get(key));
  }

  remove(key) {
    const sign = this.signs.get(key);
    if (!sign) return;
    this.scene.remove(sign.mesh);
    sign.mesh.material.map.dispose();
    sign.mesh.material.dispose();
    this.signs.delete(key);
  }

  clear() {
    for (const key of [...this.signs.keys()]) this.remove(key);
  }

  // Shows the text only while its sign is really there, facing the right way.
  _place(key, { mesh }) {
    const [x, y, z] = key.split(',').map(Number);
    const block = getBlock(this.world().getBlockAt(x, y, z));
    mesh.visible = !!block?.sign;
    if (!block?.sign) return;
    const wall = block.attach !== undefined;
    const [dx, , dz] = DIRS[wall ? block.attach : block.facing];
    // Wall signs look away from their wall, standing ones towards `facing`.
    const nx = wall ? -dx : dx, nz = wall ? -dz : dz;
    const out = wall ? -0.5 + 2 / 16 + 0.005 : 1 / 16 + 0.005;
    mesh.position.set(x + 0.5 + nx * out, y + (wall ? 8 : 11) / 16, z + 0.5 + nz * out);
    mesh.rotation.y = Math.atan2(nx, nz);
  }

  update(dt) {
    this.clock += dt;
    if (this.clock < 0.3) return;
    this.clock = 0;
    for (const [key, sign] of this.signs) this._place(key, sign);
  }
}
