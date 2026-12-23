// Breeding rules shared by solo play (mobs.js) and the game server
// (gameRoom.js). Animals are any objects with { type, x, z } plus the fields
// set here: love (s), cooldown (s), baby, growLeft (s).
import { BLOCK } from './blocks.js';

export const FOOD = {
  PIG: BLOCK.CARROT.id,
  COW: BLOCK.WHEAT.id,
  SHEEP: BLOCK.WHEAT.id,
  CHICKEN: BLOCK.WHEAT_SEEDS.id,
};
export const LOVE_SECONDS = 30;
export const COOLDOWN_SECONDS = 120;
export const GROW_SECONDS = 120;
export const BREED_RADIUS = 8;
export const MAX_KEPT_ANIMALS = 40; // bred or fed animals that never despawn

export function canFeed(animal, itemId) {
  return FOOD[animal.type] === itemId && !animal.baby && !(animal.cooldown > 0) && !(animal.love > 0);
}

export function feed(animal) {
  animal.love = LOVE_SECONDS;
  animal.kept = true;
}

/**
 * Advances love/cooldown/growth timers. Two adults of one kind in love and near
 * each other make a baby: spawnBaby(type, parentA, parentB). grew(animal) fires
 * when a baby becomes an adult.
 */
export function stepBreeding(animals, dt, spawnBaby, grew) {
  const ready = [];
  for (const a of animals) {
    if (a.love > 0) a.love -= dt;
    if (a.cooldown > 0) a.cooldown -= dt;
    if (a.baby) {
      a.growLeft -= dt;
      if (a.growLeft <= 0) { a.baby = false; grew?.(a); }
    }
    if (a.love > 0) ready.push(a);
  }
  for (let i = 0; i < ready.length; i++) {
    const a = ready[i];
    if (!(a.love > 0)) continue;
    const b = ready.slice(i + 1).find((o) => o.love > 0 && o.type === a.type
      && Math.hypot((o.x ?? o.position.x) - (a.x ?? a.position.x), (o.z ?? o.position.z) - (a.z ?? a.position.z)) <= BREED_RADIUS);
    if (!b) continue;
    a.love = 0; b.love = 0;
    a.cooldown = COOLDOWN_SECONDS; b.cooldown = COOLDOWN_SECONDS;
    spawnBaby(a.type, a, b);
  }
}
