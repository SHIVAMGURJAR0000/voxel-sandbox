// Chunk dimensions, shared by world.js (terrain + main-thread glue) and
// mesher.js (pure mesh builder that also runs inside a Web Worker). Kept in
// their own tiny module so the worker never has to import world.js, which
// pulls in THREE and canvas/atlas code.
export const CHUNK_SIZE = 16;
// Raised from 48 -> 72. The old ceiling was too low for the Taj Mahal build:
// its onion dome + finial reached baseY+36, and at this site baseY=16 that's
// world-y 52 - already past the old y<48 limit, so setBlockAt() was silently
// dropping the top of the dome and its finial every time. 72 gives enough
// headroom for a taller/bigger dome plus margin for tall mountains.
export const CHUNK_HEIGHT = 72;
// How many chunks are drawn in each direction around the player.
export const VIEW_DISTANCE = 8;
// Block and item ids are below this. Chunks hold 16-bit ids.
export const BLOCK_ID_LIMIT = 1024;
