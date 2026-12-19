// Seeded pseudo-random number generator (Mulberry32) for deterministic terrain.
export function createRNG(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 2D value noise with smooth interpolation.
export function createNoise2D(seed) {
  const rng = createRNG(seed);
  const grid = new Map();
  const size = 256;
  for (let i = 0; i < size; i++) grid.set(i, rng());

  const smooth = (t) => t * t * (3 - 2 * t);

  function gridValue(ix, iy) {
    const h = ((ix * 73856093) ^ (iy * 19349663)) >>> 0;
    return grid.get(h % size) || 0;
  }

  return function (x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const a = gridValue(ix, iy);
    const b = gridValue(ix + 1, iy);
    const c = gridValue(ix, iy + 1);
    const d = gridValue(ix + 1, iy + 1);
    const ux = smooth(fx), uy = smooth(fy);
    return a * (1 - ux) * (1 - uy) + b * ux * (1 - uy) + c * (1 - ux) * uy + d * ux * uy;
  };
}

// 3D value noise with smooth interpolation (used for caves/overhangs).
export function createNoise3D(seed) {
  const rng = createRNG(seed);
  const grid = new Map();
  const size = 4096;
  for (let i = 0; i < size; i++) grid.set(i, rng());

  const smooth = (t) => t * t * (3 - 2 * t);

  function gridValue(ix, iy, iz) {
    const h = ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0;
    return grid.get(h % size) || 0;
  }

  return function (x, y, z) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const c000 = gridValue(ix, iy, iz),         c100 = gridValue(ix + 1, iy, iz);
    const c010 = gridValue(ix, iy + 1, iz),     c110 = gridValue(ix + 1, iy + 1, iz);
    const c001 = gridValue(ix, iy, iz + 1),     c101 = gridValue(ix + 1, iy, iz + 1);
    const c011 = gridValue(ix, iy + 1, iz + 1), c111 = gridValue(ix + 1, iy + 1, iz + 1);
    const ux = smooth(fx), uy = smooth(fy), uz = smooth(fz);
    const x00 = c000 * (1 - ux) + c100 * ux;
    const x10 = c010 * (1 - ux) + c110 * ux;
    const x01 = c001 * (1 - ux) + c101 * ux;
    const x11 = c011 * (1 - ux) + c111 * ux;
    const y0 = x00 * (1 - uy) + x10 * uy;
    const y1 = x01 * (1 - uy) + x11 * uy;
    return y0 * (1 - uz) + y1 * uz;
  };
}

// Fractal Brownian motion - stack multiple octaves of noise.
export function fbm(noise2D, x, y, octaves = 4, lacunarity = 2.0, gain = 0.5) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2D(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// 3D fractal Brownian motion, same idea as fbm() but for createNoise3D fields.
export function fbm3(noise3D, x, y, z, octaves = 3, lacunarity = 2.0, gain = 0.5) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise3D(x * freq, y * freq, z * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// Ridged noise - sharp mountain ridges.
export function ridged(noise2D, x, y, octaves = 4, lacunarity = 2.0, gain = 0.5) {
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2D(x * freq, y * freq) * 2 - 1);
    sum += amp * n * n;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}
