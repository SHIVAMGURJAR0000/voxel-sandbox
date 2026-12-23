// Which block the crosshair is on. Walks the ray cell by cell and tests it
// against each block's selection boxes, so thin things (torch, wire, door) are
// hit exactly and the face that was hit decides where a new block goes.
import { BLOCK, selectionBoxes, collisionBoxes, isWater } from './blocks.js';

// Distance at which the ray enters the box, and the face normal there.
function enterBox(o, d, box, cell) {
  let near = -Infinity, far = Infinity, axis = 0;
  for (let i = 0; i < 3; i++) {
    const min = cell[i] + box[i], max = cell[i] + box[i + 3];
    if (d[i] === 0) {
      if (o[i] < min || o[i] > max) return null;
      continue;
    }
    let t0 = (min - o[i]) / d[i], t1 = (max - o[i]) / d[i];
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > near) { near = t0; axis = i; }
    if (t1 < far) far = t1;
  }
  if (near > far || far < 0) return null;
  const normal = [0, 0, 0];
  normal[axis] = d[axis] > 0 ? -1 : 1;
  return { t: Math.max(0, near), normal };
}

/** { x, y, z, prevX, prevY, prevZ, blockId, normal } of the first block hit, or null. */
export function raycastBlocks(world, origin, dir, maxDist, { water = false } = {}) {
  const o = [origin.x, origin.y, origin.z];
  const d = [dir.x, dir.y, dir.z];
  const cell = o.map(Math.floor);
  const step = d.map(Math.sign);
  const delta = d.map((v) => (v === 0 ? Infinity : Math.abs(1 / v)));
  const next = o.map((v, i) => (d[i] === 0 ? Infinity : (d[i] > 0 ? cell[i] + 1 - v : v - cell[i]) * delta[i]));
  for (let t = 0; t <= maxDist;) {
    const id = world.getBlockAt(cell[0], cell[1], cell[2]);
    // With `water`, only a source counts (a bucket cannot pick up flowing water).
    if (id !== BLOCK.AIR.id && (!isWater(id) || (water && id === BLOCK.WATER.id))) {
      let best = null;
      const at = (dx, dz) => world.getBlockAt(cell[0] + dx, cell[1], cell[2] + dz);
      for (const box of selectionBoxes(id, at)) {
        const hit = enterBox(o, d, box, cell);
        if (hit && hit.t <= maxDist && (!best || hit.t < best.t)) best = hit;
      }
      if (best) {
        const [x, y, z] = cell;
        const [nx, ny, nz] = best.normal;
        return { x, y, z, prevX: x + nx, prevY: y + ny, prevZ: z + nz, blockId: id, normal: best.normal };
      }
    }
    const a = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
    t = next[a];
    cell[a] += step[a];
    next[a] += delta[a];
  }
  return null;
}

/** Nothing solid between two points? Used for hitting, so walls protect. */
export function clearSight(getBlockAt, from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const steps = Math.ceil(Math.hypot(dx, dy, dz) / 0.1);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = from.x + dx * t, y = from.y + dy * t, z = from.z + dz * t;
    const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    const boxes = collisionBoxes(getBlockAt(bx, by, bz), (ox, oz) => getBlockAt(bx + ox, by, bz + oz));
    if (boxes?.some(([x0, y0, z0, x1, y1, z1]) => x >= bx + x0 && x <= bx + x1
      && y >= by + y0 && y <= by + y1 && z >= bz + z0 && z <= bz + z1)) return false;
  }
  return true;
}
