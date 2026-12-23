// Which TV blocks make up one screen, and where it hangs. No browser code.
export const TV_WIDTH = 256;
export const TV_HEIGHT = 144;
const MAX_SIDE = 8;

/**
 * The rectangle of TVs around `start` facing (nx, nz): first the whole row
 * through it, then every full row above and below. The clicked TV is first in
 * `cells`.
 */
export function tvScreen(isTv, [x, y, z], [nx, nz]) {
  const ux = Math.abs(nz), uz = Math.abs(nx); // along the screen
  const at = (u, v) => [x + ux * u, y + v, z + uz * u];
  let left = 0, right = 0, down = 0, up = 0;
  while (left > -MAX_SIDE && isTv(...at(left - 1, 0))) left--;
  while (right < MAX_SIDE && isTv(...at(right + 1, 0))) right++;
  const fullRow = (v) => {
    for (let u = left; u <= right; u++) if (!isTv(...at(u, v))) return false;
    return true;
  };
  while (up < MAX_SIDE && fullRow(up + 1)) up++;
  while (down > -MAX_SIDE && fullRow(down - 1)) down--;
  const cells = [[x, y, z]];
  for (let u = left; u <= right; u++) {
    for (let v = down; v <= up; v++) if (u || v) cells.push(at(u, v));
  }
  const width = right - left + 1, height = up - down + 1;
  const mid = (left + right) / 2;
  return {
    cells,
    width,
    height,
    centre: [x + 0.5 + ux * mid + nx * 0.502, y + 0.5 + (down + up) / 2, z + 0.5 + uz * mid + nz * 0.502],
  };
}
