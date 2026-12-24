// What right-clicking with an item does to the world: which cell gets which
// block, including facing for stairs, doors and torches. Pure logic.
import { BLOCK, BED_BASE, getBlock, isSturdy, doorId, DIRS, CROP_BASE, collisionBoxes, repeaterId, pistonId, SIGNAL_WALL_BASE, PARKED_BASE, isWater, cartId } from './blocks.js';

/** 0 north, 1 east, 2 south, 3 west: the way a player with this yaw looks. */
export function facingFromYaw(yaw) {
  const x = -Math.sin(yaw), z = -Math.cos(yaw);
  if (Math.abs(x) > Math.abs(z)) return x > 0 ? 1 : 3;
  return z > 0 ? 2 : 0;
}

const replaceable = (id) => getBlock(id)?.replaceable === true;

// Would these boxes overlap the player standing at `p`?
function hitsBody(x, y, z, id, p) {
  const boxes = collisionBoxes(id);
  if (!boxes || !p) return false;
  return boxes.some(([x0, y0, z0, x1, y1, z1]) =>
    p.x - 0.3 < x + x1 && p.x + 0.3 > x + x0 && p.y < y + y1 && p.y + 1.8 > y + y0
    && p.z - 0.3 < z + z1 && p.z + 0.3 > z + z0);
}

/**
 * The edits that using `itemId` on `target` (a raycast hit) makes:
 * { edits: [[x, y, z, id]], consume } or null when nothing can happen.
 * `player` is the player's feet position.
 */
export function planUse(world, target, itemId, yaw, player, mobs = [], pitch = 0) {
  // A solid block cannot be put where someone is standing.
  const hitsPlayer = (bx, by, bz, id) => [player, ...mobs].some((p) => hitsBody(bx, by, bz, id, p));
  const item = getBlock(itemId);
  if (!item) return null;
  const { x, y, z, prevX, prevY, prevZ, blockId, normal } = target;
  const clicked = getBlock(blockId);
  const get = (a, b, c) => world.getBlockAt(a, b, c);
  const onTop = normal[1] === 1;

  if (item.isHoe) {
    if ((blockId !== BLOCK.GRASS.id && blockId !== BLOCK.DIRT.id) || !replaceable(get(x, y + 1, z))) return null;
    return { edits: [[x, y, z, BLOCK.FARMLAND.id]], consume: false };
  }
  if (item.isBoneMeal) {
    const crop = clicked?.crop;
    if (!crop || crop.stage >= 3) return null;
    const stage = Math.min(3, crop.stage + 1 + Math.floor(Math.random() * 2));
    return { edits: [[x, y, z, CROP_BASE[crop.kind] + stage]], consume: true };
  }
  if (item.plants) {
    if (blockId !== BLOCK.FARMLAND.id || !onTop || !replaceable(get(x, y + 1, z))) return null;
    return { edits: [[x, y + 1, z, CROP_BASE[item.plants]]], consume: true };
  }
  // Trains and wagons go only on a rail, and take its place.
  if (item.cart || item.vehicle === 'train') {
    if (!clicked?.rail) return null;
    // Turned along the line: the way you look if rail runs there, else the next best.
    const look = facingFromYaw(yaw);
    const along = [0, 2, 1, 3].map((t) => (look + t) % 4)
      .find((f) => [0, 1, -1].some((dy) => getBlock(get(x + DIRS[f][0], y + dy, z + DIRS[f][2]))?.rail)) ?? look;
    const id = item.cart ? cartId(along, false) : PARKED_BASE.train + along;
    if (hitsPlayer(x, y, z, id)) return null;
    return { edits: [[x, y, z, id]], consume: true };
  }
  // A vehicle is set down facing the way you look; a boat goes on top of water.
  if (item.vehicle) {
    let wy = prevY;
    while (isWater(get(prevX, wy, prevZ))) wy++;
    if (!replaceable(get(prevX, wy, prevZ))) return null;
    if (item.vehicle !== 'boat' && !isSturdy(get(prevX, wy - 1, prevZ))) return null;
    const id = PARKED_BASE[item.vehicle] + facingFromYaw(yaw);
    if (hitsPlayer(prevX, wy, prevZ, id)) return null;
    return { edits: [[prevX, wy, prevZ, id]], consume: true };
  }
  if (item.item) return null;

  // A slab dropped on top of the same slab makes the full block.
  if (item.slabOf && blockId === itemId && onTop) {
    if (hitsPlayer(x, y, z, item.slabOf)) return null;
    return { edits: [[x, y, z, item.slabOf]], consume: true };
  }

  // Tall grass is replaced where it stands.
  let px = prevX, py = prevY, pz = prevZ;
  if (blockId === BLOCK.TALL_GRASS.id) { px = x; py = y; pz = z; }
  if (!replaceable(get(px, py, pz))) return null;
  const below = get(px, py - 1, pz);
  const facing = facingFromYaw(yaw);
  let id = itemId;

  // The wall the clicked side face belongs to, or -1 for a top or bottom face.
  const wallAt = normal[1] === 0 ? DIRS.findIndex(([dx, , dz]) => dx === -normal[0] && dz === -normal[2]) : -1;

  if (itemId === BLOCK.LEAVES.id) id = BLOCK.PLACED_LEAVES.id; // these stay without a trunk
  if (item.sapling && !(onTop && (below === BLOCK.GRASS.id || below === BLOCK.DIRT.id || below === BLOCK.FARMLAND.id))) return null;

  if (item.ladder) {
    if (wallAt < 0 || !isSturdy(blockId)) return null;
    id = BLOCK.LADDER.id + wallAt;
  } else if (item.sign) {
    if (wallAt >= 0 && isSturdy(blockId)) id = BLOCK.WALL_SIGN_N.id + wallAt;
    else if (isSturdy(below)) id = BLOCK.SIGN.id + ((facing + 2) % 4); // front faces the writer
    else return null;
  } else if (item.bed) {
    const [dx, , dz] = DIRS[facing];
    const hx = px + dx, hz = pz + dz;
    if (!isSturdy(below) || !isSturdy(get(hx, py - 1, hz)) || !replaceable(get(hx, py, hz))) return null;
    const foot = BED_BASE + facing * 2;
    if (hitsPlayer(px, py, pz, foot) || hitsPlayer(hx, py, hz, foot + 1)) return null;
    return { edits: [[px, py, pz, foot], [hx, py, hz, foot + 1]], consume: true };
  } else if (item.rail) {
    if (!isSturdy(below)) return null;
  } else if (item.repeater) {
    if (!isSturdy(below)) return null;
    id = repeaterId(facing, 1, false); // points the way the player is looking
  } else if (item.piston) {
    // Faces the player; looking steeply down makes it point up.
    id = pistonId(pitch < -0.9 ? 4 : (facing + 2) % 4, item.piston.sticky, false);
  } else if (itemId === BLOCK.SIGNAL_TORCH.id && wallAt >= 0 && isSturdy(blockId)) {
    id = SIGNAL_WALL_BASE + wallAt * 2;
  } else if (item.torch) {
    // Clicking a wall's side hangs the torch on it; otherwise it stands.
    if (wallAt >= 0 && isSturdy(blockId)) id = BLOCK.WALL_TORCH_N.id + wallAt;
    else if (isSturdy(below)) id = BLOCK.TORCH.id;
    else return null;
  } else if (item.door) {
    if (!isSturdy(below) || !replaceable(get(px, py + 1, pz))) return null;
    const bottom = doorId(facing, false, false);
    const top = doorId(facing, true, false);
    if (hitsPlayer(px, py, pz, bottom) || hitsPlayer(px, py + 1, pz, top)) return null;
    return { edits: [[px, py, pz, bottom], [px, py + 1, pz, top]], consume: true };
  } else {
    if (item.stairs !== undefined) id = item.stairs + facing;
    else if (item.gate) id = BLOCK.FENCE_GATE.id + (facing % 2) * 2;
    else if (item.openable) id = BLOCK.TRAPDOOR.id + facing * 2;
    if (item.needsFloor && !isSturdy(below)) return null;
    if (hitsPlayer(px, py, pz, id)) return null;
  }
  return { edits: [[px, py, pz, id]], consume: true };
}
