// What a tamed dog does: comes along, sits when told, and goes for monsters that
// get near its owner. Shared by solo play (mobs.js) and the server (gameRoom.js).
import { BLOCK } from './blocks.js';

export const PET_FOOD = [BLOCK.RAW_MEAT.id, BLOCK.COOKED_MEAT.id];
export const MAX_PETS = 3;          // per player
export const PET_DAMAGE = 5;
export const PET_BITE_SECONDS = 0.8;
export const PET_REACH = 1.5;
const GUARD = 11;       // monsters this near the owner get chased
const CLOSE = 2.6;      // near enough to stand still
const LOST = 18;        // farther than this it catches up in one go
const RUN = 6.5;
const CHASE = 4.5;

/**
 * pet, owner and foes are { x, y, z }. Returns how to move:
 * { vx, vz, foe (in biting reach, or null), jumpTo (a spot beside the owner, or null) }.
 */
export function petStep(pet, owner, foes, sitting) {
  const still = { vx: 0, vz: 0, foe: null, jumpTo: null };
  if (sitting || !owner) return still;
  const far = Math.hypot(owner.x - pet.x, owner.z - pet.z);
  if (far > LOST || Math.abs(owner.y - pet.y) > 9) return { ...still, jumpTo: { x: owner.x + 1.2, y: owner.y, z: owner.z + 1.2 } };

  let foe = null, nearest = Infinity;
  for (const f of foes) {
    if (Math.hypot(f.x - owner.x, f.z - owner.z) > GUARD) continue;
    const d = Math.hypot(f.x - pet.x, f.z - pet.z);
    if (d < nearest) { foe = f; nearest = d; }
  }
  const to = foe || owner;
  const dx = to.x - pet.x, dz = to.z - pet.z;
  const d = Math.hypot(dx, dz) || 1;
  if (foe && d <= PET_REACH) return { ...still, foe: Math.abs(foe.y - pet.y) < 2 ? foe : null };
  if (!foe && d <= CLOSE) return still;
  const speed = foe ? CHASE : Math.min(RUN, 1.5 + d);
  return { ...still, vx: (dx / d) * speed, vz: (dz / d) * speed };
}
