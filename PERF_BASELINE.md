# Performance baseline (2026-11-27)

Taken before the planned performance work (meshing worker, greedy meshing)
and before any Go backend work. Re-run the same steps after each change and
compare.

## How to reproduce

1. `npm start`, open `http://127.0.0.1:3000/?perf` (the `?perf` flag turns on
   `src/perf.js`; without it the profiler does nothing).
2. Click **Play Solo - No Account**, then **Start Game**. If the game restores
   a saved session, check you are on the ground and alive first.
3. Console: press `R` once (fly on), hold `Space` ~2.5 s, run `__perf.reset()`,
   then hold `W` + `Shift` for 30 s in a straight line (about 280 blocks, so
   new chunks stream in continuously). Run `__perf.report()`.

Do not toggle `R` while flying high: turning fly off from y=50 is fatal fall
damage and the death screen freezes input.

Environment: built-in browser pane, 1024x768 viewport, devicePixelRatio 1.25
(game caps it at 1.5), Windows 11, solo mode, `VIEW_DISTANCE = 6`
(about 257 chunks loaded).

## A. Initial load (first ~8 s after Start Game)

| Metric | Count | Avg | p95 | Max |
|---|---|---|---|---|
| chunkGen (terrain generation) | 282 | 1.8 ms | 2.8 ms | 7.1 ms |
| chunkMesh (mesh build) | 451 | 15.5 ms | 26 ms | 68.8 ms |
| buildQueue (per frame) | 84 | 83 ms | 214 ms | 334.7 ms |
| frame interval | 571 | 18.6 ms | 25.3 ms | 470 ms |

## B. Flying through new terrain (30 s, ~280 blocks)

| Metric | Count | Avg | p50 | p95 | p99 | Max | Total |
|---|---|---|---|---|---|---|---|
| chunkGen | 299 | 2.0 ms | 1.7 | 4.4 | 7.4 | 10.3 | 600 ms (2% of run) |
| chunkMesh | 290 | 19.3 ms | 18.6 | 32.1 | 38.9 | 42.2 | 5,589 ms (18.6% of run) |
| buildQueue (per frame) | 290 | 19.3 ms | 18.6 | 32.2 | 38.9 | 42.2 | 5,591 ms |
| frame interval | 1208 | 24.9 ms | 18.4 | 44.8 | 63.4 | 89.8 | 30,109 ms |

Average about 40 FPS while moving, against 60 FPS standing still.

## After: meshing in a worker pool (2026-11-27)

Same flight (30 s, about 280 blocks, 1024x768). Single runs on different
routes, so chunk counts differ slightly; treat as indicative, not exact.
`?nomeshworker` forces the main-thread path (same new mesher, no worker).

| | Original (B above) | New mesher, main thread | New mesher + 3 workers |
|---|---|---|---|
| Mesh build per chunk (avg / p95 / max) | 19.3 / 32.1 / 42.2 ms | 2.0 / 4.5 / 7.4 ms | 2.0 / 5.5 / 16.4 ms (in a worker) |
| Main-thread build cost per frame (avg / max) | 19.3 / 42.2 ms | 2.3 / 8.2 ms | 0.45 / 6.6 ms |
| Frame interval avg | 24.9 ms (~40 FPS) | 18.9 ms | 16.8 ms (~60 FPS) |
| Frame interval p95 | 44.8 ms | 26.6 ms | 18.8 ms |
| Frame interval p99 | 63.4 ms | 63.9 ms | 28.2 ms |
| Frame interval max | 89.8 ms | 466 ms (one outlier) | 51.6 ms |

Initial load (A above): main-thread build cost per frame max 335 ms -> 3.5 ms
(first worker run), mesh time avg 15.5 -> 1.7 ms.

Where the gain comes from:
- About 10x per-chunk speed-up is the mesher itself: the old code called
  `isSolid()`/`isTransparent()`/`getTileUV()` (each loops over every block
  definition) thousands of times per chunk and allocated about 59 MB of
  scratch buffers on every build. `mesher.js` uses lookup tables and reused
  buffers. Output is identical (verified below).
- The worker removes the remaining mesh time from the main thread; what is
  left there is a 0.1 ms block snapshot and a 0.05 ms mesh apply per chunk.

Target check: frame p95 < 20 ms met (18.8). Frame p99 < 25 ms not met (28.2);
likely GPU upload and shadow passes, not meshing.

Verification done:
- Old and new mesher compared on all 256 loaded chunks: 467 meshes,
  4,086,092 vertices, zero differences in position, uv, color, normal, index
  values, index type, or bounding sphere.
- All loaded chunks have meshes, no orphan meshes in the scene, queue empty.
- Block edit while a build is in flight: vertex counts exact (+24 for one
  cube, +48 for two, back to base after removal).
- `?nomeshworker` fallback works; `vite build` emits `meshWorker-*.js`;
  the Node game server still imports `world.js`.
- Not re-timed after removing the temporary comparison code (the browser pane
  was hidden and throttled); that change only deleted dead code.

## Hidden water faces (`?watercull`, off by default)

Measured on 845 real chunks across 5 regions (spawn, east, west, north, far):
water was 74.4% of all faces, and 95.7% of drawn water faces face another
water block (invisible, but drawn because water counts as "transparent").
Because water is semi-transparent (opacity 0.78, no depth write) those
hidden faces also stack up and make deep water look darker.

`?watercull` skips faces between two water blocks. Default is unchanged.

| Check | Result |
|---|---|
| Flag off vs previous mesher (245 chunks) | identical output, 245/245 |
| Flag on: solid and cutout meshes (245 chunks) | unchanged, 245/245 |
| Flag on: water faces (245 chunks, 5 regions) | 1,087,463 -> 52,861 (-95.1%) |
| Flag on: all vertices (245 chunks, 5 regions) | 5.69M -> 1.56M (-72.7%) |
| Browser, spawn area (256 chunks) | water 1.61M -> 98k vertices; total 4.10M -> 2.58M (-37%); non-water vertices identical (2,486,680) |

To compare the look yourself: open `/?perf` and `/?perf&watercull` and look at
deep water from above, from underwater, and at the shoreline. Expected
difference: deep water looks lighter/less opaque with the flag on. Not yet
judged visually (the embedded browser pane was too small/hidden).

Greedy meshing (measured, not built): solid faces -63% with no visual change,
leaves/grass/flowers about 0%; needs shader tiling for the texture atlas.
Deferred until after the water change and a compact vertex format.

## What it shows (original baseline)

- Terrain generation is cheap (about 2 ms per chunk, 2% of the run).
- Chunk meshing is the main-thread cost: about 19 ms per chunk, run at one
  chunk per frame, which alone is more than a 16.7 ms frame at 60 FPS.
- Targets for the meshing worker: frame p95 under 20 ms and p99 under 25 ms
  while flying, with main-thread chunkMesh time near zero.
