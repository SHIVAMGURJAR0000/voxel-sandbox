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
import { BLOCK, isSolid, isTransparent } from './blocks.js';
import { CHUNK_SIZE, CHUNK_HEIGHT } from './chunkConsts.js';

export const PAD_W = CHUNK_SIZE + 2;
export const PADDED_SIZE = PAD_W * CHUNK_HEIGHT * PAD_W;
export function padIndex(lx, y, lz) {
  return (y * PAD_W + (lz + 1)) * PAD_W + (lx + 1);
}

// ---- Lookup tables (built once from the original predicate functions) ----
const SOLID = new Uint8Array(256);
const TRANSPARENT = new Uint8Array(256);
const CUTOUT = new Uint8Array(256);
for (let id = 0; id < 256; id++) {
  SOLID[id] = isSolid(id) ? 1 : 0;
  TRANSPARENT[id] = isTransparent(id) ? 1 : 0;
}
for (const b of [BLOCK.LEAVES, BLOCK.RED_FLOWER, BLOCK.YELLOW_FLOWER, BLOCK.TALL_GRASS, BLOCK.FIRE]) {
  CUTOUT[b.id] = 1;
}
const AIR_ID = BLOCK.AIR.id;
const WATER_ID = BLOCK.WATER.id;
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
      idx: v >= 65536 ? idxSrc.slice() : new Uint16Array(idxSrc),
      sphere: [cx, cy, cz, Math.sqrt(maxR2)],
    };
  }
}

export class Mesher {
  // uvTable: Float32Array(256 * 3 * 4) of [u0, v0, u1, v1] per (blockId, tileKey)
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
  }

  // vol: Uint8Array(PADDED_SIZE); tint: Float32Array(16*16*3) for this chunk.
  // Returns { solid, water, cutout } each null or { vCount, pos, uv, col, nrm, idx, sphere }.
  mesh(vol, tint, cx, cz) {
    const { solid, water, cutout, uvTable, cullWater } = this;
    solid.reset(); water.reset(); cutout.reset();
    const baseX = cx * CHUNK_SIZE;
    const baseZ = cz * CHUNK_SIZE;
    const get = (lx, y, lz) => (y < 0 || y >= CHUNK_HEIGHT) ? 0 : vol[(y * PAD_W + (lz + 1)) * PAD_W + (lx + 1)];

    for (let y = 0; y < CHUNK_HEIGHT; y++) {
      for (let z = 0; z < CHUNK_SIZE; z++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const block = vol[(y * PAD_W + (z + 1)) * PAD_W + (x + 1)];
          if (block === AIR_ID) continue;
          const wx = baseX + x;
          const wz = baseZ + z;
          const isWater = block === WATER_ID;
          const isCutout = CUTOUT[block] === 1;
          const isLeaves = block === LEAVES_ID;
          const isGrass = block === GRASS_ID;
          const buf = isWater ? water : (isCutout ? cutout : solid);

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
              if (cullWater && neighbor === WATER_ID) continue;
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
            for (let i = 0; i < 4; i++) {
              const v = verts[i];
              const o = (base + i) * 3;
              const ou = (base + i) * 2;
              buf.pos[o] = v[0] + wx;
              buf.pos[o + 1] = v[1] + y;
              buf.pos[o + 2] = v[2] + wz;
              const cu = i & 1; const cv = (i >> 1) & 1;
              buf.uv[ou] = cu ? u1 : u0;
              buf.uv[ou + 1] = cv ? v1 : v0;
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
    if (m) out.push(m.pos.buffer, m.uv.buffer, m.col.buffer, m.nrm.buffer, m.idx.buffer);
  }
  return out;
}
