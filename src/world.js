import * as THREE from 'three';
import { BLOCK, BIOMES, BIOME_INFO, getBlock } from './blocks.js';
import { createNoise2D, createNoise3D, createRNG, fbm, fbm3, ridged } from './rng.js';
import { perfNow, perfEnd, perfRecord } from './perf.js';
import { CHUNK_SIZE, CHUNK_HEIGHT } from './chunkConsts.js';
import { PADDED_SIZE, padIndex } from './mesher.js';
import { MeshPool } from './meshPool.js';

// Chunk dimensions live in chunkConsts.js (shared with the mesh worker);
// re-exported here so every existing `import { CHUNK_SIZE } from './world.js'`
// keeps working.
export { CHUNK_SIZE, CHUNK_HEIGHT };
export const WORLD_SEED = 1337;
export const WATER_LEVEL = 14;
export const SNOW_LEVEL = 34;
export const MOUNTAIN_LEVEL = 24;

const STONE_BASE_LEVEL = 3;
export const GRAVITY = -32;
export const JUMP_VELOCITY = 8.95;

// Fixed, far-off-in-the-same-world location for the Arcade gun-fight arena
// (see World.buildArcadeArena) - shared by client (main.js) and server
// (server/index.js) so both build the identical structure at the identical
// coordinates without either needing to tell the other where it put it.
export const ARENA_BX = 3000;
export const ARENA_BZ = 3000;

// ----------------------------------------------------------------------------
// Texture atlas: a 32x32 pixel-art canvas per tile, packed into a single
// THREE.CanvasTexture. Mesh builder uses UV offsets instead of per-vertex
// colors so all blocks can share one material.
// ----------------------------------------------------------------------------

// Exported: main.js's hotbar icon painter hardcodes its own 16px tileSize
// today and will be switched over to import this constant instead.
export const TILE = 32;
const ATLAS_COLS = 8;
// Was 4 (a 8x4=32 grid) - adding the furnace tiles landed exactly on that
// limit, one tile away from silently overflowing the atlas (index 32
// would compute an out-of-bounds row and corrupt every UV after it).
// Bumped for headroom rather than leaving future additions exactly on the edge.
const ATLAS_ROWS = 5;
const ATLAS_TILES = new Map(); // name -> {u0, v0, u1, v1}
let atlasData = null;
let atlasTexture = null;
let atlasBumpTexture = null;
let nextTileIndex = 0;

function setPixel(ctx, x, y, color) {
  // Convert 0xRRGGBB to "rgb(r,g,b)" string for canvas2d.
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(x, y, 1, 1);
}

function addFineGrain(ctx, size, rng, amp = 10, coverage = 0.9) {
  // Per-pixel micro noise pass over the whole tile: much finer and denser
  // than the large speckle spots below, so the surface doesn't look like a
  // flat, smooth blur once tiles are twice the pixel size.
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (rng() > coverage) continue;
    const n = (rng() - 0.5) * amp;
    d[i]     = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
}

function bevelRect(ctx, x, y, w, h, lightAlpha = 0.3, darkAlpha = 0.3) {
  // Directional (top-left lit) bevel on one sub-unit rectangle: a 1-2px
  // lighter edge on the top/left, darker on the bottom/right, so the unit
  // reads as a slightly raised/bumped block rather than a flat painted
  // rectangle, even though the geometry underneath is still a flat quad.
  if (w < 1 || h < 1) return;
  const bw = Math.min(w, h) >= 12 ? 2 : 1;
  ctx.fillStyle = `rgba(255,255,255,${lightAlpha})`;
  ctx.fillRect(x, y, w, bw);
  ctx.fillRect(x, y, bw, h);
  ctx.fillStyle = `rgba(0,0,0,${darkAlpha})`;
  ctx.fillRect(x, y + h - bw, w, bw);
  ctx.fillRect(x + w - bw, y, bw, h);
}

function randTile(rng, baseColor, range = 18, spots = 24) {
  // Build a noisy single-color tile with slight per-pixel variation and small
  // darker speckles. Works for any natural block. `range` also doubles as a
  // rough "how coarse is this material" signal from the call site (dirt/
  // stone/sand/snow/clay pass low-to-mid values, gravel passes a high one) -
  // a high range gets bigger, chunkier speckles while a low range stays fine
  // and smooth, without needing a new parameter on this shared helper.
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  const data = ctx.createImageData(TILE, TILE);
  const baseR = (baseColor >> 16) & 0xff;
  const baseG = (baseColor >> 8) & 0xff;
  const baseB = baseColor & 0xff;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const n = (rng() - 0.5) * range;
      const r = Math.max(0, Math.min(255, baseR + n));
      const g = Math.max(0, Math.min(255, baseG + n));
      const b = Math.max(0, Math.min(255, baseB + n));
      const i = (y * TILE + x) * 4;
      data.data[i] = r; data.data[i + 1] = g; data.data[i + 2] = b; data.data[i + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  // Speckle count was tuned for a 16x16 tile; scale by area so the density
  // (not just the absolute count) stays the same now the tile covers 4x the
  // pixels, instead of looking sparse.
  const scale2 = (TILE * TILE) / (16 * 16);
  const rough = range > 24; // gravel-style calls: bigger, chunkier speckles
  const spotCount = Math.round(spots * scale2);
  for (let i = 0; i < spotCount; i++) {
    const x = Math.floor(rng() * TILE);
    const y = Math.floor(rng() * TILE);
    const sz = rough ? 1 + Math.floor(rng() * 2) : 1;
    const darken = Math.abs(range * (0.6 + rng() * 0.6));
    ctx.fillStyle = `rgba(0,0,0,${Math.min(0.55, darken / 140)})`;
    ctx.fillRect(x, y, sz, sz);
  }
  addFineGrain(ctx, TILE, rng, Math.max(6, range * 0.35), rough ? 0.6 : 0.5);
  return canvas;
}

function grassTopTile(rng) {
  const c = randTile(rng, 0x5cb85c, 24, 30);
  const ctx = c.getContext('2d');
  const scale2 = (TILE * TILE) / (16 * 16);
  const flecks = Math.round(8 * scale2);
  for (let i = 0; i < flecks; i++) {
    ctx.fillStyle = 'rgba(170,230,150,0.5)';
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), 1, 1);
  }
  addFineGrain(ctx, TILE, rng, 8, 0.35);
  return c;
}

function grassSideTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  const dirt = randTile(rng, 0x8b5a2b, 16, 12);
  ctx.drawImage(dirt, 0, 0);
  const s = TILE / 16;
  for (let x = 0; x < TILE; x++) {
    const edge = Math.round(s) + Math.floor(rng() * 3 * s);
    for (let y = 0; y < edge; y++) {
      const shade = (rng() - 0.5) * 30;
      const r = Math.max(0, Math.min(255, 0x5c + shade * 0.5));
      const g = Math.max(0, Math.min(255, 0xb8 + shade));
      const b = Math.max(0, Math.min(255, 0x5c + shade * 0.5));
      ctx.fillStyle = `rgb(${r|0},${g|0},${b|0})`;
      ctx.fillRect(x, y, 1, 1);
    }
    // Thin dark shadow line right under the grass overhang - the detail
    // that sells "the grass strip sits a little above the dirt" depth cue.
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(x, edge, 1, Math.max(1, Math.round(s * 0.5)));
  }
  addFineGrain(ctx, TILE, rng, 8, 0.4);
  return canvas;
}

function logSideTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#6b4423';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  // Base per-column bark tone (was the whole effect at 16px; the wavy grain
  // streaks below add the actual wood-grain look on top of it).
  for (let x = 0; x < TILE; x++) {
    const dark = (rng() - 0.5) * 40;
    ctx.fillStyle = `rgb(${Math.max(0,107+dark)|0},${Math.max(0,68+dark*0.7)|0},${Math.max(0,35+dark*0.5)|0})`;
    ctx.fillRect(x, 0, 1, TILE);
  }
  // Wavy bark-grain streaks running the length of the log: sine-wobbled
  // vertical lines, darker than the base, so the grain reads as curved and
  // organic rather than dead-straight ruler lines.
  const streaks = Math.round(4 * s);
  for (let i = 0; i < streaks; i++) {
    const baseX = rng() * TILE;
    const amp = (1 + rng() * 1.5) * s;
    const freq = 0.3 + rng() * 0.4;
    const phase = rng() * Math.PI * 2;
    ctx.strokeStyle = `rgba(30,15,5,${0.25 + rng() * 0.25})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = 0; y <= TILE; y++) {
      const x = baseX + Math.sin(y * freq * 0.3 + phase) * amp;
      if (y === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  addFineGrain(ctx, TILE, rng, 10, 0.5);
  return canvas;
}

function logTopTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c4a35a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const cx = TILE / 2 - 0.5, cy = TILE / 2 - 0.5;
  for (let r = 1 * s; r < 8 * s; r += 2 * s) {
    ctx.strokeStyle = `rgba(120,90,40,${0.4 + rng() * 0.3})`;
    ctx.lineWidth = Math.max(1, s * 0.5);
    ctx.beginPath();
    ctx.arc(cx + (rng() - 0.5) * 1.5 * s, cy + (rng() - 0.5) * 1.5 * s, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Fine radial grain flecks between the rings for cut-log detail at the
  // higher resolution, instead of bare rings on flat color.
  const fleckCount = Math.round(40 * s * s);
  for (let i = 0; i < fleckCount; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = rng() * TILE * 0.48;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    ctx.fillStyle = `rgba(100,75,30,${0.15 + rng() * 0.2})`;
    ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
  }
  return canvas;
}

function leavesTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  const scale2 = (TILE * TILE) / (16 * 16);
  const count = Math.round(90 * scale2);
  for (let i = 0; i < count; i++) {
    const x = Math.floor(rng() * TILE);
    const y = Math.floor(rng() * TILE);
    const dark = (rng() - 0.5) * 40;
    const r = Math.max(0, Math.min(255, 0x2d + dark));
    const g = Math.max(0, Math.min(255, 0x8a + dark));
    const b = Math.max(0, Math.min(255, 0x2d + dark * 0.5));
    ctx.fillStyle = `rgba(${r|0},${g|0},${b|0},${0.7 + rng() * 0.3})`;
    ctx.fillRect(x, y, 1, 1);
  }
  addFineGrain(ctx, TILE, rng, 14, 0.3);
  return canvas;
}

function cactusTopTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3f8a3f';
  ctx.fillRect(0, 0, TILE, TILE);
  const scale2 = (TILE * TILE) / (16 * 16);
  const count = Math.round(30 * scale2);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = `rgba(60,120,60,${0.3 + rng() * 0.3})`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), 1, 1);
  }
  addFineGrain(ctx, TILE, rng, 8, 0.4);
  return canvas;
}

function cactusSideTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3f8a3f';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = Math.round(TILE / 16);
  for (let x = 1; x < TILE; x += 2 * s) {
    ctx.fillStyle = `rgba(30,70,30,${0.3 + rng() * 0.2})`;
    ctx.fillRect(x, 0, s, TILE);
  }
  ctx.fillStyle = 'rgba(110,180,110,0.4)';
  ctx.fillRect(0, 0, s, TILE);
  ctx.fillRect(TILE - s, 0, s, TILE);
  addFineGrain(ctx, TILE, rng, 8, 0.35);
  return canvas;
}

function glassTile() {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, TILE - 1, TILE - 1);
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.beginPath();
  ctx.moveTo(2, TILE - 2); ctx.lineTo(TILE - 2, 2);
  ctx.stroke();
  return canvas;
}

function waterTile(rng) {
  // Left mostly alone: water's real "3D" look comes from the animated
  // vertex displacement + Phong specular sun-glint set up where
  // this.waterMaterial is built, not from this flat tile, so it isn't part
  // of the bevel/grain pass the other terrain materials got.
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  ctx.fillStyle = 'rgba(58,123,213,0.85)';
  ctx.fillRect(0, 0, TILE, TILE);
  const scale2 = (TILE * TILE) / (16 * 16);
  const count = Math.round(20 * scale2);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = `rgba(120,180,240,${0.3 + rng() * 0.3})`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), 1, 1);
  }
  return canvas;
}

function brickTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#b35a3a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const rowH = 4 * s;   // brick row height, scaled from the 16px original
  const brickW = 8 * s; // brick width
  // Per-brick color variation + bevel: light top-left / dark bottom-right
  // edge on every individual brick so each one reads as a slightly raised
  // block, not a flat painted rectangle.
  for (let y = 0; y < TILE; y += rowH) {
    const offset = (y / rowH) % 2 === 0 ? 0 : brickW / 2;
    for (let x = -brickW; x < TILE; x += brickW) {
      const bx = x + offset;
      const tint = (rng() - 0.5) * 18;
      ctx.fillStyle = `rgb(${Math.max(0,0xb3+tint)|0},${Math.max(0,0x5a+tint*0.7)|0},${Math.max(0,0x3a+tint*0.5)|0})`;
      ctx.fillRect(bx, y, brickW, rowH);
      bevelRect(ctx, bx, y, brickW, rowH, 0.18, 0.22);
    }
  }
  // Mortar grid: darker, slightly recessed lines between bricks.
  ctx.strokeStyle = '#3a1a0a';
  ctx.lineWidth = Math.max(1, s);
  for (let y = 0; y <= TILE; y += rowH) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(TILE, y + 0.5);
    ctx.stroke();
  }
  for (let y = 0; y < TILE; y += rowH) {
    const offset = (y / rowH) % 2 === 0 ? 0 : brickW / 2;
    for (let x = offset; x < TILE; x += brickW * 2) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, y);
      ctx.lineTo(x + 0.5, y + rowH);
      ctx.stroke();
    }
  }
  // Weathering speckle, scaled up so it stays fine-grained rather than
  // blurry at the larger tile size, plus a fine grain pass on top.
  const scale2 = (TILE * TILE) / (16 * 16);
  const count = Math.round(25 * scale2);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.1 + rng() * 0.15})`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), 1, 1);
  }
  addFineGrain(ctx, TILE, rng, 8, 0.4);
  return canvas;
}

function planksTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c4a35a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const rowH = 4 * s;
  for (let y = 0; y < TILE; y += rowH) {
    // Bevel each plank board: light along its top edge, dark along the
    // bottom, so every board reads as a slightly raised strip.
    bevelRect(ctx, 0, y, TILE, rowH, 0.16, 0.22);
    // Wavy grain streaks running along the board's length.
    const streaks = Math.round(2 * s);
    for (let i = 0; i < streaks; i++) {
      const baseY = y + rng() * rowH;
      const amp = 0.6 * s;
      const freq = 0.25 + rng() * 0.3;
      const phase = rng() * Math.PI * 2;
      ctx.strokeStyle = `rgba(90,60,20,${0.3 + rng() * 0.25})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= TILE; x++) {
        const gy = baseY + Math.sin(x * freq * 0.3 + phase) * amp;
        if (x === 0) ctx.moveTo(x, gy); else ctx.lineTo(x, gy);
      }
      ctx.stroke();
    }
    // Plank end-joint seam at a random x within the row.
    const x = Math.floor(rng() * TILE);
    ctx.strokeStyle = `rgba(80,55,20,${0.5 + rng() * 0.2})`;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, y);
    ctx.lineTo(x + 0.5, y + rowH);
    ctx.stroke();
  }
  // Board-separator lines.
  ctx.strokeStyle = 'rgba(70,48,18,0.6)';
  for (let y = 0; y <= TILE; y += rowH) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5); ctx.lineTo(TILE, y + 0.5);
    ctx.stroke();
  }
  addFineGrain(ctx, TILE, rng, 7, 0.35);
  return canvas;
}

function cobbleTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#606060';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const scale2 = s * s;
  const count = Math.round(18 * scale2);
  for (let i = 0; i < count; i++) {
    const x = Math.floor(rng() * TILE);
    const y = Math.floor(rng() * TILE);
    const w = Math.round((2 + rng() * 3) * s);
    const h = Math.round((2 + rng() * 3) * s);
    const shade = (rng() - 0.5) * 60;
    ctx.fillStyle = `rgb(${Math.max(0,96+shade)|0},${Math.max(0,96+shade)|0},${Math.max(0,96+shade)|0})`;
    ctx.fillRect(x, y, w, h);
    // Mortar-like recessed border + bevel so each cobble reads as a bump.
    bevelRect(ctx, x, y, w, h, 0.2, 0.3);
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
  // Rougher, larger-grain speckle than the smooth stone/sand tiles.
  const roughCount = Math.round(40 * scale2);
  for (let i = 0; i < roughCount; i++) {
    const shade = 30 + Math.floor(rng() * 70);
    const sz = 1 + Math.floor(rng() * s);
    ctx.fillStyle = `rgba(${shade},${shade},${shade},0.5)`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), sz, sz);
  }
  addFineGrain(ctx, TILE, rng, 10, 0.4);
  return canvas;
}

function bedrockTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const scale2 = s * s;
  // Coarse, chunky rock blotches - rougher/larger-grain than the smooth
  // stone/sand tiles, matching bedrock's beat-up look.
  const blotchCount = Math.round(22 * scale2);
  for (let i = 0; i < blotchCount; i++) {
    const shade = 20 + Math.floor(rng() * 55);
    const sz = 1 + Math.floor(rng() * 2 * s);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), sz, sz);
  }
  // Fine speckle on top for grain (was the entire effect at 16px).
  const speckleCount = Math.round(60 * scale2);
  for (let i = 0; i < speckleCount; i++) {
    const shade = 20 + Math.floor(rng() * 50);
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(Math.floor(rng() * TILE), Math.floor(rng() * TILE), 1, 1);
  }
  // Random hairline cracks - dark on one side, faint light sliver on the
  // other, so they read as fissures rather than flat drawn lines.
  const crackCount = Math.round(4 * s);
  for (let i = 0; i < crackCount; i++) {
    const x0 = rng() * TILE, y0 = rng() * TILE;
    const ang = rng() * Math.PI * 2;
    const len = (4 + rng() * 6) * s;
    const x1 = x0 + Math.cos(ang) * len, y1 = y0 + Math.sin(ang) * len;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = Math.max(1, s * 0.5);
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    ctx.strokeStyle = 'rgba(90,90,90,0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0 + 1, y0 + 1); ctx.lineTo(x1 + 1, y1 + 1); ctx.stroke();
  }
  addFineGrain(ctx, TILE, rng, 10, 0.4);
  return canvas;
}

function iceTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  ctx.fillStyle = 'rgba(184,224,255,0.65)';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  // Frost-crack facets: irregular polygon slivers, alternating a lighter
  // and darker fill, so the surface reads as faceted ice chunks catching
  // light at slightly different angles rather than one flat blue square.
  const facets = Math.round(6 * s);
  for (let i = 0; i < facets; i++) {
    const cx = rng() * TILE, cy = rng() * TILE;
    const rad = (3 + rng() * 4) * s;
    const points = 4 + Math.floor(rng() * 2);
    ctx.beginPath();
    for (let p = 0; p < points; p++) {
      const ang = (p / points) * Math.PI * 2 + rng() * 0.5;
      const r = rad * (0.6 + rng() * 0.4);
      const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
      if (p === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = rng() > 0.5
      ? `rgba(255,255,255,${0.12 + rng() * 0.15})`
      : `rgba(90,150,210,${0.12 + rng() * 0.15})`;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  // Sharp crack lines on top of the facets.
  const crackCount = Math.round(12 * s);
  for (let i = 0; i < crackCount; i++) {
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    const x = rng() * TILE, y = rng() * TILE;
    ctx.moveTo(x, y); ctx.lineTo(x + (rng() - 0.5) * 6 * s, y + (rng() - 0.5) * 6 * s);
    ctx.stroke();
  }
  addFineGrain(ctx, TILE, rng, 6, 0.3);
  return canvas;
}

function oreTile(rng, baseColor, oreColor, oreCount) {
  const c = randTile(rng, baseColor, 18, 20);
  const ctx = c.getContext('2d');
  const s = TILE / 16;
  for (let i = 0; i < oreCount; i++) {
    const x = 1 + Math.floor(rng() * (TILE - 2));
    const y = 1 + Math.floor(rng() * (TILE - 2));
    const sz = Math.round((1 + rng() * 2) * s);
    ctx.fillStyle = `#${oreColor.toString(16).padStart(6, '0')}`;
    ctx.fillRect(x, y, sz, sz);
    // Light top-left / dark bottom-right bevel so each nugget reads as a
    // small raised bump embedded in the rock rather than a flat sticker.
    bevelRect(ctx, x, y, sz, sz, 0.4, 0.35);
    ctx.fillStyle = `rgba(255,255,255,${0.3 + rng() * 0.3})`;
    ctx.fillRect(x, y, 1, 1);
  }
  return c;
}

function flowerTile(rng, color) {
  // Left mostly alone (not in the bevel/grain pass): this is a tiny cutout
  // sprite icon, not a block-surface material, so mortar/wood-grain/bevel
  // treatment doesn't apply - only its hardcoded 16px coordinates needed
  // rescaling so the flower still fills the tile properly at TILE=32.
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  ctx.fillStyle = '#3a8a3a';
  ctx.fillRect(7 * s, 8 * s, 2 * s, 8 * s);
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  const cx = 8 * s, cy = 6 * s;
  const rad = 2 * s;
  for (let dx = -rad; dx <= rad; dx++) {
    for (let dy = -rad; dy <= rad; dy++) {
      if (dx * dx + dy * dy <= rad * rad) ctx.fillRect(cx + dx, cy + dy, 1, 1);
    }
  }
  ctx.fillStyle = '#fff7a8';
  ctx.fillRect(cx, cy, s, s);
  return canvas;
}

function tallGrassTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const scale2 = s * s;
  const blades = Math.round(22 * scale2);
  for (let i = 0; i < blades; i++) {
    const x = 1 + Math.floor(rng() * (TILE - 2));
    const w = Math.max(1, Math.round(s * (0.6 + rng() * 0.4)));
    const h = Math.round((4 + rng() * 8) * s);
    const shade = Math.floor(rng() * 50);
    ctx.fillStyle = `rgba(${80 + shade},${160 + shade},${70 + shade},${0.6 + rng() * 0.4})`;
    ctx.fillRect(x, TILE - h, w, h);
    // Slight light/dark edge on each blade for a rounded, not-flat look.
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(x, TILE - h, 1, h);
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(x + w - 1, TILE - h, 1, h);
  }
  return canvas;
}

function craftingTopTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c4a35a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const border = Math.round(1 * s);
  const inset = border + Math.round(1 * s);
  const gridSize = TILE - inset * 2;
  ctx.fillStyle = '#6b4423';
  ctx.fillRect(border, border, TILE - border * 2, TILE - border * 2);
  ctx.fillStyle = '#a67c48';
  ctx.fillRect(inset, inset, gridSize, gridSize);
  // 3x3 grid of crafting cells, each with its own light/dark bevel so they
  // read as individually recessed slots rather than one flat panel.
  const cell = gridSize / 3;
  for (let cx = 0; cx < 3; cx++) {
    for (let cy = 0; cy < 3; cy++) {
      const x = inset + cx * cell, y = inset + cy * cell;
      bevelRect(ctx, x, y, cell, cell, 0.12, 0.28);
    }
  }
  ctx.strokeStyle = '#5a3d1c';
  ctx.lineWidth = Math.max(1, border);
  ctx.beginPath();
  for (let i = 1; i < 3; i++) {
    ctx.moveTo(inset + i * cell, inset); ctx.lineTo(inset + i * cell, inset + gridSize);
    ctx.moveTo(inset, inset + i * cell); ctx.lineTo(inset + gridSize, inset + i * cell);
  }
  ctx.stroke();
  // Wood-grain flecks on the outer frame for material detail.
  const fleckCount = Math.round(10 * s * s);
  for (let i = 0; i < fleckCount; i++) {
    const x = Math.floor(rng() * TILE), y = Math.floor(rng() * TILE);
    if (x > border && x < TILE - border && y > border && y < TILE - border) continue;
    ctx.fillStyle = `rgba(90,60,20,${0.2 + rng() * 0.2})`;
    ctx.fillRect(x, y, 1, 1);
  }
  return canvas;
}

function craftingSideTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c4a35a';
  ctx.fillRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const b = Math.round(1 * s);
  ctx.fillStyle = '#8b5a2b';
  ctx.fillRect(b, b, TILE - b * 2, TILE - b * 2);
  bevelRect(ctx, b, b, TILE - b * 2, TILE - b * 2, 0.15, 0.25);
  ctx.fillStyle = '#555555';
  ctx.fillRect(3 * s, 4 * s, 10 * s, 3 * s);
  ctx.fillStyle = '#8b5a2b';
  ctx.fillRect(5 * s, 7 * s, 2 * s, 7 * s);
  // Wood-grain streaks on the front panel.
  const streaks = Math.round(6 * s);
  for (let i = 0; i < streaks; i++) {
    const y = b + rng() * (TILE - b * 2);
    ctx.strokeStyle = `rgba(60,38,14,${0.25 + rng() * 0.2})`;
    ctx.beginPath();
    ctx.moveTo(b, y); ctx.lineTo(TILE - b, y + (rng() - 0.5) * 2 * s);
    ctx.stroke();
  }
  return canvas;
}

function furnaceTopTile(rng) {
  const c = randTile(rng, 0x606060, 20, 20);
  const ctx = c.getContext('2d');
  const s = TILE / 16;
  ctx.fillStyle = 'rgba(30,30,30,0.6)';
  ctx.fillRect(2 * s, 2 * s, 12 * s, 12 * s);
  ctx.fillStyle = 'rgba(60,60,60,0.5)';
  ctx.fillRect(3 * s, 3 * s, 10 * s, 10 * s);
  bevelRect(ctx, 2 * s, 2 * s, 12 * s, 12 * s, 0.08, 0.25);
  return c;
}

function furnaceSideTile(rng) {
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  const stone = randTile(rng, 0x5a5a5a, 18, 16);
  ctx.drawImage(stone, 0, 0);
  const s = TILE / 16;
  // Dark firebox mouth with a warm glowing interior - the one thing that
  // has to read as "this is a furnace" at a glance from across a room.
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(4 * s, 8 * s, 8 * s, 6 * s);
  ctx.fillStyle = '#ff8a2c';
  ctx.fillRect(5 * s, 9 * s, 6 * s, 4 * s);
  ctx.fillStyle = '#ffd27a';
  ctx.fillRect(6 * s, 10 * s, 4 * s, 2 * s);
  // Bevel around the firebox opening so it reads as a recessed hole.
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = Math.max(1, s * 0.5);
  ctx.strokeRect(4 * s + 0.5, 8 * s + 0.5, 8 * s - 1, 6 * s - 1);
  return canvas;
}

function fireTile(rng) {
  // A static flame silhouette (no animation - the cross-quad rendering
  // this uses, same as tall grass/flowers, has no per-frame texture swap
  // today) built from 3 layered teardrop flames so it doesn't read as a
  // flat orange rectangle.
  const canvas = document.createElement('canvas');
  canvas.width = TILE; canvas.height = TILE;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, TILE, TILE);
  const s = TILE / 16;
  const flame = (cx, baseY, w, h, colorStops) => {
    const grad = ctx.createLinearGradient(cx, baseY, cx, baseY - h);
    for (const [t, c] of colorStops) grad.addColorStop(t, c);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx - w / 2, baseY);
    ctx.quadraticCurveTo(cx - w * 0.7, baseY - h * 0.55, cx, baseY - h);
    ctx.quadraticCurveTo(cx + w * 0.7, baseY - h * 0.55, cx + w / 2, baseY);
    ctx.closePath();
    ctx.fill();
  };
  flame(8 * s, 16 * s, 13 * s, 15 * s, [[0, 'rgba(255,90,0,0.95)'], [0.55, 'rgba(255,140,0,0.9)'], [1, 'rgba(255,210,90,0.85)']]);
  flame(5 * s, 16 * s, 7 * s, 11 * s, [[0, 'rgba(255,60,0,0.9)'], [1, 'rgba(255,180,60,0.85)']]);
  flame(11 * s, 16 * s, 7 * s, 12 * s, [[0, 'rgba(255,70,0,0.9)'], [1, 'rgba(255,190,70,0.85)']]);
  addFineGrain(ctx, TILE, rng, 12, 0.4);
  return canvas;
}

function registerTile(name, canvas) {
  if (ATLAS_TILES.has(name)) return ATLAS_TILES.get(name);
  const idx = nextTileIndex++;
  const col = idx % ATLAS_COLS;
  const row = Math.floor(idx / ATLAS_COLS);
  const u0 = col / ATLAS_COLS;
  const v0 = 1 - (row + 1) / ATLAS_ROWS;
  const u1 = (col + 1) / ATLAS_COLS;
  const v1 = 1 - row / ATLAS_ROWS;
  const entry = { u0, v0, u1, v1 };
  ATLAS_TILES.set(name, entry);
  const ctx = atlasData.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, col * TILE, row * TILE);
  return entry;
}

export function buildTextureAtlas() {
  ATLAS_TILES.clear();
  nextTileIndex = 0;
  const rows = ATLAS_ROWS; // must match ATLAS_ROWS above - was a separate hardcoded 4, easy to drift out of sync
  atlasData = document.createElement('canvas');
  atlasData.width = TILE * ATLAS_COLS;
  atlasData.height = TILE * rows;

  const rng = createRNG(WORLD_SEED + 999);

  registerTile('grass_top',     grassTopTile(rng));
  registerTile('grass_side',    grassSideTile(rng));
  registerTile('dirt',          randTile(rng, 0x8b5a2b, 18, 16));
  registerTile('stone',         randTile(rng, 0x808080, 18, 16));
  registerTile('sand',          randTile(rng, 0xf4e4bc, 14, 8));
  registerTile('water',         waterTile(rng));
  registerTile('log_top',       logTopTile(rng));
  registerTile('log_side',      logSideTile(rng));
  registerTile('leaves',        leavesTile(rng));
  registerTile('snow',          randTile(rng, 0xfafafa, 8, 4));
  registerTile('bedrock',       bedrockTile(rng));
  registerTile('glass',         glassTile());
  registerTile('brick',         brickTile(rng));
  registerTile('planks',        planksTile(rng));
  registerTile('cobble',        cobbleTile(rng));
  registerTile('cactus_top',    cactusTopTile(rng));
  registerTile('cactus_side',   cactusSideTile(rng));
  registerTile('cactus_bottom', cactusTopTile(rng));
  registerTile('flower_red',    flowerTile(rng, 0xff5577));
  registerTile('flower_yellow', flowerTile(rng, 0xffe066));
  registerTile('ice',           iceTile(rng));
  registerTile('gravel',        randTile(rng, 0x9a9a9a, 30, 36));
  registerTile('clay',          randTile(rng, 0xb0b4c2, 10, 6));
  registerTile('tall_grass',    tallGrassTile(rng));
  registerTile('coal_ore',      oreTile(rng, 0x808080, 0x222222, 6));
  registerTile('iron_ore',      oreTile(rng, 0x808080, 0xd0a370, 5));
  registerTile('gold_ore',      oreTile(rng, 0x808080, 0xf4d35e, 4));
  registerTile('diamond_ore',   oreTile(rng, 0x808080, 0x9be7ff, 3));
  registerTile('crafting_top',  craftingTopTile(rng));
  registerTile('crafting_side', craftingSideTile(rng));
  registerTile('furnace_top',   furnaceTopTile(rng));
  registerTile('furnace_side',  furnaceSideTile(rng));
  registerTile('fire',          fireTile(rng));

  if (atlasTexture) atlasTexture.dispose();
  atlasTexture = new THREE.CanvasTexture(atlasData);
  atlasTexture.magFilter = THREE.NearestFilter;
  atlasTexture.minFilter = THREE.NearestFilter;
  atlasTexture.wrapS = THREE.ClampToEdgeWrapping;
  atlasTexture.wrapT = THREE.ClampToEdgeWrapping;
  atlasTexture.colorSpace = THREE.SRGBColorSpace;
  atlasTexture.needsUpdate = true;

  // Bump map: every tile's grain/bevel/mortar-line detail (addFineGrain,
  // bevelRect, etc.) was drawn as brightness variation in the color atlas
  // already - converting that same atlas to grayscale and feeding it to
  // THREE.MeshPhongMaterial's bumpMap turns that painted-on brightness into
  // actual per-pixel surface-normal perturbation, so light and shadow catch
  // the grain/bevel/mortar as if it were real geometry, not just a flat
  // texture. This is the same trick real Minecraft shader packs use (they
  // don't model individual blades of grass either) - no new geometry, no
  // new authored data, just reusing the color atlas's own brightness as a
  // heightmap.
  if (atlasBumpTexture) atlasBumpTexture.dispose();
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = atlasData.width;
  bumpCanvas.height = atlasData.height;
  const bumpCtx = bumpCanvas.getContext('2d');
  bumpCtx.drawImage(atlasData, 0, 0);
  const img = bumpCtx.getImageData(0, 0, bumpCanvas.width, bumpCanvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    d[i] = d[i + 1] = d[i + 2] = lum;
  }
  bumpCtx.putImageData(img, 0, 0);
  atlasBumpTexture = new THREE.CanvasTexture(bumpCanvas);
  atlasBumpTexture.magFilter = THREE.NearestFilter;
  atlasBumpTexture.minFilter = THREE.NearestFilter;
  atlasBumpTexture.wrapS = THREE.ClampToEdgeWrapping;
  atlasBumpTexture.wrapT = THREE.ClampToEdgeWrapping;
  atlasBumpTexture.needsUpdate = true;

  return atlasTexture;
}

export function getAtlasTexture() {
  return atlasTexture;
}

export function getAtlasBumpTexture() {
  return atlasBumpTexture;
}

// Order of tiles registered in buildTextureAtlas(). Used by the hotbar icon
// painter to look up a tile's atlas coordinates from its logical name.
const TILE_ORDER = [
  'grass_top','grass_side','dirt','stone','sand','water','log_top','log_side',
  'leaves','snow','bedrock','glass','brick','planks','cobble','cactus_top',
  'cactus_side','cactus_bottom','flower_red','flower_yellow','ice','gravel',
  'clay','tall_grass','coal_ore','iron_ore','gold_ore','diamond_ore',
  'crafting_top','crafting_side','furnace_top','furnace_side','fire',
];
export function getTileIndex(name) {
  const i = TILE_ORDER.indexOf(name);
  return i >= 0 ? i : null;
}
export function getTileCanvas() {
  return atlasData;
}

// Block `tiles` objects only define top/side/bottom. Map the mesh builder's
// six face names onto that smaller set (previously this indexed `tiles[face]`
// directly, which is undefined for north/south/east/west, so every block's
// four side faces silently rendered with its TOP texture instead of its side
// texture - e.g. grass/wood/cactus sides all looked like their tops).
const FACE_TO_TILE_KEY = {
  top: 'top', bottom: 'bottom',
  north: 'side', south: 'side', east: 'side', west: 'side',
};
export function getTileUV(blockId, face) {
  const b = getBlock(blockId);
  if (!b || !b.tiles) return ATLAS_TILES.get('stone');
  const key = FACE_TO_TILE_KEY[face] || 'top';
  const name = b.tiles[key] || b.tiles.top || 'stone';
  return ATLAS_TILES.get(name) || ATLAS_TILES.get('stone');
}

// Direct name lookup - for decorative geometry (see GrassOverlay) that isn't
// a real block and so has no blockId to route through getTileUV above.
export function getTileUVByName(name) {
  return ATLAS_TILES.get(name) || ATLAS_TILES.get('stone');
}


// (Face geometry/AO tables for chunk meshing now live in mesher.js.)

// ----------------------------------------------------------------------------
// Biome grass tinting. BIOME_INFO.grass (blocks.js) defines a per-biome grass
// color, but it was previously never applied anywhere - every biome rendered
// the exact same grass_top/leaves tile color. Precompute a per-biome RGB
// multiplier (relative to the Plains grass color the tile art was drawn
// against) once, then apply it as a vertex-color tint on grass tops and
// leaves during mesh building so forests/deserts/snow read as visually
// distinct, the way Minecraft's biome color map works.
const REFERENCE_GRASS = BIOME_INFO[BIOMES.PLAINS].grass;
function hexToRGB(hex) {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}
const BIOME_GRASS_TINT = {};
{
  const [rr, rg, rb] = hexToRGB(REFERENCE_GRASS);
  for (const biome of Object.values(BIOMES)) {
    const info = BIOME_INFO[biome];
    const [r, g, b] = hexToRGB(info ? info.grass : REFERENCE_GRASS);
    BIOME_GRASS_TINT[biome] = [r / (rr || 1), g / (rg || 1), b / (rb || 1)];
  }
}
const NO_TINT = [1, 1, 1];

// ----------------------------------------------------------------------------
// Chunk + world
// ----------------------------------------------------------------------------

export class Chunk {
  constructor(cx, cz) {
    this.cx = cx;
    this.cz = cz;
    this.blocks = new Uint8Array(CHUNK_SIZE * CHUNK_HEIGHT * CHUNK_SIZE);
    this.dirty = true;
    this.mesh = null;
    this.waterMesh = null;
    this.cutoutMesh = null;
  }

  idx(lx, y, lz) {
    return (y * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;
  }

  getBlock(lx, y, lz) {
    if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) return BLOCK.AIR.id;
    if (y < 0 || y >= CHUNK_HEIGHT) return BLOCK.AIR.id;
    return this.blocks[this.idx(lx, y, lz)];
  }

  setBlock(lx, y, lz, id) {
    if (lx < 0 || lx >= CHUNK_SIZE || lz < 0 || lz >= CHUNK_SIZE) return;
    if (y < 0 || y >= CHUNK_HEIGHT) return;
    this.blocks[this.idx(lx, y, lz)] = id;
    this.dirty = true;
  }
}

export class World {
  // `headless: true` skips canvas/material/atlas setup so this class can run
  // on a Node.js server (terrain generation + collision only, no rendering -
  // there's no DOM there for buildTextureAtlas's canvas calls).
  constructor(scene, { headless = false } = {}) {
    this.scene = scene;
    this.headless = headless;
    this.chunks = new Map();
    this.heightNoise  = createNoise2D(WORLD_SEED);
    this.continentNoise = createNoise2D(WORLD_SEED + 11);
    this.detailNoise  = createNoise2D(WORLD_SEED + 1);
    this.oreNoise     = createNoise2D(WORLD_SEED + 5);
    this.caveNoise    = createNoise3D(WORLD_SEED + 71);
    this.treeNoise    = createNoise2D(WORLD_SEED + 2);
    this.tempNoise    = createNoise2D(WORLD_SEED + 31);
    this.moistNoise   = createNoise2D(WORLD_SEED + 47);
    this.flowerNoise  = createNoise2D(WORLD_SEED + 53);
    this.cactusNoise  = createNoise2D(WORLD_SEED + 59);
    this.chunksToBuild = [];
    this.buildSet = new Set();

    // Physics: falling sand/gravel, basic fluid flow, fire spread - see
    // notifyBlockChanged/updatePhysics below. Client-side only (like the
    // villages/Taj Mahal/arena landmarks), not run on the headless server
    // instance - it's local terrain-response flavor, not something other
    // players' block-edit sync depends on.
    this._fallQueue = [];
    this._fallQueued = new Set();
    this._fluidQueue = [];
    this._fluidQueued = new Set();
    this._activeFires = new Map(); // "x,y,z" -> {age, lifespan}
    this._fireTickTimer = 0;

    if (!headless) {
      this.atlas = buildTextureAtlas();
      // Solid terrain uses MeshPhongMaterial (not Basic/Lambert) so the
      // day/night sun + ambient lights (sky.js) actually change how bright
      // the world looks, and now also picks up a low, dim specular
      // highlight - shininess kept low (12) and specular dark (0x2a2a2a) so
      // it reads as "slightly glossy in bright sun" like a modern shader
      // pack, not wet plastic. Cutout foliage below stays Lambert - a
      // specular highlight looks wrong on flat leaves/flowers/cactus.
      // Faces carry a flat per-face normal (see buildChunkMesh) so this is
      // still cheap to light.
      this.solidMaterial = new THREE.MeshPhongMaterial({
        map: this.atlas,
        vertexColors: true,
        shininess: 12,
        specular: 0x2a2a2a,
        bumpMap: getAtlasBumpTexture(),
        // Tuned by eye - too high turns grain into visible "static"/noise
        // banding across a whole flat wall as the sun moves, too low is
        // indistinguishable from no bump map at all.
        bumpScale: 0.35,
      });
      this.waterUniforms = { uTime: { value: 0 } };
      // Phong instead of Basic: previously water completely ignored every
      // scene light, so it looked exactly as bright at midnight as at
      // noon while every other surface in the world dimmed and brightened
      // with the day/night cycle - one of the more obvious "this isn't
      // really lit" tells. Phong's built-in Blinn-Phong specular term also
      // gives water a real sun-glint highlight (brightest near the sun's
      // reflection, fading with viewing angle) for free, without having to
      // hand-roll a fresnel term into a Basic material's shader chunks.
      this.waterMaterial = new THREE.MeshPhongMaterial({
        map: this.atlas,
        vertexColors: true,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        side: THREE.DoubleSide,
        shininess: 150,
        specular: 0xffffff,
      });
      this.waterMaterial.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = this.waterUniforms.uTime;
        shader.vertexShader = `
          uniform float uTime;
          ${shader.vertexShader}
        `;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          if (normal.y > 0.5) {
            transformed.y += sin(position.x * 1.5 + uTime * 2.5) * 0.08 + cos(position.z * 1.5 + uTime * 2.0) * 0.08;
          }
          `
        );
      };
      this.cutoutMaterial = new THREE.MeshLambertMaterial({
        map: this.atlas,
        vertexColors: true,
        transparent: true,
        alphaTest: 0.1,
        side: THREE.DoubleSide,
      });
      // Wind sway: leaves/tall grass/flowers are static-shaded like everything
      // else, which is one of the clearer "this world doesn't have real air
      // in it" tells - real vegetation never holds perfectly still. Same
      // onBeforeCompile trick as the water wave displacement above, just
      // applied horizontally and scaled by how high up a vertex is within
      // its block (fract(position.y) is ~0 at a block's bottom face and ~1
      // at its top - see the pushFace vertex layout in buildChunkMesh),
      // so a plant's base stays anchored and only its top actually sways.
      this.windUniforms = { uTime: { value: 0 } };
      this.cutoutMaterial.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = this.windUniforms.uTime;
        shader.vertexShader = `
          uniform float uTime;
          ${shader.vertexShader}
        `;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          float heightFrac = fract(position.y + 0.001);
          float swayPhase = position.x * 0.8 + position.z * 0.6;
          transformed.x += sin(swayPhase + uTime * 1.6) * 0.06 * heightFrac;
          transformed.z += cos(swayPhase * 1.3 + uTime * 1.3) * 0.05 * heightFrac;
          `
        );
      };
    }
  }

  update(time) {
    if (this.waterUniforms) {
      this.waterUniforms.uTime.value = time;
    }
    if (this.windUniforms) {
      this.windUniforms.uTime.value = time;
    }
  }

  // Integer key (no string allocation) - getBlockAt runs millions of times
  // during meshing. Valid for |chunk coord| < 32768.
  chunkKey(cx, cz) { return (cx & 0xffff) * 65536 + (cz & 0xffff); }
  getChunk(cx, cz) { return this.chunks.get(this.chunkKey(cx, cz)); }

  // Deterministic per-column seed so vegetation placement only depends on
  // (seed, wx, wz), never on chunk generation order - required so the
  // server and every client produce byte-identical terrain from the seed.
  columnSeed(wx, wz) {
    let h = (WORLD_SEED ^ 0x9e3779b9) >>> 0;
    h = Math.imul(h ^ wx, 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ wz, 0xc2b2ae35) >>> 0;
    h ^= h >>> 16;
    return h >>> 0;
  }

  worldToChunk(wx, wz) {
    return [Math.floor(wx / CHUNK_SIZE), Math.floor(wz / CHUNK_SIZE)];
  }

  getHeightAt(wx, wz) {
    const continent = fbm(this.continentNoise, wx * 0.0035, wz * 0.0035, 4, 2.0, 0.5);
    const baseScale = 0.012;
    const hills = fbm(this.heightNoise, wx * baseScale, wz * baseScale, 4, 2.0, 0.5);
    const detail = fbm(this.detailNoise, wx * 0.05, wz * 0.05, 2) * 0.3;
    const mountains = ridged(this.heightNoise, wx * 0.0045, wz * 0.0045, 5, 2.1, 0.5);

    const isOcean = continent < 0.42;
    const isMountain = continent > 0.62 && mountains > 0.5;
    let h;
    if (isOcean) {
      h = STONE_BASE_LEVEL + Math.floor((continent - 0.2) * 12);
    } else if (isMountain) {
      h = MOUNTAIN_LEVEL + Math.floor(mountains * 20) + Math.floor(detail * 4);
    } else {
      // Boosted terrain height to ensure land is above water level
      h = STONE_BASE_LEVEL + 6 + Math.floor((hills - 0.2) * 26 + detail * 6);
    }
    if (h < 1) h = 1;
    if (h >= CHUNK_HEIGHT - 2) h = CHUNK_HEIGHT - 3;
    return h;
  }

  getBiomeAt(wx, wz) {
    const continent = fbm(this.continentNoise, wx * 0.0035, wz * 0.0035, 4, 2.0, 0.5);
    const mountains = ridged(this.heightNoise, wx * 0.0045, wz * 0.0045, 5, 2.1, 0.5);
    const temp = fbm(this.tempNoise, wx * 0.004, wz * 0.004, 3);
    const moist = fbm(this.moistNoise, wx * 0.005, wz * 0.005, 3);
    const h = this.getHeightAt(wx, wz);
    if (continent < 0.42) return BIOMES.OCEAN;
    if (h <= WATER_LEVEL + 2) return BIOMES.BEACH;
    if (h >= MOUNTAIN_LEVEL + 8 || (continent > 0.62 && mountains > 0.55)) {
      if (temp < 0.5) return BIOMES.SNOW;
      return BIOMES.MOUNTAINS;
    }
    if (h >= SNOW_LEVEL) return BIOMES.SNOW;
    if (temp < 0.4) return BIOMES.TAIGA;
    if (moist < 0.35) return BIOMES.DESERT;
    if (moist < 0.6) return BIOMES.PLAINS;
    return BIOMES.FOREST;
  }

  generateChunkData(chunk) {
    const { cx, cz } = chunk;
    const SIZE = CHUNK_SIZE;
    const HEIGHT = CHUNK_HEIGHT;
    const blocks = chunk.blocks;
    const idx = (x, y, z) => (y * SIZE + z) * SIZE + x;
    const treeNoise = this.treeNoise;
    const flowerNoise = this.flowerNoise;
    const cactusNoise = this.cactusNoise;
    if (!chunk.tint) chunk.tint = new Float32Array(SIZE * SIZE * 3);

    for (let lx = 0; lx < SIZE; lx++) {
      for (let lz = 0; lz < SIZE; lz++) {
        const wx = cx * SIZE + lx;
        const wz = cz * SIZE + lz;
        const h = this.getHeightAt(wx, wz);
        const biome = this.getBiomeAt(wx, wz);
        const tint = BIOME_GRASS_TINT[biome] || NO_TINT;
        const tIdx = (lz * SIZE + lx) * 3;
        chunk.tint[tIdx] = tint[0]; chunk.tint[tIdx + 1] = tint[1]; chunk.tint[tIdx + 2] = tint[2];
        const isBeach = biome === BIOMES.BEACH || biome === BIOMES.OCEAN;
        const isSnowy = biome === BIOMES.SNOW || biome === BIOMES.TAIGA;
        const isDesert = biome === BIOMES.DESERT;
        const isMountain = biome === BIOMES.MOUNTAINS;
        const isOcean = biome === BIOMES.OCEAN;
        // Only cold-climate oceans should get a frozen surface cap - previously
        // every ocean column froze regardless of temperature (deserts included).
        const temp = fbm(this.tempNoise, wx * 0.004, wz * 0.004, 3);
        const isFrozenOcean = isOcean && temp < 0.35;
        // Underground cave carving (3D noise). Skipped near bedrock and near
        // the surface so caves don't turn into open pits or crack the crust.
        const caveCarveMinY = 2;

        for (let y = 0; y < HEIGHT; y++) {
          let blockId = BLOCK.AIR.id;
          if (y === 0) {
            blockId = BLOCK.BEDROCK.id;
          } else if (y < h) {
            if (y < h - 4) {
              const oreRoll = this.oreNoise(wx * 0.13, wz * 0.13 + y * 0.07);
              if (y < 12 && oreRoll > 0.78) blockId = BLOCK.DIAMOND.id;
              else if (y < 22 && oreRoll > 0.74) blockId = BLOCK.GOLD.id;
              else if (y < 36 && oreRoll > 0.70) blockId = BLOCK.IRON.id;
              else if (oreRoll > 0.64) blockId = BLOCK.COAL.id;
              else blockId = BLOCK.STONE.id;
              // Add gravel/clay patches
              if (oreRoll > 0.92 && y < h - 8) blockId = BLOCK.GRAVEL.id;
              if (oreRoll < 0.08 && y < h - 6 && (biome === BIOMES.BEACH || biome === BIOMES.OCEAN)) blockId = BLOCK.CLAY.id;
              // Carve caves through the stone/ore layer with 3D noise, same
              // way Minecraft cuts tunnels through anything underground.
              if (y >= caveCarveMinY) {
                const caveVal = fbm3(this.caveNoise, wx * 0.045, y * 0.08, wz * 0.045, 3, 2.0, 0.5);
                if (caveVal > 0.66) blockId = BLOCK.AIR.id;
              }
            } else if (y < h - 1) {
              blockId = isBeach ? BLOCK.SAND.id : (isDesert ? BLOCK.SAND.id : BLOCK.DIRT.id);
            } else {
              if (isBeach || isDesert) blockId = BLOCK.SAND.id;
              else if (isSnowy) blockId = BLOCK.SNOW.id;
              else if (isMountain && h > MOUNTAIN_LEVEL + 6) blockId = BLOCK.STONE.id;
              else blockId = BLOCK.GRASS.id;
            }
          } else if (y > h && y <= WATER_LEVEL) {
            if (isFrozenOcean && y === Math.floor(WATER_LEVEL)) {
              blockId = BLOCK.ICE.id;
            } else {
              blockId = BLOCK.WATER.id;
            }
          }
          if (blockId === BLOCK.GRASS.id && (y >= SNOW_LEVEL || (isSnowy && y > h - 1))) {
            blockId = BLOCK.SNOW.id;
          }
          blocks[idx(lx, y, lz)] = blockId;
        }

        // Vegetation on surface (actual ground block is at y = h - 1)
        if (h > WATER_LEVEL + 1 && h < SNOW_LEVEL - 2) {
          const groundY = h - 1;
          const surfBlock = blocks[idx(lx, groundY, lz)];
          // Fresh RNG per column, seeded from (seed, wx, wz) - never a
          // stream shared across columns/chunks, so this is reproducible
          // regardless of what order chunks are generated in.
          const plantRNG = createRNG(this.columnSeed(wx, wz));
          // Trees
          if (biome === BIOMES.FOREST || biome === BIOMES.PLAINS || biome === BIOMES.TAIGA) {
            const treeVal = treeNoise(wx * 0.5, wz * 0.5);
            const treeThreshold = biome === BIOMES.FOREST ? 0.55 : (biome === BIOMES.TAIGA ? 0.70 : 0.82);
            if (treeVal > treeThreshold) this.plantTree(blocks, idx, lx, groundY, lz, biome, plantRNG);
          }
          // Cacti in desert
          if (biome === BIOMES.DESERT) {
            const cVal = cactusNoise(wx * 0.7, wz * 0.7);
            if (cVal > 0.78) this.plantCactus(blocks, idx, lx, groundY, lz, plantRNG);
          }
          // Flowers and tall grass in plains/forest
          if (biome === BIOMES.PLAINS || biome === BIOMES.FOREST) {
            const fVal = flowerNoise(wx * 0.9, wz * 0.9);
            if (surfBlock === BLOCK.GRASS.id && plantRNG() < 0.15) {
              this.plantTallGrass(blocks, idx, lx, groundY, lz, fVal);
            }
          }
        }
      }
    }
    chunk.dirty = true;
  }

  // Rounder, layered canopies (radius tapers in/out per layer, using true
  // circular distance instead of Manhattan) with randomly-skipped edge
  // voxels so the silhouette looks like clumped foliage rather than a
  // solid diamond-shaped block. Taiga gets a distinct conical pine shape.
  // This is the main lever for a forest reading as "trees" instead of
  // "green cubes stacked on brown cubes".
  plantTree(blocks, idx, lx, groundY, lz, biome, rng) {
    const tall = biome === BIOMES.FOREST && rng() < 0.5;
    const trunkH = 4 + Math.floor(rng() * (tall ? 4 : 3));
    for (let i = 1; i <= trunkH; i++) {
      if (groundY + i < CHUNK_HEIGHT) blocks[idx(lx, groundY + i, lz)] = BLOCK.WOOD.id;
    }
    const top = groundY + trunkH;

    const place = (dx, y, dz) => {
      const x = lx + dx, z = lz + dz;
      if (x < 0 || x >= CHUNK_SIZE || z < 0 || z >= CHUNK_SIZE) return;
      if (y < 0 || y >= CHUNK_HEIGHT) return;
      if (blocks[idx(x, y, z)] === BLOCK.AIR.id) blocks[idx(x, y, z)] = BLOCK.LEAVES.id;
    };
    const ring = (y, r, coreChance) => {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
        for (let dz = -Math.ceil(r); dz <= Math.ceil(r); dz++) {
          const d2 = dx * dx + dz * dz;
          if (d2 > r * r + 0.9) continue;
          if (dx === 0 && dz === 0 && rng() > coreChance) continue;
          const edge = d2 > (r - 1) * (r - 1);
          if (edge && rng() < 0.3) continue; // ragged edge, not a perfect disc
          place(dx, y, dz);
        }
      }
    };

    if (biome === BIOMES.TAIGA) {
      // Conical pine: radius shrinks going up, small pointed cap on top.
      const layers = 5 + Math.floor(rng() * 2);
      for (let i = 0; i < layers; i++) {
        const r = Math.max(0.6, 2.2 - i * 0.5);
        // coreChance 0 for i===0 is fine either way - that position is
        // still inside the trunk (place() no-ops on non-air), but every
        // layer above the trunk top needs its center filled or the cone
        // renders hollow straight up its middle.
        ring(top - 1 + i, r, i === 0 ? 0 : 1);
      }
      place(0, top - 1 + layers, 0);
    } else {
      // Bushy/round canopy: narrower bottom and top, wider middle.
      const radius = 2 + (rng() < 0.35 ? 1 : 0);
      ring(top - 1, radius - 1, 0);
      ring(top,     radius,     1);
      ring(top + 1, radius,     1);
      ring(top + 2, radius - 1, 0.4);
      if (rng() < 0.5) place(0, top + 3, 0); // occasional extra height
    }
  }

  plantCactus(blocks, idx, lx, groundY, lz, rng) {
    const h = 2 + Math.floor(rng() * 2);
    for (let i = 1; i <= h; i++) {
      if (groundY + i < CHUNK_HEIGHT) blocks[idx(lx, groundY + i, lz)] = BLOCK.CACTUS.id;
    }
  }

  plantTallGrass(blocks, idx, lx, groundY, lz, fv) {
    if (fv > 0.92) blocks[idx(lx, groundY + 1, lz)] = BLOCK.YELLOW_FLOWER.id;
    else if (fv > 0.78) blocks[idx(lx, groundY + 1, lz)] = BLOCK.RED_FLOWER.id;
    else blocks[idx(lx, groundY + 1, lz)] = BLOCK.TALL_GRASS.id;
  }

  ensureChunk(cx, cz) {
    const key = this.chunkKey(cx, cz);
    let chunk = this.chunks.get(key);
    if (chunk) return chunk;
    chunk = new Chunk(cx, cz);
    const perfT0 = perfNow();
    this.generateChunkData(chunk);
    perfEnd('chunkGen', perfT0);
    this.chunks.set(key, chunk);
    return chunk;
  }

  getBlockAt(wx, wy, wz) {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return BLOCK.AIR.id;
    const [cx, cz] = this.worldToChunk(wx, wz);
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return BLOCK.AIR.id;
    const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    return chunk.getBlock(lx, wy, lz);
  }

  setBlockAt(wx, wy, wz, id) {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return;
    const [cx, cz] = this.worldToChunk(wx, wz);
    const chunk = this.ensureChunk(cx, cz);
    const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    chunk.blocks[chunk.idx(lx, wy, lz)] = id;
    chunk.dirty = true;
    // Rebuild the edited chunk's own mesh, not just its neighbors below -
    // every caller used to have to remember to separately call
    // requestChunkBuild on their own (main.js's markAroundDirty did this
    // after every player edit), which the new physics tick below can't do
    // since it edits many scattered chunks per frame with no single
    // "current chunk" to remember. requestChunkBuild dedupes via buildSet,
    // so this is a no-op if a caller also requests it explicitly.
    this.requestChunkBuild(chunk);
    this.markNeighborsDirty(wx, wz);
  }

  markNeighborsDirty(wx, wz) {
    // Previously this only flipped `dirty` without ever calling
    // requestChunkBuild, so it never actually queued a rebuild - it "worked"
    // only because main.js separately re-requests a 3x3 block of chunks on
    // every edit. Fixed so this method is correct standalone too.
    const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const mark = (cx, cz) => {
      const c = this.getChunk(cx, cz);
      if (c) { c.dirty = true; this.requestChunkBuild(c); }
    };
    if (lx === 0) mark(...this.worldToChunk(wx - 1, wz));
    if (lx === CHUNK_SIZE - 1) mark(...this.worldToChunk(wx + 1, wz));
    if (lz === 0) mark(...this.worldToChunk(wx, wz - 1));
    if (lz === CHUNK_SIZE - 1) mark(...this.worldToChunk(wx, wz + 1));
  }

  // ---------------------------------------------------------------------
  // Physics: falling sand/gravel, basic fluid flow, fire spread.
  //
  // Callers (main.js, after every player block edit) call
  // notifyBlockChanged() once at the edited position - it fans out to
  // whichever of the systems below might care, so callers never need to
  // know which physics systems exist or reach into their internals.
  // updatePhysics(dt) is ticked once per frame from main.js's loop() and
  // drains a bounded amount of work per frame so a big flood/burn/collapse
  // spreads visibly over time instead of freezing the game.
  // ---------------------------------------------------------------------

  notifyBlockChanged(wx, wy, wz) {
    this._queueFallCheck(wx, wy + 1, wz); // whatever was resting here may have lost support
    this._queueFluidCheck(wx, wy, wz, 0);
    this._queueFluidCheck(wx, wy - 1, wz, 0);
    this._queueFluidCheck(wx + 1, wy, wz, 0);
    this._queueFluidCheck(wx - 1, wy, wz, 0);
    this._queueFluidCheck(wx, wy, wz + 1, 0);
    this._queueFluidCheck(wx, wy, wz - 1, 0);
    const id = this.getBlockAt(wx, wy, wz);
    if (id === BLOCK.SAND.id || id === BLOCK.GRAVEL.id) this._queueFallCheck(wx, wy, wz);
  }

  // Ignites a block position: turns it to FIRE and starts tracking it for
  // spread/burnout/water-extinguish. Capped so a runaway forest fire can't
  // grow the active-fire set (and its per-tick scan cost) without bound.
  igniteAt(wx, wy, wz) {
    const key = `${wx},${wy},${wz}`;
    if (this._activeFires.has(key)) return;
    if (this._activeFires.size >= 200) return;
    this.setBlockAt(wx, wy, wz, BLOCK.FIRE.id);
    this._activeFires.set(key, { age: 0, lifespan: 6 + Math.random() * 8 });
  }

  _queueFallCheck(x, y, z) {
    const key = `${x},${y},${z}`;
    if (this._fallQueued.has(key)) return;
    this._fallQueued.add(key);
    this._fallQueue.push([x, y, z]);
  }

  _queueFluidCheck(x, y, z, depth) {
    if (y < 0 || y >= CHUNK_HEIGHT) return;
    const key = `${x},${y},${z}`;
    if (this._fluidQueued.has(key)) return;
    this._fluidQueued.add(key);
    this._fluidQueue.push([x, y, z, depth]);
  }

  updatePhysics(dt) {
    this._processFalling(96);
    this._processFluid(96);
    this._fireTickTimer += dt;
    if (this._fireTickTimer >= 0.6) {
      this._fireTickTimer = 0;
      this._processFire();
    }
  }

  _processFalling(budget) {
    let n = 0;
    while (this._fallQueue.length && n < budget) {
      const [x, y, z] = this._fallQueue.shift();
      this._fallQueued.delete(`${x},${y},${z}`);
      n++;
      const id = this.getBlockAt(x, y, z);
      if (id !== BLOCK.SAND.id && id !== BLOCK.GRAVEL.id) continue;
      const below = this.getBlockAt(x, y - 1, z);
      if (below !== BLOCK.AIR.id && below !== BLOCK.WATER.id) continue; // supported, settles
      this.setBlockAt(x, y, z, below);
      this.setBlockAt(x, y - 1, z, id);
      this._queueFallCheck(x, y - 1, z); // keep falling
      this._queueFallCheck(x, y + 1, z); // whatever was stacked above may now also fall
      this._queueFluidCheck(x, y, z, 0); // the vacated cell may need to fill with water
    }
  }

  // Simplified fluid model (not full per-cell fluid levels like vanilla):
  // water falls straight down through any air below existing water, and
  // spreads sideways up to a 6-block radius (matches vanilla's ~7-block
  // source range) across solid ground. Good enough for "digging into a
  // lake floods the tunnel" and "waterfalls down a cliff" without a full
  // fluid-level simulation.
  _processFluid(budget) {
    let n = 0;
    while (this._fluidQueue.length && n < budget) {
      const [x, y, z, depth] = this._fluidQueue.shift();
      this._fluidQueued.delete(`${x},${y},${z}`);
      n++;
      if (this.getBlockAt(x, y, z) !== BLOCK.AIR.id) continue;
      if (this.getBlockAt(x, y + 1, z) === BLOCK.WATER.id) {
        this.setBlockAt(x, y, z, BLOCK.WATER.id);
        this._queueFluidCheck(x, y - 1, z, 0); // falling resets the spread radius
        this._queueFluidCheck(x + 1, y, z, 1);
        this._queueFluidCheck(x - 1, y, z, 1);
        this._queueFluidCheck(x, y, z + 1, 1);
        this._queueFluidCheck(x, y, z - 1, 1);
        continue;
      }
      if (depth > 6) continue;
      const below = this.getBlockAt(x, y - 1, z);
      if (below === BLOCK.AIR.id) continue; // prefers falling - handled when a neighbor pours into it directly
      let hasWaterNeighbor = false;
      for (const [nx, ny, nz] of [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]]) {
        if (this.getBlockAt(nx, ny, nz) === BLOCK.WATER.id) { hasWaterNeighbor = true; break; }
      }
      if (!hasWaterNeighbor) continue;
      this.setBlockAt(x, y, z, BLOCK.WATER.id);
      this._queueFluidCheck(x, y - 1, z, 0);
      this._queueFluidCheck(x + 1, y, z, depth + 1);
      this._queueFluidCheck(x - 1, y, z, depth + 1);
      this._queueFluidCheck(x, y, z + 1, depth + 1);
      this._queueFluidCheck(x, y, z - 1, depth + 1);
    }
  }

  _processFire() {
    for (const [key, fire] of this._activeFires) {
      const [x, y, z] = key.split(',').map(Number);
      if (this.getBlockAt(x, y, z) !== BLOCK.FIRE.id) { this._activeFires.delete(key); continue; }
      const neighbors6 = [[x + 1, y, z], [x - 1, y, z], [x, y + 1, z], [x, y - 1, z], [x, y, z + 1], [x, y, z - 1]];
      let nearWater = false;
      for (const [nx, ny, nz] of neighbors6) {
        if (this.getBlockAt(nx, ny, nz) === BLOCK.WATER.id) { nearWater = true; break; }
      }
      if (nearWater) { this.setBlockAt(x, y, z, BLOCK.AIR.id); this._activeFires.delete(key); continue; }
      fire.age += 0.6;
      if (fire.age > fire.lifespan) { this.setBlockAt(x, y, z, BLOCK.AIR.id); this._activeFires.delete(key); continue; }
      if (Math.random() < 0.22) {
        const candidates = neighbors6.filter(([nx, ny, nz]) => getBlock(this.getBlockAt(nx, ny, nz))?.flammable);
        if (candidates.length) {
          const [nx, ny, nz] = candidates[Math.floor(Math.random() * candidates.length)];
          this.igniteAt(nx, ny, nz);
        }
      }
    }
  }

  requestChunkBuild(chunk) {
    if (this.buildSet.has(chunk)) return;
    this.buildSet.add(chunk);
    this.chunksToBuild.push(chunk);
  }

  // ---- Chunk meshing (off the main thread) -------------------------------
  // The mesher itself lives in mesher.js and runs in a Web Worker pool
  // (meshPool.js). The main thread only (1) copies a small padded block
  // snapshot per chunk, (2) hands it to a worker, and (3) turns the returned
  // vertex buffers into THREE meshes. Lookup tables for tile UVs are built
  // here (the atlas only exists on the main thread) and sent to the workers.
  _buildUVTable() {
    const table = new Float32Array(256 * 3 * 4);
    const faces = ['top', 'bottom', 'north']; // north stands for every side face
    for (let id = 0; id < 256; id++) {
      for (let k = 0; k < 3; k++) {
        const uv = getTileUV(id, faces[k]);
        table.set([uv.u0, uv.v0, uv.u1, uv.v1], (id * 3 + k) * 4);
      }
    }
    return table;
  }

  _ensureMeshPool() {
    if (!this.meshPool) {
      this.meshPool = new MeshPool(this._buildUVTable());
      this._meshSeq = 0;
    }
    return this.meshPool;
  }

  // Copy of the chunk's blocks plus a 1-block border from the 8 neighbours
  // (air where a neighbour isn't loaded - same as getBlockAt()). This is all
  // the mesher ever reads, so the worker needs nothing else from the world.
  _snapshotVolume(chunk) {
    const vol = new Uint8Array(PADDED_SIZE);
    const S = CHUNK_SIZE, H = CHUNK_HEIGHT;
    const own = chunk.blocks;
    for (let y = 0; y < H; y++) {
      for (let z = 0; z < S; z++) {
        const src = (y * S + z) * S;
        vol.set(own.subarray(src, src + S), padIndex(0, y, z));
      }
    }
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const nc = this.chunks.get(this.chunkKey(chunk.cx + dx, chunk.cz + dz));
        if (!nc) continue;
        const nb = nc.blocks;
        if (dx === 0) {
          // north/south neighbour: one full row of 16 per layer
          const sz = dz === -1 ? S - 1 : 0;
          const dzPad = dz === -1 ? -1 : S;
          for (let y = 0; y < H; y++) {
            const src = (y * S + sz) * S;
            vol.set(nb.subarray(src, src + S), padIndex(0, y, dzPad));
          }
        } else if (dz === 0) {
          // east/west neighbour: one column of 16 per layer
          const sx = dx === -1 ? S - 1 : 0;
          const dxPad = dx === -1 ? -1 : S;
          for (let y = 0; y < H; y++) {
            for (let z = 0; z < S; z++) vol[padIndex(dxPad, y, z)] = nb[(y * S + z) * S + sx];
          }
        } else {
          // diagonal neighbour: a single corner column
          const sx = dx === -1 ? S - 1 : 0;
          const sz = dz === -1 ? S - 1 : 0;
          const dxPad = dx === -1 ? -1 : S;
          const dzPad = dz === -1 ? -1 : S;
          for (let y = 0; y < H; y++) vol[padIndex(dxPad, y, dzPad)] = nb[(y * S + sz) * S + sx];
        }
      }
    }
    return vol;
  }

  // Turn one mesher result into THREE meshes, replacing the chunk's old ones.
  _applyMeshResult(chunk, result) {
    const make = (m, mat, prevMesh, castShadow) => {
      if (!m) {
        if (prevMesh) { this.scene.remove(prevMesh); prevMesh.geometry.dispose(); }
        return null;
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      geom.setAttribute('uv',       new THREE.BufferAttribute(m.uv, 2));
      geom.setAttribute('color',    new THREE.BufferAttribute(m.col, 3));
      geom.setAttribute('normal',   new THREE.BufferAttribute(m.nrm, 3));
      geom.setIndex(new THREE.BufferAttribute(m.idx, 1));
      // Bounding sphere was computed in the worker (same algorithm as
      // computeBoundingSphere) so the main thread doesn't walk every vertex.
      geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(m.sphere[0], m.sphere[1], m.sphere[2]), m.sphere[3]);
      if (prevMesh) { this.scene.remove(prevMesh); prevMesh.geometry.dispose(); }
      const mesh = new THREE.Mesh(geom, mat);
      mesh.frustumCulled = true;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      return mesh;
    };
    // Ground/stone/etc cast and receive; leaves cast dappled shadows onto the
    // ground below trees and also receive so overlapping canopy self-shadows;
    // water only receives - a flat water surface casting a shadow onto itself
    // looks wrong and is cheap to skip.
    chunk.mesh       = make(result.solid,  this.solidMaterial,  chunk.mesh,       true);
    chunk.waterMesh  = make(result.water,  this.waterMaterial,  chunk.waterMesh,  false);
    chunk.cutoutMesh = make(result.cutout, this.cutoutMaterial, chunk.cutoutMesh, true);
  }

  get meshInWorkers() {
    return !!this.meshPool && !this.meshPool.sync;
  }

  pendingBuildCount() {
    return this.chunksToBuild.length + (this.meshPool ? this.meshPool.inFlight + this.meshPool.results.length : 0);
  }

  // True while any chunk still has a mesh queued, being built, or waiting to
  // be applied - the loading screens wait on this instead of the raw queue.
  hasPendingBuilds() {
    return this.pendingBuildCount() > 0;
  }

  // Called every frame. `maxPerFrame` caps how many finished meshes are
  // turned into THREE objects this frame (the expensive main-thread part);
  // dispatching to the workers is always topped up to keep them busy. On the
  // synchronous fallback path it also caps how many chunks get meshed.
  processBuildQueue(maxPerFrame = 2) {
    const pool = this._ensureMeshPool();
    const t0 = perfNow();
    let did = 0;

    let dispatchBudget = pool.sync ? maxPerFrame : Infinity;
    while (this.chunksToBuild.length > 0 && dispatchBudget > 0 && pool.canAccept()) {
      const chunk = this.chunksToBuild.shift();
      this.buildSet.delete(chunk);
      if (!chunk.dirty) continue;
      const tSnap = perfNow();
      const volume = this._snapshotVolume(chunk);
      perfEnd('meshSnapshot', tSnap);
      chunk.dirty = false; // an edit while this is in flight sets it again and re-queues
      chunk._meshSeq = ++this._meshSeq;
      pool.submit({ chunk, seq: chunk._meshSeq, cx: chunk.cx, cz: chunk.cz, volume, tint: chunk.tint });
      dispatchBudget--;
      did++;
    }

    for (const r of pool.takeResults(maxPerFrame)) {
      did++;
      const chunk = r.chunk;
      if (this.chunks.get(this.chunkKey(chunk.cx, chunk.cz)) !== chunk) continue; // streamed out meanwhile
      if (r.failed) { // worker died with this job in flight: build it again
        chunk.dirty = true;
        this.requestChunkBuild(chunk);
        continue;
      }
      if (r.seq !== chunk._meshSeq) continue; // superseded by a newer build of the same chunk
      const tApply = perfNow();
      this._applyMeshResult(chunk, r.result);
      perfEnd('meshApply', tApply);
      perfRecord('chunkMesh', r.ms);
      perfRecord('meshLatency', performance.now() - r.submittedAt);
    }
    if (did > 0) perfEnd('buildQueue', t0);
  }

  unloadChunk(key, chunk) {
    for (const m of [chunk.mesh, chunk.waterMesh, chunk.cutoutMesh]) {
      if (m) {
        this.scene.remove(m);
        m.geometry.dispose();
      }
    }
    chunk.mesh = null;
    chunk.waterMesh = null;
    chunk.cutoutMesh = null;
    // Previously a chunk that was still queued for meshing (buildSet/
    // chunksToBuild) but got streamed out before its turn would still get
    // built later by processBuildQueue and re-added to the scene - a ghost
    // mesh for a chunk no longer tracked in `this.chunks`, which then could
    // never be cleaned up again. Cancel any pending build first.
    if (this.buildSet.has(chunk)) {
      this.buildSet.delete(chunk);
      const qi = this.chunksToBuild.indexOf(chunk);
      if (qi !== -1) this.chunksToBuild.splice(qi, 1);
    }
    this.chunks.delete(key);
  }

  // Place a column of blocks with a given id and height.
  _col(wx, wz, y0, h, id) {
    for (let y = y0; y < y0 + h && y < CHUNK_HEIGHT; y++) {
      this.setBlockAt(wx, y, wz, id);
    }
  }
  // Fill a rectangular area with a given id.
  _fill(x0, z0, x1, z1, y, id) {
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        this.setBlockAt(x, y, z, id);
      }
    }
  }
  // Fill a cuboid.
  _cuboid(x0, y0, z0, x1, y1, z1, id) {
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          if (y < CHUNK_HEIGHT) this.setBlockAt(x, y, z, id);
        }
      }
    }
  }
  // Hollow cuboid (walls only).
  _hollowBox(x0, y0, z0, x1, y1, z1, id) {
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          if (y >= CHUNK_HEIGHT) continue;
          const isWall = (x===x0||x===x1||z===z0||z===z1||y===y0||y===y1);
          if (isWall) this.setBlockAt(x, y, z, id);
        }
      }
    }
  }
  // Arch: left and right columns + top row.
  _arch(x, y0, z, h, w, id) {
    // Left column
    for (let dy = 0; dy < h; dy++) this.setBlockAt(x, y0 + dy, z, id);
    // Right column
    for (let dy = 0; dy < h; dy++) this.setBlockAt(x + w - 1, y0 + dy, z, id);
    // Top row
    for (let dx = 0; dx < w; dx++) this.setBlockAt(x + dx, y0 + h, z, id);
  }

  // A real curved dome, built from an ellipsoid equation instead of a
  // hand-tuned per-layer radius lookup table. Each horizontal slice's radius
  // follows sqrt(1 - t^2) (a genuine circular cross-section, Minecraft-style
  // rasterized), so the silhouette is smoothly curved and looks right at any
  // size - a bigger dome just resolves the same curve with more voxels.
  //
  // `bulge` (0..~0.4) shifts the ellipsoid's center below yBase, so the
  // widest cross-section happens slightly ABOVE the springline rather than
  // exactly at it. That's what turns a plain hemisphere into the flared,
  // bulbous "onion dome" silhouette real Mughal domes have: the dome bulges
  // out wider than its drum before curving back in to a point.
  // Returns the apex Y (top-most solid layer) so callers can stack a finial.
  _dome(cx, cz, yBase, radius, height, id, bulge = 0.18) {
    const vR = height / (1 - bulge);
    const centerY = yBase - bulge * vR;
    const apexY = Math.min(CHUNK_HEIGHT - 1, Math.round(centerY + vR));
    let lastY = yBase;
    for (let y = yBase; y <= apexY; y++) {
      const t = (y - centerY) / vR;
      if (t <= -1 || t >= 1) continue;
      const rAtY = radius * Math.sqrt(1 - t * t);
      const rr = Math.round(rAtY);
      if (rr <= 0) {
        this.setBlockAt(cx, y, cz, id);
      } else {
        for (let dx = -rr; dx <= rr; dx++) {
          for (let dz = -rr; dz <= rr; dz++) {
            if (dx * dx + dz * dz <= rr * rr + rr) this.setBlockAt(cx + dx, y, cz + dz, id);
          }
        }
      }
      lastY = y;
    }
    return lastY;
  }

  // A pointed (ogee-style) arch opening carved into a wall, using a cosine
  // taper instead of a hand-written step ladder - so the same formula gives
  // a good-looking arch whether it's 8 blocks wide or 16. `cx` is the arch's
  // horizontal center, `z` the wall's world-Z, `y0` the springline (where the
  // opening starts), `halfWidth` half the opening's width, `height` the
  // opening's height at its center.
  _pointedArch(cx, y0, z, halfWidth, height, voidId) {
    for (let dx = -halfWidth; dx <= halfWidth; dx++) {
      const edge = Math.abs(dx) / (halfWidth + 0.5);
      const openH = Math.round(height * Math.cos(edge * (Math.PI / 2)));
      for (let dy = 0; dy < openH; dy++) this.setBlockAt(cx + dx, y0 + dy, z, voidId);
    }
  }
  // Build a Taj Mahal at target world coordinates.
  // bx,bz = front-left corner of platform.
  //
  // This is a from-scratch rewrite of the original hand-tuned version. Two
  // real problems drove that: (1) the old dome's finial peaked at baseY+36,
  // and at this build site baseY=16 -> world-y 52, which was already above
  // the old CHUNK_HEIGHT=48 ceiling, so the finial (and the top slice of the
  // dome) were silently discarded by setBlockAt every time. (2) the dome and
  // arches were built from small hand-written lookup tables of radii/step
  // heights, which don't scale - making the building bigger meant redoing
  // the tables by hand and they still didn't look truly round. Both the
  // dome and the iwan (pointed arch) openings now come from the `_dome` and
  // `_pointedArch` helpers above, which compute a real curve (an ellipse
  // cross-section per layer, a cosine taper per arch) from the requested
  // size - so this scales cleanly and the dome is genuinely round, not a
  // stepped approximation. The whole building is also ~40% larger in
  // footprint and taller, and "marble" now uses the Snow tile (bright
  // white) instead of Stone (mid-gray), which reads far closer to the real
  // building's white marble.
  buildTajMahal(bx, bz) {
    // Materials. "Wm" (white marble) uses the Snow block - its tile is
    // near-white, matching the real Taj Mahal's marble far better than the
    // mid-gray Stone tile the old version used for the whole building.
    const Wm = BLOCK.SNOW.id;      // white marble (facades, dome, minarets)
    const S = BLOCK.SAND.id;       // sandstone paving / edging
    const B = BLOCK.BRICK.id;      // red sandstone (plinth, garden walls, inlay)
    const G = BLOCK.GLASS.id;      // window glazing
    const W = BLOCK.WATER.id;      // pools / channels
    const O = BLOCK.GOLD.id;       // gold trim, finials
    const D = BLOCK.DIAMOND.id;    // gem finials
    const C = BLOCK.COBBLE.id;     // dark stone accents (calligraphy bands, coping)
    const L = BLOCK.ICE.id;        // frost-white decorative medallion
    const A = BLOCK.AIR.id;

    // ---- Overall dimensions (all bigger than the original) ----
    const PW = 44, PD = 32;                 // platform footprint
    const MW = 30, MD = 22;                 // mausoleum footprint
    const mx = bx + Math.floor((PW - MW) / 2);
    const mz = bz + Math.floor((PD - MD) / 2);
    const WALL_BOTTOM_OFFSET = 5;           // wall starts this far above the platform deck
    const WALL_H = 16;                      // wall height (was 11)
    const CHAMFER = 3;                      // corner chamfer depth (was a flat 2-block clip)

    const siteCx = bx + Math.floor(PW / 2), siteCz = bz + Math.floor(PD / 2);
    const FLAT = this.getHeightAt(siteCx, siteCz);
    const baseY = FLAT + 1;

    // Flatten the platform + forecourt (garden channels self-level per
    // column further out, so they don't need pre-flattening here).
    for (let x = bx - 1; x <= bx + PW + 3; x++) {
      for (let z = bz - 1; z <= bz + PD + 9; z++) {
        const h = this.getHeightAt(x, z);
        if (h < FLAT) for (let y = h + 1; y <= FLAT; y++) this.setBlockAt(x, y, z, S);
        if (h > FLAT && h < CHUNK_HEIGHT - 1) for (let y = FLAT + 1; y <= h; y++) this.setBlockAt(x, y, z, A);
      }
    }

    // ===== PLATFORM: red sandstone plinth + white marble deck =====
    this._cuboid(bx, baseY, bz, bx + PW - 1, baseY + 1, bz + PD - 1, B);
    this._cuboid(bx, baseY + 2, bz, bx + PW - 1, baseY + 4, bz + PD - 1, Wm);
    // Gold inlay border on the marble deck
    this._fill(bx + 2, bz + 2, bx + PW - 3, bz + 3, baseY + 4, O);
    this._fill(bx + 2, bz + PD - 4, bx + PW - 3, bz + PD - 3, baseY + 4, O);
    this._fill(bx + 2, bz + 4, bx + 3, bz + PD - 5, baseY + 4, O);
    this._fill(bx + PW - 4, bz + 4, bx + PW - 3, bz + PD - 5, baseY + 4, O);

    // ===== GRAND STAIRCASE (front = +Z), fans outward as it descends =====
    const archCx = mx + Math.floor(MW / 2);
    const archZ = mz + MD;
    const STAIR_STEPS = 8;
    for (let s = 0; s < STAIR_STEPS; s++) {
      this._cuboid(archCx - 6 + s, baseY - 1 - s, bz + PD, archCx + 5 - s, baseY - 1 - s, bz + PD + 3 + s, Wm);
    }
    for (let s = 0; s < STAIR_STEPS - 1; s++) {
      this._cuboid(archCx - 7, baseY - 1 - s, bz + PD + s, archCx - 7, baseY, bz + PD + 3 + s, B);
      this._cuboid(archCx + 6, baseY - 1 - s, bz + PD + s, archCx + 6, baseY, bz + PD + 3 + s, B);
    }

    // ===== MAIN MAUSOLEUM =====
    const wallBottom = baseY + WALL_BOTTOM_OFFSET;
    const wallTop = wallBottom + WALL_H - 1;
    this._cuboid(mx, baseY + 5, mz, mx + MW - 1, baseY + 5, mz + MD - 1, Wm); // roof slab under the walls
    this._hollowBox(mx, wallBottom, mz, mx + MW - 1, wallTop, mz + MD - 1, Wm);
    this._cuboid(mx, wallBottom, mz, mx + MW - 1, wallTop, mz, Wm);           // solid end walls
    this._cuboid(mx, wallBottom, mz + MD - 1, mx + MW - 1, wallTop, mz + MD - 1, Wm);

    // Chamfered (octagonal) corners - a real triangular chamfer instead of
    // a flat 2-block clip, so the mausoleum reads as an octagon like the
    // real building rather than a plain rectangle with clipped corners.
    const corners = [
      [mx, mz, 1, 1], [mx + MW - 1, mz, -1, 1],
      [mx, mz + MD - 1, 1, -1], [mx + MW - 1, mz + MD - 1, -1, -1],
    ];
    for (const [ccx, ccz, sx, sz] of corners) {
      for (let dy = wallBottom; dy <= wallTop; dy++) {
        for (let i = 0; i < CHAMFER; i++) {
          for (let j = 0; j <= CHAMFER - 1 - i; j++) {
            this.setBlockAt(ccx + sx * i, dy, ccz + sz * j, A);
          }
        }
      }
    }

    // Red sandstone inlay bands + a dark calligraphy band, scaled to the
    // taller wall.
    this._fill(mx + 1, mz + 1, mx + MW - 2, mz + MD - 2, wallBottom + 4, B);
    this._fill(mx + 1, mz + 1, mx + MW - 2, mz + MD - 2, wallBottom + 8, B);
    this._fill(mx + 2, mz + 2, mx + MW - 3, mz + MD - 3, wallBottom + 12, B);
    for (let x = mx + 2; x <= mx + MW - 3; x++) {
      this.setBlockAt(x, wallBottom + 6, mz + MD - 1, C);
      this.setBlockAt(x, wallBottom + 6, mz, C);
    }

    // ===== GRAND IWANS (pointed arches), front + back =====
    const IWAN_HW = 7, IWAN_H = WALL_H - 2;
    const buildIwan = (z, frameZ, goldZ) => {
      for (const side of [-1, 1]) {
        for (let dy = wallBottom; dy <= wallTop; dy++) {
          this.setBlockAt(archCx + side * (IWAN_HW + 1), dy, frameZ, Wm);
          this.setBlockAt(archCx + side * (IWAN_HW + 2), dy, frameZ, Wm);
        }
        for (let dy = wallBottom; dy <= wallTop; dy++) {
          this.setBlockAt(archCx + side * (IWAN_HW + 3), dy, goldZ, O);
        }
      }
      // Gold lintel capping the arch recess.
      this._fill(archCx - (IWAN_HW + 3), goldZ, archCx + (IWAN_HW + 3), goldZ, wallTop + 1, O);
      this._pointedArch(archCx, wallBottom, z, IWAN_HW, IWAN_H, A);
    };
    buildIwan(archZ, archZ, archZ + 1);      // front
    buildIwan(mz - 1, mz - 1, mz - 2);        // back

    // ===== SIDE IWANS (smaller, on the long walls) =====
    const SIDE_HW = 5, SIDE_H = 10, sideCenterZ = mz + Math.floor(MD / 2);
    for (const sx of [mx - 1, mx + MW]) {
      for (let dy = 0; dy < SIDE_H + 2; dy++) {
        for (let dz = -SIDE_HW - 1; dz <= SIDE_HW + 1; dz++) this.setBlockAt(sx, wallBottom + dy, sideCenterZ + dz, Wm);
      }
      for (let dz = -SIDE_HW; dz <= SIDE_HW; dz++) {
        const edge = Math.abs(dz) / (SIDE_HW + 0.5);
        const openH = Math.round(SIDE_H * Math.cos(edge * (Math.PI / 2)));
        for (let dy = 1; dy < openH; dy++) this.setBlockAt(sx, wallBottom + dy, sideCenterZ + dz, A);
      }
    }

    // ===== ARCHED WINDOWS along the long walls =====
    for (let posZ = mz + 2; posZ <= mz + MD - 3; posZ += 4) {
      for (const wx of [mx + 1, mx + MW - 2]) {
        this.setBlockAt(wx, wallBottom + 3, posZ, G); this.setBlockAt(wx, wallBottom + 4, posZ, G);
        this.setBlockAt(wx, wallBottom + 5, posZ, G); this.setBlockAt(wx, wallBottom + 6, posZ, G);
        this.setBlockAt(wx, wallBottom + 2, posZ, B); this.setBlockAt(wx, wallBottom + 7, posZ, B);
      }
    }

    // ===== ROOF CORNICE + DRUM =====
    const domeX = archCx, domeZ = mz + Math.floor(MD / 2);
    this._hollowBox(mx - 1, wallTop + 1, mz - 1, mx + MW, wallTop + 1, mz + MD, B);
    const DRUM_R = 8, drumBottom = wallTop + 2, drumTop = drumBottom + 2;
    for (let y = drumBottom; y <= drumTop; y++) {
      for (let dx = -DRUM_R; dx <= DRUM_R; dx++) {
        for (let dz = -DRUM_R; dz <= DRUM_R; dz++) {
          if (dx * dx + dz * dz <= DRUM_R * DRUM_R + DRUM_R) this.setBlockAt(domeX + dx, y, domeZ + dz, Wm);
        }
      }
    }
    // Frost-white medallion inlay on the roof, plus a solid gold ring at
    // the top of the drum where the dome springs from.
    for (let dx = -6; dx <= 6; dx++) {
      for (let dz = -6; dz <= 6; dz++) {
        if (dx * dx + dz * dz <= 36) this.setBlockAt(domeX + dx, wallTop + 1, domeZ + dz, L);
      }
    }
    const goldY = drumTop + 1;
    for (let dx = -DRUM_R; dx <= DRUM_R; dx++) {
      for (let dz = -DRUM_R; dz <= DRUM_R; dz++) {
        const d2 = dx * dx + dz * dz;
        if (d2 <= DRUM_R * DRUM_R + DRUM_R && d2 > (DRUM_R - 1) * (DRUM_R - 1) + (DRUM_R - 1)) {
          this.setBlockAt(domeX + dx, goldY, domeZ + dz, O);
        }
      }
    }

    // ===== MAIN CURVED ONION DOME (see _dome above) =====
    const domeApexY = this._dome(domeX, domeZ, goldY + 1, 9, 16, Wm, 0.2);
    this._cuboid(domeX, domeApexY + 1, domeZ, domeX, domeApexY + 2, domeZ, O);
    this.setBlockAt(domeX, domeApexY + 3, domeZ, D);

    // ===== 4 CHHATRIS (corner domed kiosks) =====
    for (const [ox, oz] of [[-11, 0], [11, 0], [0, -8], [0, 8]]) {
      const chX = domeX + ox, chZ = domeZ + oz;
      this._cuboid(chX - 1, wallTop + 1, chZ - 1, chX + 1, wallTop + 4, chZ + 1, Wm);
      const chApex = this._dome(chX, chZ, wallTop + 5, 3, 5, Wm, 0.15);
      this.setBlockAt(chX, chApex + 1, chZ, O);
      this.setBlockAt(chX, chApex + 2, chZ, D);
    }

    // ===== 4 MINARETS (4-tier, domed caps) =====
    const minaretPositions = [
      [bx + 3, bz + 3], [bx + PW - 7, bz + 3],
      [bx + 3, bz + PD - 7], [bx + PW - 7, bz + PD - 7],
    ];
    const MINARET_SHAFT_TOP = baseY + 4 + 32;
    for (const [mnX, mnZ] of minaretPositions) {
      this._cuboid(mnX, baseY + 4, mnZ, mnX + 3, baseY + 5, mnZ + 3, B);
      this._cuboid(mnX, baseY + 6, mnZ, mnX + 3, MINARET_SHAFT_TOP, mnZ + 3, Wm);
      for (const h of [baseY + 13, baseY + 20, baseY + 27, baseY + 34]) {
        this._cuboid(mnX - 1, h, mnZ - 1, mnX + 4, h, mnZ + 4, B);
        this._cuboid(mnX - 1, h + 1, mnZ - 1, mnX - 1, h + 1, mnZ + 4, Wm);
        this._cuboid(mnX + 4, h + 1, mnZ - 1, mnX + 4, h + 1, mnZ + 4, Wm);
        this._cuboid(mnX, h + 1, mnZ - 1, mnX + 3, h + 1, mnZ - 1, Wm);
        this._cuboid(mnX, h + 1, mnZ + 4, mnX + 3, h + 1, mnZ + 4, Wm);
      }
      const mt = MINARET_SHAFT_TOP + 1;
      this._cuboid(mnX, mt, mnZ, mnX + 3, mt, mnZ + 3, Wm);
      const mnApex = this._dome(mnX + 2, mnZ + 2, mt + 1, 2, 4, Wm, 0.15);
      this._cuboid(mnX + 2, mnApex + 1, mnZ + 2, mnX + 2, mnApex + 2, mnZ + 2, O);
      this.setBlockAt(mnX + 2, mnApex + 3, mnZ + 2, D);
    }

    // ===== CHARBAGH GARDENS with water channels =====
    const gz = bz + PD + 12;
    // N-S channel
    for (let px = archCx - 1; px <= archCx + 1; px++) {
      for (let pz = gz; pz <= gz + 13; pz++) {
        for (let y = this.getHeightAt(px, pz); y > FLAT - 1; y--) this.setBlockAt(px, y, pz, A);
        this.setBlockAt(px, FLAT - 1, pz, C); this.setBlockAt(px, FLAT, pz, W);
      }
    }
    // E-W channel
    for (let px = archCx - 8; px <= archCx + 8; px++) {
      for (let pz = gz + 5; pz <= gz + 8; pz++) {
        for (let y = this.getHeightAt(px, pz); y > FLAT - 1; y--) this.setBlockAt(px, y, pz, A);
        this.setBlockAt(px, FLAT - 1, pz, C); this.setBlockAt(px, FLAT, pz, W);
      }
    }
    // Channel borders
    for (let px = archCx - 2; px <= archCx + 2; px++) { this.setBlockAt(px, FLAT + 1, gz - 1, S); this.setBlockAt(px, FLAT + 1, gz + 14, S); }
    for (let pz = gz - 1; pz <= gz + 14; pz++) { this.setBlockAt(archCx - 2, FLAT + 1, pz, S); this.setBlockAt(archCx + 2, FLAT + 1, pz, S); }
    // Cypress trees in the 4 quadrants
    for (const [tx, tz] of [[archCx - 9, gz + 2], [archCx + 9, gz + 2], [archCx - 9, gz + 10], [archCx + 9, gz + 10]]) {
      this.setBlockAt(tx, FLAT + 1, tz, C);
      for (let y = FLAT + 2; y <= FLAT + 6; y++) this.setBlockAt(tx, y, tz, BLOCK.WOOD.id);
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            if (dx * dx + dz * dz < 3) this.setBlockAt(tx + dx, FLAT + 7 + dy, tz + dz, BLOCK.LEAVES.id);
          }
        }
      }
    }

    // ===== REFLECTING POOL =====
    for (let px = archCx - 7; px <= archCx + 7; px++) {
      for (let pz = gz + 17; pz <= gz + 28; pz++) {
        for (let y = this.getHeightAt(px, pz); y > FLAT - 2; y--) this.setBlockAt(px, y, pz, A);
        this.setBlockAt(px, FLAT - 2, pz, C); this.setBlockAt(px, FLAT - 1, pz, W);
      }
    }
    // Pool border + gold corner accents
    for (let px = archCx - 8; px <= archCx + 8; px++) { this.setBlockAt(px, FLAT + 1, gz + 16, S); this.setBlockAt(px, FLAT + 1, gz + 29, S); }
    for (let pz = gz + 16; pz <= gz + 29; pz++) { this.setBlockAt(archCx - 8, FLAT + 1, pz, S); this.setBlockAt(archCx + 8, FLAT + 1, pz, S); }
    this.setBlockAt(archCx - 8, FLAT + 1, gz + 16, O); this.setBlockAt(archCx + 8, FLAT + 1, gz + 16, O);
    this.setBlockAt(archCx - 8, FLAT + 1, gz + 29, O); this.setBlockAt(archCx + 8, FLAT + 1, gz + 29, O);

    // ===== RED SANDSTONE PERIMETER WALL =====
    const wallZ = gz + 31;
    for (let px = bx; px <= bx + PW - 1; px++) {
      this._cuboid(px, FLAT + 1, wallZ, px, FLAT + 3, wallZ, B);
      if (px % 3 === 0) this.setBlockAt(px, FLAT + 4, wallZ, Wm);
    }
    for (const sw of [bx, bx + PW - 1]) {
      for (let pz = bz; pz <= wallZ; pz++) {
        this._cuboid(sw, FLAT + 1, pz, sw, FLAT + 3, pz, B);
        if (pz % 3 === 0) this.setBlockAt(sw, FLAT + 4, pz, Wm);
      }
    }
  }

  // A walled-off gun-fight arena for Arcade mode (see main.js), built at a
  // fixed remote location far from the survival spawn/Taj Mahal so it never
  // collides with normal world generation or terraforming. Every client
  // builds it deterministically the same way the Taj Mahal is built (see
  // start() in main.js) - the server also builds it headlessly at boot
  // (server/index.js) so gun-hit line-of-sight checks agree with what
  // players actually see. Flat rather than terraced/multi-level on purpose:
  // ramps/platforms are an easy follow-up once the core gunfight loop is
  // proven, and a flat arena with symmetric cover is far less likely to
  // hide a geometry bug (an unreachable spot, a step a player can't climb).
  buildArcadeArena(bx, bz) {
    const SIZE = 48;
    const baseY = 20;
    const wallH = 8;
    const FLOOR = BLOCK.STONE.id;
    const WALL = BLOCK.COBBLE.id;
    const COVER = BLOCK.BRICK.id;

    const x0 = bx, z0 = bz, x1 = bx + SIZE - 1, z1 = bz + SIZE - 1;

    this._cuboid(x0 - 1, baseY, z0 - 1, x1 + 1, baseY + wallH + 4, z1 + 1, BLOCK.AIR.id);
    this._fill(x0, z0, x1, z1, baseY, FLOOR);
    // Perimeter walls only, starting one block ABOVE the floor - _hollowBox
    // isn't used here because it caps the bottom/top of its bounds as solid
    // "walls" too (it's built for a fully sealed room), which would bury
    // the FLOOR fill above under a solid COBBLE slab across the entire
    // arena instead of just its edges. Open-topped on purpose (see the
    // comment above this method).
    this._cuboid(x0 - 1, baseY + 1, z0 - 1, x1 + 1, baseY + wallH, z0 - 1, WALL); // north
    this._cuboid(x0 - 1, baseY + 1, z1 + 1, x1 + 1, baseY + wallH, z1 + 1, WALL); // south
    this._cuboid(x0 - 1, baseY + 1, z0 - 1, x0 - 1, baseY + wallH, z1 + 1, WALL); // west
    this._cuboid(x1 + 1, baseY + 1, z0 - 1, x1 + 1, baseY + wallH, z1 + 1, WALL); // east

    // 8 cover boxes in 4-fold rotational symmetry - no spawn corner has an
    // inherent cover advantage over another.
    const half = SIZE / 2;
    const spots = [
      [10, 10, 3, 2, 3], [10, half - 1, 4, 3, 2], [10, SIZE - 14, 3, 2, 3],
      [half - 1, 10, 2, 3, 4], [half - 1, SIZE - 14, 2, 3, 4],
      [SIZE - 14, 10, 3, 2, 3], [SIZE - 14, half - 1, 4, 3, 2], [SIZE - 14, SIZE - 14, 3, 2, 3],
    ];
    for (const [dx, dz, w, h, d] of spots) {
      this._cuboid(bx + dx, baseY + 1, bz + dz, bx + dx + w, baseY + h, bz + dz + d, COVER);
    }

    const inset = 4;
    return {
      floorY: baseY,
      centerX: bx + Math.floor(half),
      centerZ: bz + Math.floor(half),
      spawns: [
        { x: bx + inset, z: bz + inset },
        { x: bx + SIZE - 1 - inset, z: bz + inset },
        { x: bx + inset, z: bz + SIZE - 1 - inset },
        { x: bx + SIZE - 1 - inset, z: bz + SIZE - 1 - inset },
      ],
    };
  }

  // Flattens [x0,x1]x[z0,z1] to the tallest column's height within it, capping
  // built-up columns with `capId` (so raised ground still looks like natural
  // terrain rather than exposed dirt) and clearing columns that were taller.
  // Returns the resulting flat height, so callers can build directly on it.
  _flattenArea(x0, z0, x1, z1, capId = BLOCK.GRASS.id, fillId = BLOCK.DIRT.id) {
    let flatH = 0;
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) flatH = Math.max(flatH, this.getHeightAt(x, z));
    }
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const h = this.getHeightAt(x, z);
        if (h < flatH) {
          this._cuboid(x, h + 1, z, x, flatH - 1, z, fillId);
          this.setBlockAt(x, flatH, z, capId);
        } else if (h > flatH) {
          this._cuboid(x, flatH + 1, z, x, Math.min(h, CHUNK_HEIGHT - 2), z, BLOCK.AIR.id);
        }
      }
    }
    return flatH;
  }

  // A simple gable/pitched roof: each layer shrinks the depth (z) span by 1
  // on both ends while keeping the full width, so the profile tapers to a
  // ridge line - the same silhouette a player builds by hand with a
  // triangular roof in vanilla Minecraft.
  _pitchedRoof(x0, z0, x1, z1, y0, id) {
    let zz0 = z0, zz1 = z1, y = y0;
    while (zz0 <= zz1) {
      this._cuboid(x0, y, zz0, x1, y, zz1, id);
      zz0++; zz1--; y++;
    }
  }

  // Straight L-shaped walking path (x-run then z-run) surfaced in gravel,
  // used to connect village houses back to the central well.
  _pathTo(x0, z0, x1, z1, y) {
    let x = x0, z = z0;
    const stepX = x1 > x0 ? 1 : (x1 < x0 ? -1 : 0);
    const stepZ = z1 > z0 ? 1 : (z1 < z0 ? -1 : 0);
    while (x !== x1) { this.setBlockAt(x, y, z, BLOCK.GRAVEL.id); x += stepX; }
    while (z !== z1) { this.setBlockAt(x, y, z, BLOCK.GRAVEL.id); z += stepZ; }
    this.setBlockAt(x1, y, z1, BLOCK.GRAVEL.id);
  }

  // A single village house: log-framed corner posts, plank walls on a
  // ground-level plank floor (no raised threshold, so the doorway is
  // walkable straight through), glass windows, and a pitched plank roof
  // with 1-block eaves. `bx,bz` is the front-left corner; `rng` is unused
  // today but threaded through so per-house variation (trim color, furniture
  // placement) can be added later without changing the call sites in
  // buildVillage(). Returns the doorway position so buildVillage() can path
  // a road to it.
  buildHouse(bx, bz, w, d, rng, { hasFurnace = false, hasCraftingTable = true, big = false } = {}) {
    const LOG = BLOCK.WOOD.id;
    const PL = BLOCK.PLANKS.id;
    const GL = BLOCK.GLASS.id;
    const A = BLOCK.AIR.id;

    const baseY = this._flattenArea(bx - 1, bz - 1, bx + w, bz + d);
    const x1 = bx + w - 1, z1 = bz + d - 1;
    const wallH = big ? 5 : 4;

    // Ground-level plank floor
    this._fill(bx, bz, x1, z1, baseY, PL);

    // Walls + flat ceiling (see _hollowBox: its y0/y1 faces are solid across
    // the whole span, which doubles as the ceiling here - door/windows are
    // carved through afterward, same recipe buildTajMahal uses for its
    // iwan/window openings).
    this._hollowBox(bx, baseY + 1, bz, x1, baseY + wallH, z1, PL);

    // Corner posts, log-framed
    for (const [cx, cz] of [[bx, bz], [x1, bz], [bx, z1], [x1, z1]]) {
      this._cuboid(cx, baseY + 1, cz, cx, baseY + wallH, cz, LOG);
    }

    // Doorway centered on the south (+Z) wall, straight through from the
    // walkable ground-level floor - no step needed to enter.
    const doorX = bx + Math.floor(w / 2);
    this._cuboid(doorX, baseY + 1, z1, doorX, baseY + 2, z1, A);

    // Windows
    const winY = baseY + 2;
    if (w >= 5) {
      this.setBlockAt(bx, winY, bz + Math.floor(d / 2), GL);
      this.setBlockAt(x1, winY, bz + Math.floor(d / 2), GL);
    }
    if (d >= 5) {
      this.setBlockAt(bx + Math.floor(w / 2), winY, bz, GL);
    }

    // Pitched roof, overhanging the walls by 1 block on every side (eaves)
    this._pitchedRoof(bx - 1, bz - 1, x1 + 1, z1 + 1, baseY + wallH + 1, PL);

    // Furnishing
    if (hasCraftingTable) this.setBlockAt(bx + 1, baseY + 1, bz + 1, BLOCK.CRAFTING_TABLE.id);
    if (hasFurnace) this.setBlockAt(x1 - 1, baseY + 1, z1 - 1, BLOCK.FURNACE.id);

    return { doorX, doorZ: z1, baseY };
  }

  // A cobblestone well with a water basin and a log-post/plank canopy -
  // the classic Minecraft village centerpiece.
  buildWell(bx, bz) {
    const CB = BLOCK.COBBLE.id;
    const LOG = BLOCK.WOOD.id;
    const PL = BLOCK.PLANKS.id;
    const W = BLOCK.WATER.id;

    const baseY = this._flattenArea(bx - 1, bz - 1, bx + 5, bz + 5);
    this._fill(bx, bz, bx + 4, bz + 4, baseY - 1, CB);
    this._fill(bx + 1, bz + 1, bx + 3, bz + 3, baseY, W);
    for (let y = baseY; y <= baseY + 1; y++) {
      for (let x = bx; x <= bx + 4; x++) {
        for (let z = bz; z <= bz + 4; z++) {
          if (x === bx || x === bx + 4 || z === bz || z === bz + 4) this.setBlockAt(x, y, z, CB);
        }
      }
    }
    for (const [cx, cz] of [[bx, bz], [bx + 4, bz], [bx, bz + 4], [bx + 4, bz + 4]]) {
      this._cuboid(cx, baseY + 2, cz, cx, baseY + 4, cz, LOG);
    }
    this._fill(bx - 1, bz - 1, bx + 5, bz + 5, baseY + 5, PL);
    return { centerX: bx + 2, centerZ: bz + 2, baseY };
  }

  // A small village: a central well with several houses ringed around it,
  // gravel paths connecting each house's doorway back to the well. `seed`
  // makes the layout reproducible (same village every time this site is
  // built, matching how buildTajMahal/buildArcadeArena are deterministic).
  buildVillage(bx, bz, seed = 1) {
    const rng = createRNG(seed);
    const SIZE = 46;
    const flatH = this._flattenArea(bx - 2, bz - 2, bx + SIZE + 2, bz + SIZE + 2);
    const baseY = flatH + 1;

    const wellX = bx + Math.floor(SIZE / 2) - 2;
    const wellZ = bz + Math.floor(SIZE / 2) - 2;
    this.buildWell(wellX, wellZ);

    const houseSpots = [
      { x: bx + 2,             z: bz + 2,             w: 7, d: 6 },
      { x: bx + SIZE - 9,      z: bz + 2,              w: 6, d: 7 },
      { x: bx + 2,             z: bz + SIZE - 8,       w: 6, d: 6 },
      { x: bx + SIZE - 10,     z: bz + SIZE - 9,       w: 8, d: 7, big: true },
      { x: bx + Math.floor(SIZE / 2) - 3, z: bz + 2,   w: 6, d: 6 },
    ];

    const houses = [];
    for (let i = 0; i < houseSpots.length; i++) {
      const spot = houseSpots[i];
      const info = this.buildHouse(spot.x, spot.z, spot.w, spot.d, rng, {
        hasFurnace: i % 2 === 0,
        big: !!spot.big,
      });
      // Path ends just outside the well's ring wall, not on the water tile
      // itself, so 5 converging paths don't all overwrite the basin water.
      this._pathTo(info.doorX, info.doorZ, wellX + 2, wellZ - 1, flatH);
      houses.push(info);
    }

    // `houses` (door positions + floor height per house) lets main.js spawn
    // one villager per house right at its doorstep, instead of scattering
    // them randomly across the site where they might land outside any house.
    return { centerX: wellX + 2, centerZ: wellZ + 2, baseY, bx, bz, size: SIZE, houses };
  }

  // Ring-searches outward from (targetX,targetZ) for a village-sized patch of
  // land that's dry (above water level) and reasonably flat (checked at the
  // footprint's corners + center), skipping ocean/beach biomes - the same
  // "search outward in rings" strategy findSpawn() below uses for the
  // player's own spawn point.
  findVillageSite(targetX, targetZ, footprint = 50) {
    for (let radius = 0; radius < 40; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
          const wx = targetX + dx * 8;
          const wz = targetZ + dz * 8;
          const biome0 = this.getBiomeAt(wx, wz);
          if (biome0 === BIOMES.OCEAN || biome0 === BIOMES.BEACH) continue;
          const h0 = this.getHeightAt(wx, wz);
          if (h0 <= WATER_LEVEL + 2) continue;

          let minH = h0, maxH = h0, ok = true;
          const half = footprint / 2;
          for (const [ox, oz] of [[0, 0], [footprint, 0], [0, footprint], [footprint, footprint], [half, half]]) {
            const b = this.getBiomeAt(wx + ox, wz + oz);
            if (b === BIOMES.OCEAN || b === BIOMES.BEACH) { ok = false; break; }
            const hh = this.getHeightAt(wx + ox, wz + oz);
            minH = Math.min(minH, hh);
            maxH = Math.max(maxH, hh);
          }
          if (!ok || maxH - minH > 6) continue;
          return { x: wx, z: wz };
        }
      }
    }
    return { x: targetX, z: targetZ };
  }

  findSpawn() {
    // Search in expanding rings for a land position above water level
    // with clear space above (no trees/obstructions in player height)
    for (let radius = 0; radius < 30; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
          const wx = dx * 3;
          const wz = dz * 3;
          const h = this.getHeightAt(wx, wz);
          // Need land well above water with at least 3 blocks of air above
          if (h > WATER_LEVEL + 2) {
            // Check if the 3 blocks above ground are air (no trees blocking)
            const aboveClear = 
              this.getBlockAt(wx, h + 1, wz) === BLOCK.AIR.id &&
              this.getBlockAt(wx, h + 2, wz) === BLOCK.AIR.id &&
              this.getBlockAt(wx, h + 3, wz) === BLOCK.AIR.id &&
              this.getBlockAt(wx, h + 4, wz) === BLOCK.AIR.id;
            if (aboveClear) {
              return { x: wx + 0.5, y: h, z: wz + 0.5 };
            }
          }
        }
      }
    }
    // Fallback
    return { x: 0.5, y: WATER_LEVEL + 5, z: 0.5 };
  }
}

// Decorative grass-blade overlay: a fixed pool of cross-quad instances kept
// near the player and re-anchored onto nearby grass columns as they move -
// deliberately NOT baked into chunk mesh building (which would mean
// touching buildChunkMesh's buffer/index bookkeeping for a purely cosmetic
// feature, and would cost triangles for every loaded chunk instead of just
// what's near the player). Reuses the existing 'tall_grass' atlas tile
// (already a good blade silhouette) rather than a new one - this is pure
// decoration, not a real block, so no new content is needed for it. Gives
// grass an up-close "hairy" look instead of a flat painted top face,
// closer to what a real grass field actually looks like, without the cost
// of doing this for the whole loaded world.
const GRASS_OVERLAY_COUNT = 700;
const GRASS_OVERLAY_RADIUS = 14;

export class GrassOverlay {
  constructor(scene, world) {
    this.world = world;
    const uv = getTileUVByName('tall_grass');
    const geo = this._buildCrossGeometry(uv);
    const mat = new THREE.MeshLambertMaterial({
      map: getAtlasTexture(),
      transparent: true,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      depthWrite: true,
    });
    // Same wind-sway trick as the chunk mesh's cutoutMaterial (see World's
    // constructor) - each blade's own instance position feeds a phase
    // offset (via instanceMatrix's translation column) so a whole field of
    // them doesn't sway in perfect unison, and position.y/h scales the sway
    // so each blade bends from its root instead of translating whole.
    this._windUniforms = { uTime: { value: 0 } };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this._windUniforms.uTime;
      shader.vertexShader = `
        uniform float uTime;
        ${shader.vertexShader}
      `;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float heightFrac = clamp(position.y / 0.9, 0.0, 1.0);
        float swayPhase = instanceMatrix[3][0] * 0.7 + instanceMatrix[3][2] * 0.5;
        transformed.x += sin(uTime * 1.8 + swayPhase) * 0.18 * heightFrac;
        transformed.z += cos(uTime * 1.5 + swayPhase * 1.3) * 0.16 * heightFrac;
        `
      );
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, GRASS_OVERLAY_COUNT);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; // instances span a moving radius around the player, not a fixed bounding box
    this.mesh.castShadow = false; // pure decoration - not worth a shadow pass for grass wisps
    scene.add(this.mesh);

    this._dummy = new THREE.Object3D();
    this._rng = createRNG(WORLD_SEED + 4242);
    // Each instance's current world (x,z), or null if it's currently hidden
    // (no valid grass column found for it yet) - lets update() below tell
    // which instances have drifted out of range and need a new spot,
    // without needing to read matrices back out of the InstancedMesh.
    this._slots = new Array(GRASS_OVERLAY_COUNT).fill(null);
    // Hide every instance off-world until the first update() places them -
    // otherwise they'd all render stacked at the origin for one frame.
    for (let i = 0; i < GRASS_OVERLAY_COUNT; i++) {
      this._dummy.position.set(0, -1000, 0);
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  _buildCrossGeometry(uv) {
    const w = 0.7, h = 0.9;
    const u0 = uv ? uv.u0 : 0, v0 = uv ? uv.v0 : 0, u1 = uv ? uv.u1 : 1, v1 = uv ? uv.v1 : 1;
    // Two perpendicular vertical planes sharing a center line - the classic
    // "X" cross-billboard real Minecraft itself uses for grass/flowers, so
    // there's always a visible silhouette from every horizontal angle
    // without needing to bill-board face the camera every frame.
    const positions = [];
    const uvs = [];
    const indices = [];
    const addPlane = (ax, az, bx, bz) => {
      const base = positions.length / 3;
      positions.push(ax * w, 0, az * w,  bx * w, 0, bz * w,  bx * w, h, bz * w,  ax * w, h, az * w);
      uvs.push(u0, v0,  u1, v0,  u1, v1,  u0, v1);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      // Back face too (DoubleSide on the material also covers this, but
      // explicit winding keeps normals sane for the two different sides).
    };
    addPlane(-0.5, 0, 0.5, 0);
    addPlane(0, -0.5, 0, 0.5);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // Re-anchors only instances that have drifted outside the radius (or were
  // never successfully placed) onto a fresh nearby grass column - instances
  // still within range are left completely alone, so blades stay put under
  // the player's feet while walking instead of the whole pool re-randomizing
  // every frame. The per-instance distance check itself is cheap enough
  // (700 instances, a handful of arithmetic ops each) to just run every
  // frame rather than gating it behind a "has the player moved" check.
  update(playerPos, time = 0) {
    this._windUniforms.uTime.value = time;
    const r2 = GRASS_OVERLAY_RADIUS * GRASS_OVERLAY_RADIUS;
    let changed = false;
    // Caps total search work this call - without it, a player standing
    // somewhere with little/no grass nearby (ocean, desert, mountain) would
    // make every one of the 700 instances burn all 6 of its search attempts
    // EVERY frame forever, since none would ever succeed and get skipped.
    // Instances that don't get a turn this call are simply retried next
    // call - self-correcting over a few frames, not a correctness issue.
    let searchBudget = 250;
    for (let i = 0; i < GRASS_OVERLAY_COUNT && searchBudget > 0; i++) {
      const slot = this._slots[i];
      if (slot) {
        const dx = slot.x - playerPos.x;
        const dz = slot.z - playerPos.z;
        if (dx * dx + dz * dz <= r2) continue; // still in range - leave it
      }
      let found = false;
      for (let attempt = 0; attempt < 6 && !found; attempt++) {
        searchBudget--;
        const ang = this._rng() * Math.PI * 2;
        const dist = this._rng() * GRASS_OVERLAY_RADIUS;
        const wx = Math.floor(playerPos.x + Math.cos(ang) * dist);
        const wz = Math.floor(playerPos.z + Math.sin(ang) * dist);
        const h = this.world.getHeightAt(wx, wz);
        if (this.world.getBlockAt(wx, h - 1, wz) !== BLOCK.GRASS.id) continue;
        if (this.world.getBlockAt(wx, h, wz) !== BLOCK.AIR.id) continue;
        const px = wx + 0.2 + this._rng() * 0.6;
        const pz = wz + 0.2 + this._rng() * 0.6;
        this._dummy.position.set(px, h, pz);
        this._dummy.rotation.y = this._rng() * Math.PI * 2;
        const scale = 0.8 + this._rng() * 0.5;
        this._dummy.scale.set(scale, scale, scale);
        this._dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this._dummy.matrix);
        this._slots[i] = { x: px, z: pz };
        found = true;
        changed = true;
      }
      if (!found && slot) {
        // No grass column found nearby this pass (e.g. player standing in
        // desert/ocean/mountain biome) - hide it. Left with a null slot, so
        // it's retried again next call instead of stuck invisible forever.
        this._dummy.position.set(0, -1000, 0);
        this._dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this._dummy.matrix);
        this._slots[i] = null;
        changed = true;
      }
    }
    if (changed) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export { GRAVITY as _GRAVITY, JUMP_VELOCITY as _JUMP };
