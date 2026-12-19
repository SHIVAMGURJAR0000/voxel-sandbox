// Web Worker entry: builds chunk meshes off the main thread (see mesher.js).
// Messages in:
//   { type: 'init', uvTable, options: { cullWater } }
//   { type: 'mesh', id, cx, cz, volume, tint }
// Messages out:
//   { type: 'mesh', id, ms, result }   (result buffers are transferred, not copied)
import { Mesher, collectTransferables } from './mesher.js';

let mesher = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    mesher = new Mesher(m.uvTable, m.options);
    return;
  }
  if (m.type === 'mesh') {
    const t0 = performance.now();
    const result = mesher.mesh(m.volume, m.tint, m.cx, m.cz);
    const ms = performance.now() - t0;
    self.postMessage({ type: 'mesh', id: m.id, ms, result }, collectTransferables(result));
  }
};
