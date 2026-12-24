// The running noises: whatever you are riding, and working machines close by.
// Each is fed a few times a second and fades out by itself when the feeding
// stops (getting out, pausing, switching the machine off).
import { getBlock, BLOCK } from './blocks.js';
import { CHUNK_SIZE } from './chunkConsts.js';
import { storage } from './storage.js';
import { audio } from './audio.js';

const HEAR = 14; // blocks
const NOISY = ['fan', 'pump', 'drill', 'harvester', 'sprinkler'];

function rideSound(ride) {
  const speed = Math.abs(ride.speed);
  if (ride.has('rotor')) {
    return ride.spin > 0.1 ? { type: 'sawtooth', freq: 40 + ride.spin * 15, cutoff: 500, level: 0.22 * ride.spin, chop: 6 + ride.spin * 8 } : null;
  }
  if (ride.has('steam')) { // chuff chuff, quicker as it speeds up
    return ride.empty ? null : { type: 'sawtooth', freq: 48, cutoff: 650, level: 0.05 + speed * 0.007, chop: 2 + speed };
  }
  if (!ride.has('motor') || ride.empty) return null;
  if (ride.has('wings')) return { type: 'sawtooth', freq: 70 + speed * 6, cutoff: 700, level: 0.06 + speed * 0.006, chop: 24 };
  return { type: 'triangle', freq: 90 + speed * 22, cutoff: 1500, level: 0.04 + speed * 0.008, chop: 0 };
}

export class Sounds {
  constructor(game) {
    this.game = game;
    this._scan = 0;
    this._tick = 0;
    this._machine = null;
  }

  update(dt) {
    this._scan -= dt;
    if (this._scan <= 0) { this._scan = 0.6; this._machine = this._nearest(); }
    this._tick -= dt;
    if (this._tick > 0) return;
    this._tick = 0.1;
    const ride = this.game.vehicles.active;
    const riding = ride && rideSound(ride);
    if (riding) audio.hum('ride', riding);
    if (this._machine) audio.hum('machine', this._machine);
  }

  // Running machines have their own block, so this works in rooms too.
  _nearest() {
    const { game } = this;
    const p = game.player.position;
    const source = game.multiplayer ? game.pendingEdits : storage.modifiedBlocks;
    let engine = Infinity, device = Infinity;
    for (const [chunkKey, edits] of source) {
      const [cx, cz] = chunkKey.split(',').map(Number);
      if (Math.abs(cx * CHUNK_SIZE - p.x) > HEAR * 2 || Math.abs(cz * CHUNK_SIZE - p.z) > HEAR * 2) continue;
      for (const [blockKey, id] of edits) {
        const b = getBlock(id);
        const running = b?.generator?.on && b.generator.type !== 'crank';
        if (!running && !(b?.device?.on && NOISY.includes(b.device.type))) continue;
        const [lx, y, lz] = blockKey.split(',').map(Number);
        const x = cx * CHUNK_SIZE + lx, z = cz * CHUNK_SIZE + lz;
        const far = Math.hypot(x + 0.5 - p.x, y - p.y, z + 0.5 - p.z);
        if (far > HEAR || game.world.getBlockAt(x, y, z) === BLOCK.AIR.id) continue;
        if (running) engine = Math.min(engine, far); else device = Math.min(device, far);
      }
    }
    const loud = (far) => 1 - far / HEAR;
    if (engine <= HEAR) return { type: 'square', freq: 55, cutoff: 300, level: 0.12 * loud(engine), chop: 7 };
    if (device <= HEAR) return { type: 'triangle', freq: 190, cutoff: 900, level: 0.08 * loud(device), chop: 3 };
    return null;
  }
}
