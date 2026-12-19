// Dev-only profiler. Does nothing unless the page URL contains `?perf`
// (e.g. http://127.0.0.1:3000/?perf), so normal play pays only one boolean
// check per call. Also safe to import from the Node game server (no
// `location` there, so it is simply disabled).
//
// Usage from the browser console while playing:
//   __perf.report()   -> per-metric stats (count, avg, p50, p95, p99, max, total ms)
//   __perf.reset()    -> clear samples (do this right before the run you want to measure)
//
// Metrics recorded by the game:
//   chunkGen      generateChunkData() per chunk (terrain/caves/trees/structures)
//   chunkMesh     buildChunkMesh() per chunk (face culling + AO + buffers)
//   buildQueue    total processBuildQueue() time per frame
//   frame         requestAnimationFrame interval (ms between frames)
const enabled = typeof location !== 'undefined' && /[?&]perf(=|&|$)/.test(location.search);

const MAX_SAMPLES = 20000; // per metric, ring-trimmed so a long session can't grow without bound
const samples = Object.create(null); // name -> number[]
const totals = Object.create(null); // name -> { count, total, max } (exact, even after trimming)

export const PERF_ENABLED = enabled;

export function perfNow() {
  return enabled ? performance.now() : 0;
}

export function perfRecord(name, ms) {
  if (!enabled) return;
  let arr = samples[name];
  if (!arr) { arr = samples[name] = []; totals[name] = { count: 0, total: 0, max: 0 }; }
  arr.push(ms);
  if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES);
  const t = totals[name];
  t.count++;
  t.total += ms;
  if (ms > t.max) t.max = ms;
}

// Convenience: perfEnd('chunkMesh', t0) where t0 came from perfNow().
export function perfEnd(name, t0) {
  if (!enabled) return;
  perfRecord(name, performance.now() - t0);
}

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function report() {
  const out = {};
  for (const name of Object.keys(samples)) {
    const sorted = [...samples[name]].sort((a, b) => a - b);
    const t = totals[name];
    const r = (n) => Math.round(n * 100) / 100;
    out[name] = {
      count: t.count,
      avgMs: r(t.total / t.count),
      p50Ms: r(pct(sorted, 0.5)),
      p95Ms: r(pct(sorted, 0.95)),
      p99Ms: r(pct(sorted, 0.99)),
      maxMs: r(t.max),
      totalMs: Math.round(t.total),
    };
  }
  return out;
}

function reset() {
  for (const k of Object.keys(samples)) delete samples[k];
  for (const k of Object.keys(totals)) delete totals[k];
}

if (enabled && typeof window !== 'undefined') {
  window.__perf = { report, reset, samples };
  console.info('[perf] profiler enabled - use __perf.report() / __perf.reset()');
}
