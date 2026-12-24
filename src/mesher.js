// Pure chunk mesher: turns a padded block volume into vertex buffers. No THREE,
// no DOM, no world.js - so the exact same code runs inside a Web Worker
// (meshWorker.js) and, as a fallback, on the main thread (meshPool.js).
//
// This is a straight port of the old World.buildChunkMesh()/_aoForCorner()
// (same faces, same vertex order, same ambient-occlusion sampling, same
// shading/tint math) with the per-call cost removed:
//   - isSolid()/isTransparent()/getTileUV() each looped over every block
//     definition (Object.keys(BLOCK)) on EVERY call - thousands of times per
//     chunk. They are replaced by lookup tables built once from those same
//     functions, so results are identical.
//   - three 442k-vertex scratch buffers (about 59 MB of zeroed memory) were
//     allocated for every single build. Scratch buffers are now reused and
//     grow on demand.
//
// Input volume ("padded volume"): the chunk's blocks plus a 1-block border
// from the 8 surrounding chunks (0 = air where a neighbour isn't loaded, same
// as the old getBlockAt() behaviour). Layout: index(lx, y, lz) =
// (y * PAD_W + (lz + 1)) * PAD_W + (lx + 1), for lx/lz in [-1, 16].
import { BLOCK, getBlock, isSolid, isTransparent, shapeBoxes, railShape, DIRS, FLOW_BASE, FALLING_WATER } from './blocks.js';
import { CHUNK_SIZE, CHUNK_HEIGHT, BLOCK_ID_LIMIT } from './chunkConsts.js';

export const PAD_W = CHUNK_SIZE + 2;
export const PADDED_SIZE = PAD_W * CHUNK_HEIGHT * PAD_W;
export function padIndex(lx, y, lz) {
  return (y * PAD_W + (lz + 1)) * PAD_W + (lx + 1);
}

// ---- Lookup tables (built once from the original predicate functions) ----
const SOLID = new Uint8Array(BLOCK_ID_LIMIT);      // casts ambient occlusion: full solid cubes
const TRANSPARENT = new Uint8Array(BLOCK_ID_LIMIT);
const CUTOUT = new Uint8Array(BLOCK_ID_LIMIT);
const SHAPE = new Array(BLOCK_ID_LIMIT).fill(null); // boxes for blocks that are not full cubes
const FITTED = new Uint8Array(BLOCK_ID_LIMIT);      // fences and panes: shape depends on neighbours
const CROSS = new Uint8Array(BLOCK_ID_LIMIT);       // two crossed planes (crops)
const WIRE = new Uint8Array(BLOCK_ID_LIMIT);        // circuit dust, shaped by its neighbours
const RAILS = new Uint8Array(BLOCK_ID_LIMIT);       // 1: a rail, 2: a wagon standing on one
const AXIS = new Uint8Array(BLOCK_ID_LIMIT);        // repeaters only take wire on their two ends
const CONNECTS = new Uint8Array(BLOCK_ID_LIMIT);    // what a wire reaches out to
const EMIT = new Uint8Array(BLOCK_ID_LIMIT);        // block light given off, 0-15
for (let id = 0; id < BLOCK_ID_LIMIT; id++) {
  const def = getBlock(id);
  SHAPE[id] = def?.shape || null;
  FITTED[id] = def?.connects ? 1 : 0;
  SOLID[id] = isSolid(id) && !SHAPE[id] ? 1 : 0;
  TRANSPARENT[id] = isTransparent(id) ? 1 : 0;
  CROSS[id] = def?.crossQuads ? 1 : 0;
  WIRE[id] = def?.wire ? 1 : 0;
  RAILS[id] = def?.rail ? 1 : def?.cart ? 2 : 0;
  CONNECTS[id] = def?.circuit && !def.piston || def?.door ? 1 : 0;
  AXIS[id] = def?.repeater ? (def.repeater.facing % 2) + 1 : 0;
  EMIT[id] = def?.light || 0;
}
for (const b of [BLOCK.LEAVES, BLOCK.PLACED_LEAVES, BLOCK.RED_FLOWER, BLOCK.YELLOW_FLOWER, BLOCK.TALL_GRASS, BLOCK.FIRE]) {
  CUTOUT[b.id] = 1;
}
for (let id = 0; id < BLOCK_ID_LIMIT; id++) if (CROSS[id]) CUTOUT[id] = 1;

/** True when a block lights its surroundings (the world checks before sending neighbours). */
export function emitsLight(id) { return EMIT[id] > 0; }

const px = (x0, y0, z0, x1, y1, z1) => [x0 / 16, y0 / 16, z0 / 16, x1 / 16, y1 / 16, z1 / 16];
const WIRE_DOT = px(5, 0, 5, 11, 1, 11);
const WIRE_CENTRE = px(6, 0, 6, 10, 1, 10);
const WIRE_ARMS = [px(6, 0, 0, 10, 1, 6), px(10, 0, 6, 16, 1, 10), px(6, 0, 10, 10, 1, 16), px(0, 0, 6, 6, 1, 10)];
const WIRE_RISERS = [px(6, 0, 0, 10, 16, 1), px(15, 0, 6, 16, 16, 10), px(6, 0, 15, 10, 16, 16), px(0, 0, 6, 1, 16, 10)];
const CROSS_QUADS = [
  [[0.1, 0, 0.1], [0.9, 0, 0.9], [0.9, 1, 0.9], [0.1, 1, 0.1]],
  [[0.9, 0, 0.1], [0.1, 0, 0.9], [0.1, 1, 0.9], [0.9, 1, 0.1]],
];

// ---- Block light -----------------------------------------------------------
// Light from torches, lamps and glow crystal, flooded through everything that is
// not an opaque cube. It reaches at most 15 cells, so the chunk plus its eight
// neighbours is always enough.
const LW = CHUNK_SIZE * 3;
const LIGHT_SIZE = LW * CHUNK_HEIGHT * LW;

export function computeLight(neighbours, light = new Uint8Array(LIGHT_SIZE), opaque = new Uint8Array(LIGHT_SIZE)) {
  light.fill(0);
  opaque.fill(0);
  const buckets = Array.from({ length: 16 }, () => []);
  for (let n = 0; n < 9; n++) {
    const blocks = neighbours[n];
    if (!blocks) continue;
    const ox = (n % 3) * CHUNK_SIZE, oz = Math.floor(n / 3) * CHUNK_SIZE;
    for (let y = 0; y < CHUNK_HEIGHT; y++) {
      for (let z = 0; z < CHUNK_SIZE; z++) {
        const src = (y * CHUNK_SIZE + z) * CHUNK_SIZE;
        const dst = (y * LW + oz + z) * LW + ox;
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const id = blocks[src + x];
          if (id === 0) continue;
          if (!TRANSPARENT[id]) opaque[dst + x] = 1;
          const e = EMIT[id];
          if (e) { light[dst + x] = e; buckets[e].push(dst + x); }
        }
      }
    }
  }
  const layer = LW * LW;
  for (let level = 15; level > 1; level--) {
    for (const i of buckets[level]) {
      if (light[i] !== level) continue;
      const x = i % LW, z = Math.floor(i / LW) % LW, y = Math.floor(i / layer);
      const spread = (j) => {
        if (opaque[j] || light[j] >= level - 1) return;
        light[j] = level - 1;
        buckets[level - 1].push(j);
      };
      if (x > 0) spread(i - 1);
      if (x < LW - 1) spread(i + 1);
      if (z > 0) spread(i - LW);
      if (z < LW - 1) spread(i + LW);
      if (y > 0) spread(i - layer);
      if (y < CHUNK_HEIGHT - 1) spread(i + layer);
    }
  }
  return light;
}

// Vertex brightness added by block light, for each level 0-15.
const GLOW = Array.from({ length: 16 }, (_, l) => Math.pow(l / 15, 1.8) * 0.9);
const AIR_ID = BLOCK.AIR.id;
const WATER_ID = BLOCK.WATER.id;
const PLACED_LEAVES_ID = BLOCK.PLACED_LEAVES.id;
const isWaterId = (id) => id === WATER_ID || (id >= FLOW_BASE && id <= FALLING_WATER);
const LEAVES_ID = BLOCK.LEAVES.id;
const GRASS_ID = BLOCK.GRASS.id;
const ICE_ID = BLOCK.ICE.id;

// ---- Face geometry (same data and order as the old world.js constants) ----
// fi: 0 top, 1 bottom, 2 north, 3 south, 4 east, 5 west
const FACE_NAMES = ['top', 'bottom', 'north', 'south', 'east', 'west'];
const FACE_NORMALS = [[0, 1, 0], [0, -1, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0]];
const FACE_VERTICES = [
  [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]],
  [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
  [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
  [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
];
const FACE_INDEX = [0, 1, 2, 0, 2, 3];
const FACE_BASE_SHADE = [1.0, 0.85, 0.92, 0.92, 0.96, 0.96];
// Tile slot per face: 0 = top, 1 = bottom, 2 = side (north/south/east/west).
const FACE_TILE_KEY = [0, 1, 2, 2, 2, 2];
// Which part of a box's own cell a face shows, so small boxes crop the tile
// instead of squashing it: [u, v] from a point inside the cell.
const FACE_UV = [
  (x, y, z) => [x, 1 - z], (x, y, z) => [x, z], (x, y) => [1 - x, y],
  (x, y) => [x, y], (x, y, z) => [1 - z, y], (x, y, z) => [z, y],
];
// Index into a box [x0,y0,z0,x1,y1,z1] of the side each face sits on.
const FACE_PLANE = [4, 1, 2, 5, 3, 0];

// AO neighbour offsets per face/corner, derived exactly as the old
// _aoForCorner() did. Each entry: [ax,ay,az, bx,by,bz, cx,cy,cz].
// Note: for top/bottom faces the old code samples the block's OWN layer (y),
// not the layer above/below - kept as-is so output stays identical.
const AO_OFFSETS = FACE_NAMES.map((face, fi) => FACE_VERTICES[fi].map((v) => {
  if (face === 'top' || face === 'bottom') {
    const sx = v[0] === 1 ? 1 : -1;
    const sz = v[2] === 1 ? 1 : -1;
    return [sx, 0, 0, 0, 0, sz, sx, 0, sz];
  } else if (face === 'north' || face === 'south') {
    const sx = v[0] === 1 ? 1 : -1;
    const sy = v[1] === 1 ? 1 : -1;
    const sgn = face === 'north' ? -1 : 1;
    return [sx, 0, sgn, 0, sy, sgn, sx, sy, sgn];
  }
  const sy = v[1] === 1 ? 1 : -1;
  const sz = v[2] === 1 ? 1 : -1;
  const sgn = face === 'east' ? 1 : -1;
  return [sgn, sy, 0, sgn, 0, sz, sgn, sy, sz];
}));

// Growable scratch buffer for one material (solid / water / cutout).
class MeshBuf {
  constructor(capVerts) {
    this.cap = capVerts;
    this.pos = new Float32Array(capVerts * 3);
    this.uv = new Float32Array(capVerts * 2);
    this.col = new Float32Array(capVerts * 3);
    this.nrm = new Float32Array(capVerts * 3);
    this.light = new Float32Array(capVerts);
    this.idx = new Uint32Array((capVerts / 4) * 6);
    this.vCount = 0;
    this.iCount = 0;
  }
  reset() { this.vCount = 0; this.iCount = 0; }
  ensureRoomForFace() {
    if (this.vCount + 4 <= this.cap) return;
    const cap = this.cap * 2;
    const grow = (Ctor, old, n) => { const a = new Ctor(n); a.set(old); return a; };
    this.pos = grow(Float32Array, this.pos, cap * 3);
    this.uv = grow(Float32Array, this.uv, cap * 2);
    this.col = grow(Float32Array, this.col, cap * 3);
    this.nrm = grow(Float32Array, this.nrm, cap * 3);
    this.light = grow(Float32Array, this.light, cap);
    this.idx = grow(Uint32Array, this.idx, (cap / 4) * 6);
    this.cap = cap;
  }
  // Compact copies of just the used part (so the big scratch arrays can be
  // reused and the returned buffers can be transferred to the main thread).
  // Index type matches what three.js's setIndex(array) used to pick:
  // Uint16 unless any index is >= 65535.
  take() {
    const v = this.vCount;
    if (v === 0) return null;
    const pos = this.pos.slice(0, v * 3);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    // Same bounding sphere three.js's computeBoundingSphere() builds (box
    // centre, then max distance to it) - done here so the main thread
    // doesn't have to walk every vertex again.
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
    let maxR2 = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i] - cx, dy = pos[i + 1] - cy, dz = pos[i + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxR2) maxR2 = d2;
    }
    const idxSrc = this.idx.subarray(0, this.iCount);
    return {
      vCount: v,
      pos,
      uv: this.uv.slice(0, v * 2),
      col: this.col.slice(0, v * 3),
      nrm: this.nrm.slice(0, v * 3),
      light: this.light.slice(0, v),
      idx: v >= 65536 ? idxSrc.slice() : new Uint16Array(idxSrc),
      sphere: [cx, cy, cz, Math.sqrt(maxR2)],
    };
  }
}

export class Mesher {
  // uvTable: Float32Array(BLOCK_ID_LIMIT * 3 * 4) of [u0, v0, u1, v1] per (blockId, tileKey)
  // options.cullWater: skip the faces between two adjacent water blocks. The
  // original behaviour (and the default) draws them, because water counts as
  // "transparent" - but ~96% of all water faces are such hidden internal
  // faces, and since water is semi-transparent they also stack up and make
  // deep water look darker. Off by default so the look is unchanged; enable
  // with ?watercull in the URL (see meshPool.js).
  constructor(uvTable, { cullWater = false } = {}) {
    this.uvTable = uvTable;
    this.cullWater = cullWater;
    this.solid = new MeshBuf(16384);
    this.water = new MeshBuf(4096);
    this.cutout = new MeshBuf(4096);
    this.lightData = null; // allocated on the first lit chunk
  }

  // One quad with explicit corners; uv is [u, v] per corner within the tile.
  _quad(buf, corners, uvs, tile, normal, shade, glow) {
    buf.ensureRoomForFace();
    const u0 = this.uvTable[tile], v0 = this.uvTable[tile + 1], u1 = this.uvTable[tile + 2], v1 = this.uvTable[tile + 3];
    const base = buf.vCount;
    for (let i = 0; i < 4; i++) {
      const o = (base + i) * 3;
      buf.pos[o] = corners[i][0]; buf.pos[o + 1] = corners[i][1]; buf.pos[o + 2] = corners[i][2];
      buf.uv[(base + i) * 2] = u0 + uvs[i][0] * (u1 - u0);
      buf.uv[(base + i) * 2 + 1] = v0 + uvs[i][1] * (v1 - v0);
      buf.col[o] = shade; buf.col[o + 1] = shade; buf.col[o + 2] = shade;
      buf.nrm[o] = normal[0]; buf.nrm[o + 1] = normal[1]; buf.nrm[o + 2] = normal[2];
      buf.light[base + i] = glow;
    }
    for (let i = 0; i < 6; i++) buf.idx[buf.iCount + i] = base + FACE_INDEX[i];
    buf.iCount += 6;
    buf.vCount += 4;
  }

  // A box inside a cell (slab, stair step, door panel, torch, ...).
  _box(buf, box, block, wx, y, wz, get, x, z, glow) {
    for (let fi = 0; fi < 6; fi++) {
      const n = FACE_NORMALS[fi];
      // A face flush with the cell's side is hidden by an opaque neighbour.
      const edge = box[FACE_PLANE[fi]];
      if ((edge === 0 || edge === 1) && TRANSPARENT[get(x + n[0], y + n[1], z + n[2])] !== 1) continue;
      const corners = [], uvs = [];
      for (const v of FACE_VERTICES[fi]) {
        const lx = box[v[0] * 3], ly = box[v[1] * 3 + 1], lz = box[v[2] * 3 + 2];
        corners.push([wx + lx, y + ly, wz + lz]);
        uvs.push(FACE_UV[fi](lx, ly, lz));
      }
      this._quad(buf, corners, uvs, (block * 3 + FACE_TILE_KEY[fi]) * 4, n, FACE_BASE_SHADE[fi], glow);
    }
  }

  _wire(buf, block, wx, y, wz, get, x, z, glow) {
    let joined = false;
    for (let f = 0; f < 4; f++) {
      const [dx, , dz] = DIRS[f];
      const beside = get(x + dx, y, z + dz);
      const level = CONNECTS[beside] && (!AXIS[beside] || AXIS[beside] - 1 === f % 2);
      const up = WIRE[get(x + dx, y + 1, z + dz)] && !SOLID[get(x, y + 1, z)];
      const down = WIRE[get(x + dx, y - 1, z + dz)] && !SOLID[beside];
      if (!level && !up && !down) continue;
      joined = true;
      this._box(buf, WIRE_ARMS[f], block, wx, y, wz, get, x, z, glow);
      if (up) this._box(buf, WIRE_RISERS[f], block, wx, y, wz, get, x, z, glow);
    }
    this._box(buf, joined ? WIRE_CENTRE : WIRE_DOT, block, wx, y, wz, get, x, z, glow);
  }

  // vol: Uint16Array(PADDED_SIZE); tint: Float32Array(16*16*3) for this chunk.
  // neighbours: the 3x3 chunks' block arrays when something nearby gives light, else null.
  // Returns { solid, water, cutout } each null or { vCount, pos, uv, col, nrm, light, idx, sphere }.
  mesh(vol, tint, cx, cz, neighbours = null) {
    const { solid, water, cutout, uvTable, cullWater } = this;
    solid.reset(); water.reset(); cutout.reset();
    const baseX = cx * CHUNK_SIZE;
    const baseZ = cz * CHUNK_SIZE;
    const get = (lx, y, lz) => (y < 0 || y >= CHUNK_HEIGHT) ? 0 : vol[(y * PAD_W + (lz + 1)) * PAD_W + (lx + 1)];
    let light = null;
    if (neighbours) {
      this.lightData ||= [new Uint8Array(LIGHT_SIZE), new Uint8Array(LIGHT_SIZE)];
      light = computeLight(neighbours, ...this.lightData);
    }
    const glowAt = (lx, y, lz) => (light === null || y < 0 || y >= CHUNK_HEIGHT) ? 0
      : GLOW[light[(y * LW + lz + CHUNK_SIZE) * LW + lx + CHUNK_SIZE]];

    for (let y = 0; y < CHUNK_HEIGHT; y++) {
      for (let z = 0; z < CHUNK_SIZE; z++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const block = vol[(y * PAD_W + (z + 1)) * PAD_W + (x + 1)];
          if (block === AIR_ID) continue;
          const wx = baseX + x;
          const wz = baseZ + z;
          const isWater = isWaterId(block);
          // Flowing water is shallower the further it is from its source.
          const depth = isWater && block >= FLOW_BASE && block < FALLING_WATER && !isWaterId(get(x, y + 1, z))
            ? 1 - (9 - (block - FLOW_BASE + 1)) / 9 : 0;
          const isCutout = CUTOUT[block] === 1;
          const isLeaves = block === LEAVES_ID || block === PLACED_LEAVES_ID;
          const isGrass = block === GRASS_ID;
          const buf = isWater ? water : (isCutout ? cutout : solid);

          if (CROSS[block]) {
            const tile = (block * 3 + 2) * 4;
            for (const quad of CROSS_QUADS) {
              this._quad(buf, quad.map((v) => [wx + v[0], y + v[1] - 1 / 16, wz + v[2]]),
                [[0, 0], [1, 0], [1, 1], [0, 1]], tile, FACE_NORMALS[0], 1, glowAt(x, y, z));
            }
            continue;
          }
          if (WIRE[block]) {
            this._wire(buf, block, wx, y, wz, get, x, z, glowAt(x, y, z));
            continue;
          }
          if (RAILS[block]) {
            const line = railShape((dx, dz, dy) => get(x + dx, y + dy, z + dz));
            for (const box of line.sleepers) this._box(buf, box, BLOCK.RAIL.id, wx, y, wz, get, x, z, glowAt(x, y, z));
            for (const box of line.bars) this._box(buf, box, BLOCK.RAIL_STEEL.id, wx, y, wz, get, x, z, glowAt(x, y, z));
            if (RAILS[block] === 1) continue; // a wagon goes on to draw itself
          }
          if (SHAPE[block]) {
            const boxes = FITTED[block] ? shapeBoxes(block, (dx, dz) => get(x + dx, y, z + dz)) : SHAPE[block];
            for (const box of boxes) this._box(buf, box, block, wx, y, wz, get, x, z, glowAt(x, y, z));
            continue;
          }

          // Biome tint (grass tops + leaves only); see old buildChunkMesh().
          let tr = 1, tg = 1, tb = 1;
          if (isLeaves || isGrass) {
            const tIdx = (z * CHUNK_SIZE + x) * 3;
            tr = tint[tIdx]; tg = tint[tIdx + 1]; tb = tint[tIdx + 2];
            if (isLeaves) {
              // Per-voxel shade variance (deterministic hash of world position).
              const h = ((wx * 374761393) ^ (y * 668265263) ^ (wz * 2654435761)) >>> 0;
              const variance = 0.8 + (h % 4096) / 4096 * 0.4; // ~0.8 - 1.2
              tr = tr * variance; tg = tg * variance; tb = tb * variance;
            }
          }

          for (let fi = 0; fi < 6; fi++) {
            const n = FACE_NORMALS[fi];
            const neighbor = get(x + n[0], y + n[1], z + n[2]);
            if (isWater) {
              if (cullWater && isWaterId(neighbor)) continue;
              if (!(TRANSPARENT[neighbor] === 1 || neighbor === ICE_ID)) continue;
            } else if (TRANSPARENT[neighbor] !== 1) {
              continue;
            }

            let baseShade = FACE_BASE_SHADE[fi];
            let a0, a1, a2, a3;
            if (isWater) {
              a0 = a1 = a2 = a3 = 3;
              baseShade = 0.85;
            } else {
              const offs = AO_OFFSETS[fi];
              const ao = [0, 0, 0, 0];
              for (let ci = 0; ci < 4; ci++) {
                const o = offs[ci];
                const a = SOLID[get(x + o[0], y + o[1], z + o[2])];
                const b = SOLID[get(x + o[3], y + o[4], z + o[5])];
                const c = SOLID[get(x + o[6], y + o[7], z + o[8])];
                ao[ci] = (a && b) ? 0 : 3 - (a + b + c);
              }
              a0 = ao[0]; a1 = ao[1]; a2 = ao[2]; a3 = ao[3];
            }
            const aoLevels = [a0, a1, a2, a3];
            const useTint = isLeaves || (isGrass && fi === 0);

            // ---- push the face ----
            buf.ensureRoomForFace();
            const verts = FACE_VERTICES[fi];
            const uo = (block * 3 + FACE_TILE_KEY[fi]) * 4;
            const u0 = uvTable[uo], v0 = uvTable[uo + 1], u1 = uvTable[uo + 2], v1 = uvTable[uo + 3];
            const base = buf.vCount;
            const glow = EMIT[block] ? GLOW[EMIT[block]] : glowAt(x + n[0], y + n[1], z + n[2]);
            for (let i = 0; i < 4; i++) {
              const v = verts[i];
              const o = (base + i) * 3;
              const ou = (base + i) * 2;
              buf.pos[o] = v[0] + wx;
              buf.pos[o + 1] = v[1] + y - (v[1] === 1 ? depth : 0);
              buf.pos[o + 2] = v[2] + wz;
              const [cu, cv] = FACE_UV[fi](v[0], v[1], v[2]);
              buf.uv[ou] = cu ? u1 : u0;
              buf.uv[ou + 1] = cv ? v1 : v0;
              buf.light[base + i] = glow;
              const ao = aoLevels[i] / 3;
              const cc = 0.85 + 0.15 * ao;
              const s = cc * baseShade;
              if (useTint) {
                buf.col[o] = s * tr; buf.col[o + 1] = s * tg; buf.col[o + 2] = s * tb;
              } else {
                buf.col[o] = s * 1; buf.col[o + 1] = s * 1; buf.col[o + 2] = s * 1;
              }
              buf.nrm[o] = n[0]; buf.nrm[o + 1] = n[1]; buf.nrm[o + 2] = n[2];
            }
            for (let i = 0; i < 6; i++) buf.idx[buf.iCount + i] = base + FACE_INDEX[i];
            buf.iCount += 6;
            buf.vCount += 4;
          }
        }
      }
    }
    return { solid: solid.take(), water: water.take(), cutout: cutout.take() };
  }
}

// Buffers worth transferring (zero-copy) back from a worker for a mesh() result.
export function collectTransferables(result) {
  const out = [];
  for (const k of ['solid', 'water', 'cutout']) {
    const m = result[k];
    if (m) out.push(m.pos.buffer, m.uv.buffer, m.col.buffer, m.nrm.buffer, m.light.buffer, m.idx.buffer);
  }
  return out;
}
