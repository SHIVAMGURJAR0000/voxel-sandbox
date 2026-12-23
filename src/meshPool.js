// Pool of mesh workers (see meshWorker.js / mesher.js), with a synchronous
// main-thread fallback if Web Workers aren't available or one crashes.
//
// Usage (World drives this):
//   pool.submit({ chunk, seq, cx, cz, volume, tint })   // when canAccept()
//   pool.takeResults(max) -> [{ chunk, seq, ms, result, submittedAt }]
//
// URL flag `?nomeshworker` forces the synchronous path (handy for A/B
// comparisons with the profiler).
import { Mesher } from './mesher.js';

const FORCE_SYNC = typeof location !== 'undefined' && /[?&]nomeshworker\b/.test(location.search);
// `?watercull` skips the (invisible) faces between adjacent water blocks - see
// the Mesher constructor. Off by default so water looks exactly as before.
const MESH_OPTIONS = { cullWater: typeof location !== 'undefined' && /[?&]watercull\b/.test(location.search) };
const PER_WORKER_IN_FLIGHT = 2; // keep each worker busy while its result travels back

export class MeshPool {
  constructor(uvTable) {
    this.uvTable = uvTable;
    this.workers = [];      // { worker, pending: number }
    this.jobs = new Map();  // id -> { chunk, seq, cx, cz, volume, tint, submittedAt, worker }
    this.results = [];
    this.nextId = 1;
    this.inFlight = 0;
    this.syncMesher = null;
    this.sync = true;

    if (!FORCE_SYNC && typeof Worker !== 'undefined') {
      try {
        const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
        const n = Math.max(1, Math.min(3, hc - 1));
        for (let i = 0; i < n; i++) this._spawnWorker();
        this.sync = false;
      } catch (e) {
        console.warn('[meshPool] workers unavailable, meshing on the main thread:', e);
        this._terminateAll();
        this.sync = true;
      }
    }
    if (this.sync) this.syncMesher = new Mesher(uvTable, MESH_OPTIONS);
  }

  _spawnWorker() {
    const worker = new Worker(new URL('./meshWorker.js', import.meta.url), { type: 'module' });
    const entry = { worker, pending: 0 };
    worker.postMessage({ type: 'init', uvTable: this.uvTable, options: MESH_OPTIONS });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type !== 'mesh') return;
      const job = this.jobs.get(m.id);
      if (!job) return;
      this.jobs.delete(m.id);
      entry.pending--;
      this.inFlight--;
      this.results.push({ chunk: job.chunk, seq: job.seq, ms: m.ms, result: m.result, submittedAt: job.submittedAt });
    };
    worker.onerror = (err) => {
      console.error('[meshPool] worker crashed, falling back to main-thread meshing:', err.message || err);
      this._failOver();
    };
    this.workers.push(entry);
  }

  _terminateAll() {
    for (const w of this.workers) { try { w.worker.terminate(); } catch { /* ignore */ } }
    this.workers = [];
  }

  // A worker died: stay in sync mode from now on. Jobs still waiting on the
  // dead worker had their volume buffer transferred (detached), so they can't
  // be re-meshed from here - report them as failed and let the World re-queue
  // those chunks, which then mesh via the synchronous path.
  _failOver() {
    const pendingJobs = [...this.jobs.values()];
    this.jobs.clear();
    this._terminateAll();
    this.inFlight = 0;
    this.sync = true;
    if (!this.syncMesher) this.syncMesher = new Mesher(this.uvTable, MESH_OPTIONS);
    for (const job of pendingJobs) {
      this.results.push({ chunk: job.chunk, seq: job.seq, failed: true, ms: 0, result: null, submittedAt: job.submittedAt });
    }
  }

  canAccept() {
    return this.sync ? true : this.inFlight < this.workers.length * PER_WORKER_IN_FLIGHT;
  }

  submit({ chunk, seq, cx, cz, volume, tint, neighbours = null }) {
    const job = { chunk, seq, cx, cz, volume, tint, neighbours, submittedAt: performance.now() };
    if (this.sync) {
      this._runSync(job);
      return;
    }
    const id = this.nextId++;
    // least-loaded worker
    let best = this.workers[0];
    for (const w of this.workers) if (w.pending < best.pending) best = w;
    best.pending++;
    this.inFlight++;
    this.jobs.set(id, job);
    // volume is transferred (we never touch it again); tint is a small copy.
    const transfer = [volume.buffer];
    for (const n of neighbours || []) if (n) transfer.push(n.buffer);
    best.worker.postMessage({ type: 'mesh', id, cx, cz, volume, tint, neighbours }, transfer);
  }

  _runSync(job) {
    const t0 = performance.now();
    const result = this.syncMesher.mesh(job.volume, job.tint, job.cx, job.cz, job.neighbours);
    this.results.push({ chunk: job.chunk, seq: job.seq, ms: performance.now() - t0, result, submittedAt: job.submittedAt });
  }

  hasPending() {
    return this.inFlight > 0 || this.results.length > 0;
  }

  takeResults(max) {
    if (this.results.length === 0) return this.results;
    return this.results.splice(0, max);
  }
}
