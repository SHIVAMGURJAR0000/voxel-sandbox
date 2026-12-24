// A map of where you have been, drawn from above. N opens it, the wheel zooms.
import { BLOCK, getBlockColor, isWater } from './blocks.js';
import { CHUNK_SIZE, CHUNK_HEIGHT } from './chunkConsts.js';
import { TAJ_SITE } from './world.js';

const STORE_KEY = 'voxel_map';
const MAX_CHUNKS = 800;
const LOOK = 3;               // chunks around you that get drawn onto the map
const ZOOMS = [1, 2, 4, 8];   // pixels a block
const SIZE = 560;

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export class WorldMap {
  constructor(game) {
    this.game = game;
    this.chunks = new Map(); // "cx,cz" -> Uint8Array of RGB565, two bytes a cell
    this.pictures = new Map(); // "cx,cz" -> 16x16 canvas
    this.zoom = 1;
    this.open = false;
    this._scanIn = 0;
    this._queue = [];
    this._drawIn = 0;
    this._saveIn = 10;
    this._dirty = false;
    this._loaded = false;

    this.root = document.createElement('div');
    this.root.id = 'worldMap';
    this.root.className = 'hidden';
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = SIZE;
    const caption = document.createElement('div');
    caption.textContent = 'Map: north is up. Mouse wheel zooms, N closes.';
    this.root.append(this.canvas, caption);
    document.body.appendChild(this.root);
    document.addEventListener('wheel', (e) => {
      if (this.open) this.zoom = Math.max(0, Math.min(ZOOMS.length - 1, this.zoom + (e.deltaY < 0 ? 1 : -1)));
    });
  }

  toggle() {
    this.open = !this.open;
    this.root.classList.toggle('hidden', !this.open);
    this._drawIn = 0;
  }

  // Solo play remembers the map; a room's map lasts as long as the visit.
  _load() {
    this._loaded = true;
    if (this.game.multiplayer) return;
    try {
      for (const [key, text] of Object.entries(JSON.parse(localStorage.getItem(STORE_KEY)) || {})) {
        this.chunks.set(key, fromBase64(text));
      }
    } catch { /* a damaged map is simply drawn again */ }
  }

  _save() {
    this._dirty = false;
    if (this.game.multiplayer) return;
    const out = {};
    for (const [key, bytes] of this.chunks) out[key] = toBase64(bytes);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(out)); } catch { /* storage full: keep playing */ }
  }

  _scanChunk(cx, cz) {
    const { world } = this.game;
    if (!world.getChunk(cx, cz)) return;
    const bytes = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * 2);
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const x = cx * CHUNK_SIZE + lx, z = cz * CHUNK_SIZE + lz;
        let y = CHUNK_HEIGHT - 1;
        let id = world.getBlockAt(x, y, z);
        while (y > 0 && id === BLOCK.AIR.id) id = world.getBlockAt(x, --y, z);
        const color = getBlockColor(id, 'top');
        // Higher ground is lighter, so hills and buildings stand out.
        const shade = isWater(id) ? 1 : Math.max(0.6, Math.min(1.35, 1 + (y - 24) * 0.018));
        const r = Math.min(255, ((color >> 16) & 255) * shade);
        const g = Math.min(255, ((color >> 8) & 255) * shade);
        const b = Math.min(255, (color & 255) * shade);
        const packed = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
        const i = (lz * CHUNK_SIZE + lx) * 2;
        bytes[i] = packed >> 8;
        bytes[i + 1] = packed & 255;
      }
    }
    const key = `${cx},${cz}`;
    this.chunks.delete(key); // newest at the end, so the oldest are dropped first
    this.chunks.set(key, bytes);
    this.pictures.delete(key);
    while (this.chunks.size > MAX_CHUNKS) {
      const oldest = this.chunks.keys().next().value;
      this.chunks.delete(oldest);
      this.pictures.delete(oldest);
    }
    this._dirty = true;
  }

  _picture(key) {
    let canvas = this.pictures.get(key);
    if (canvas) return canvas;
    const bytes = this.chunks.get(key);
    canvas = document.createElement('canvas');
    canvas.width = canvas.height = CHUNK_SIZE;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(CHUNK_SIZE, CHUNK_SIZE);
    for (let i = 0; i < CHUNK_SIZE * CHUNK_SIZE; i++) {
      const packed = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
      image.data.set([(packed >> 11) << 3, ((packed >> 5) & 63) << 2, (packed & 31) << 3, 255], i * 4);
    }
    ctx.putImageData(image, 0, 0);
    this.pictures.set(key, canvas);
    return canvas;
  }

  update(dt) {
    if (!this._loaded) this._load();
    this._scanIn -= dt;
    if (this._scanIn <= 0 && !this.game.arcadeMode) {
      // One chunk at a time, so it costs nothing you would notice.
      this._scanIn = 0.1;
      if (!this._queue.length) {
        const px = Math.floor(this.game.player.position.x / CHUNK_SIZE);
        const pz = Math.floor(this.game.player.position.z / CHUNK_SIZE);
        for (let dx = -LOOK; dx <= LOOK; dx++) for (let dz = -LOOK; dz <= LOOK; dz++) this._queue.push([px + dx, pz + dz]);
      }
      this._scanChunk(...this._queue.pop());
    }
    this._saveIn -= dt;
    if (this._saveIn <= 0) { this._saveIn = 10; if (this._dirty) this._save(); }
    if (!this.open) return;
    this._drawIn -= dt;
    if (this._drawIn > 0) return;
    this._drawIn = 0.15;
    this.draw();
  }

  /** Everything worth pointing at. */
  marks() {
    const { game } = this;
    const out = [];
    for (const v of game.villages || []) out.push({ x: v.bx + v.size / 2, z: v.bz + v.size / 2, text: 'Village', color: '#e0a040' });
    out.push({ x: TAJ_SITE[0] + 26, z: TAJ_SITE[1] + 26, text: 'Taj', color: '#ffffff' });
    const home = game.compass.home();
    if (home) out.push({ x: home.x, z: home.z, text: 'Home', color: '#55efc4' });
    if (game.compass.death) out.push({ x: game.compass.death.x, z: game.compass.death.z, text: 'You died', color: '#ff6b6b' });
    for (const m of game.multiplayer ? game.mobs.netMobs.values() : game.mobs.mobs) {
      if (m.mine) out.push({ x: m.position.x, z: m.position.z, text: 'Dog', color: '#ffb86c' });
    }
    for (const p of game.remotePlayers.values()) out.push({ x: p.position.x, z: p.position.z, text: p.username, color: '#74b9ff' });
    return out;
  }

  draw() {
    const ctx = this.canvas.getContext('2d');
    const { player } = this.game;
    const scale = ZOOMS[this.zoom];
    const at = player.position;
    const sx = (x) => Math.round(SIZE / 2 + (x - at.x) * scale);
    const sz = (z) => Math.round(SIZE / 2 + (z - at.z) * scale);
    ctx.fillStyle = '#1b1f2a';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingEnabled = false;
    const span = CHUNK_SIZE * scale;
    for (const key of this.chunks.keys()) {
      const [cx, cz] = key.split(',').map(Number);
      const x = sx(cx * CHUNK_SIZE), y = sz(cz * CHUNK_SIZE);
      if (x > SIZE || y > SIZE || x + span < 0 || y + span < 0) continue;
      ctx.drawImage(this._picture(key), x, y, span, span);
    }
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    for (const mark of this.marks()) {
      // Far off the edge: held at the rim, pointing the way.
      const x = Math.max(14, Math.min(SIZE - 14, sx(mark.x)));
      const y = Math.max(18, Math.min(SIZE - 8, sz(mark.z)));
      ctx.fillStyle = '#000';
      ctx.fillRect(x - 4, y - 4, 8, 8);
      ctx.fillStyle = mark.color;
      ctx.fillRect(x - 3, y - 3, 6, 6);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#000';
      ctx.strokeText(mark.text, x, y - 7);
      ctx.fillText(mark.text, x, y - 7);
    }
    // You, pointing the way you look.
    ctx.save();
    ctx.translate(SIZE / 2, SIZE / 2);
    ctx.rotate(-player.yaw);
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fillStyle = '#ff3b30';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
