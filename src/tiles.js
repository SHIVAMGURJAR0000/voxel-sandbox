// Procedural art for the building, farming and circuit blocks and for the item
// icons. Browser only (draws on canvases); world.js adds these to the atlas.
// Drawing is on a 16x16 grid whatever the tile size is.
import { BLOCK } from './blocks.js';

export function* extraTiles(TILE, rng, getImage) {
  const s = TILE / 16;

  function tile(draw) {
    const canvas = document.createElement('canvas');
    canvas.width = TILE; canvas.height = TILE;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    const r = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(x * s, y * s, w * s, h * s); };
    draw(r, g);
    return canvas;
  }

  // Flat colour with per-pixel grain.
  function grain(r, base, range) {
    const [br, bg, bb] = [(base >> 16) & 255, (base >> 8) & 255, base & 255];
    for (let y = 0; y < 16; y += 1 / s) {
      for (let x = 0; x < 16; x += 1 / s) {
        const n = (rng() - 0.5) * range;
        r(x, y, 1 / s, 1 / s, `rgb(${br + n},${bg + n},${bb + n})`);
      }
    }
  }
  const frame = (r, color) => { r(0, 0, 16, 1, color); r(0, 15, 16, 1, color); r(0, 0, 1, 16, color); r(15, 0, 1, 16, color); };

  // ---- materials, parts and machines: drawn from each one's `look` ----
  const hex = (c) => `#${c.toString(16).padStart(6, '0')}`;
  const dark = 'rgba(0,0,0,0.4)', light = 'rgba(255,255,255,0.35)', metal = '#c9d2da';
  const icons = {
    powder: (r, c) => { r(5, 7, 6, 2, c); r(3, 9, 10, 2, c); r(2, 11, 12, 3, c); r(6, 8, 2, 1, light); r(2, 13, 12, 1, dark); },
    ball: (r, c) => { r(5, 3, 6, 10, c); r(3, 5, 10, 6, c); r(5, 5, 3, 2, light); r(5, 12, 6, 1, dark); },
    ingot: (r, c) => { r(2, 7, 12, 5, c); r(4, 5, 10, 2, c); r(2, 11, 12, 1, dark); r(5, 6, 5, 1, light); },
    sheet: (r, c) => { r(2, 4, 12, 9, c); r(2, 4, 12, 1, light); r(2, 12, 12, 1, dark); },
    coil: (r, c) => { for (let i = 0; i < 4; i++) { r(3, 3 + i * 3, 10, 2, c); r(3, 4 + i * 3, 10, 1, dark); } r(12, 3, 2, 11, c); },
    rod: (r, c) => { for (let i = 0; i < 11; i++) r(2 + i, 12 - i, 3, 2, c); r(4, 10, 1, 1, light); },
    gear: (r, c) => { r(4, 4, 8, 8, c); for (const [x, y] of [[7, 1], [7, 13], [1, 7], [13, 7]]) r(x, y, 2, 2, c); r(6, 6, 4, 4, dark); },
    disc: (r, c) => { r(4, 2, 8, 12, c); r(2, 4, 12, 8, c); r(5, 4, 4, 2, light); },
    magnet: (r, c) => { r(3, 3, 3, 9, c); r(10, 3, 3, 9, c); r(3, 10, 10, 3, c); r(3, 3, 3, 3, metal); r(10, 3, 3, 3, metal); },
    motor: (r, c) => { r(3, 4, 9, 9, c); r(12, 7, 3, 3, metal); for (const y of [5, 8, 11]) r(4, y, 7, 1, light); r(4, 13, 2, 2, dark); r(9, 13, 2, 2, dark); },
    chip: (r, c) => { r(4, 4, 8, 8, c); for (const i of [5, 8, 11]) { r(i - 1, 1, 1, 3, metal); r(i - 1, 12, 1, 3, metal); r(1, i - 1, 3, 1, metal); r(12, i - 1, 3, 1, metal); } r(6, 6, 4, 4, dark); },
    battery: (r, c) => { r(5, 3, 6, 12, c); r(7, 1, 2, 2, metal); r(5, 3, 6, 3, '#d8a030'); r(7, 9, 2, 1, '#fff'); },
    bicycle: (r, c) => { for (const x of [1, 10]) { r(x, 9, 5, 5, '#222'); r(x + 1, 10, 3, 3, metal); } r(4, 7, 8, 1, c); r(3, 7, 1, 5, c); r(11, 5, 1, 7, c); r(10, 4, 3, 1, c); r(5, 5, 3, 1, '#222'); },
    scooter: (r, c) => { for (const x of [2, 11]) r(x, 11, 3, 3, '#222'); r(3, 10, 10, 2, c); r(11, 3, 2, 8, c); r(9, 2, 5, 2, '#222'); },
    boat: (r, c) => { r(1, 8, 14, 3, c); r(3, 11, 10, 2, c); r(7, 2, 1, 6, '#5a3f1c'); r(8, 2, 5, 4, '#eee'); r(0, 13, 16, 2, '#3a7bd5'); },
    bandage: (r, c) => { r(2, 6, 12, 5, c); r(6, 6, 4, 5, '#d9c9a8'); r(7, 7, 2, 3, '#d63031'); r(6, 8, 4, 1, '#d63031'); },
    bottle: (r, c) => { r(6, 1, 4, 3, '#8a5a3a'); r(4, 4, 8, 11, '#dff'); r(5, 8, 6, 6, c); r(5, 5, 2, 3, '#fff'); },
    camera: (r, c) => { r(1, 5, 14, 9, c); r(3, 3, 5, 2, c); r(6, 6, 7, 7, '#111'); r(8, 8, 3, 3, '#6fb4ff'); r(2, 6, 2, 2, '#d63031'); },
    phone: (r, c) => { r(4, 1, 8, 14, c); r(5, 3, 6, 9, '#6fb4ff'); r(7, 13, 2, 1, metal); },
    book: (r, c) => { r(3, 2, 10, 12, c); r(11, 3, 2, 10, '#f5f2e6'); r(5, 4, 5, 2, '#d8b060'); },
    ore: (r, c) => { grain(r, 0x808080, 20); for (const [x, y] of [[2, 3], [9, 2], [6, 7], [11, 10], [3, 11]]) { r(x, y, 3, 2, c); r(x + 1, y + 2, 2, 1, c); } },
    rock: (r, c, rgb) => { grain(r, rgb, 18); r(3, 4, 4, 1, dark); r(8, 10, 5, 1, dark); },
    road: (r, c, rgb) => { grain(r, rgb, 16); r(7, 1, 2, 5, '#e8c440'); r(7, 10, 2, 5, '#e8c440'); },
    cable: (r, c) => { r(0, 0, 16, 16, '#2b2b2b'); r(2, 2, 12, 12, c); r(6, 6, 4, 4, '#2b2b2b'); },
    tv: (r, c) => { r(0, 0, 16, 16, '#3a3a3a'); r(1, 1, 14, 12, c); r(2, 2, 4, 2, '#333c55'); r(6, 14, 4, 2, '#222'); },
  };
  icons.train = (r, c) => {
    r(2, 4, 8, 6, c); r(10, 2, 5, 8, c); r(11, 3, 3, 3, '#8fd3ff'); r(3, 1, 2, 3, '#333'); r(1, 10, 14, 2, '#333');
    for (const x of [2, 6, 11]) r(x, 12, 3, 3, '#222');
  };
  icons.helicopter = (r) => {
    r(1, 2, 14, 1, '#9fb4c4'); r(8, 3, 1, 3, '#333'); r(5, 6, 7, 5, '#c0392b'); r(9, 7, 3, 3, '#8fd3ff');
    r(1, 7, 4, 2, '#c0392b'); r(1, 5, 1, 4, '#c0392b'); r(6, 11, 1, 2, '#222'); r(10, 11, 1, 2, '#222'); r(4, 13, 10, 1, '#222');
  };
  icons.car = (r) => {
    r(4, 4, 8, 4, '#dcb42c'); r(5, 5, 6, 2, '#8fd3ff'); r(1, 8, 14, 3, '#dcb42c'); r(3, 11, 3, 3, '#222'); r(10, 11, 3, 3, '#222');
  };
  icons.plane = (r) => {
    r(7, 1, 2, 14, '#e8e8e8'); r(1, 6, 14, 3, '#c0392b'); r(5, 12, 6, 2, '#c0392b'); r(5, 1, 6, 1, '#333');
  };
  // Machine, generator and device faces: a metal casing with a symbol.
  const faces = {
    m_crush: (r) => { for (let i = 0; i < 4; i++) { r(4 + i * 2, 4 + i, 2, 3, '#222'); r(10 - i * 2, 8 + i, 2, 2, '#222'); } },
    m_fire: (r) => { r(4, 7, 8, 6, '#222'); r(5, 9, 6, 4, '#ff7a20'); r(7, 7, 2, 3, '#ffd040'); },
    m_press: (r) => { r(6, 2, 4, 5, '#222'); r(3, 7, 10, 2, '#222'); r(3, 12, 10, 2, '#222'); },
    m_wire: (r) => { r(3, 5, 5, 6, '#222'); r(8, 7, 7, 2, '#d9833f'); },
    m_cut: (r) => { r(4, 4, 8, 8, metal); r(6, 6, 4, 4, '#555'); for (const [x, y] of [[7, 2], [7, 12], [2, 7], [12, 7]]) r(x, y, 2, 2, metal); },
    m_mix: (r) => { r(3, 6, 10, 7, '#222'); r(7, 2, 2, 9, metal); r(5, 10, 6, 1, metal); },
    m_loom: (r) => { for (const i of [4, 7, 10]) { r(i, 3, 1, 10, '#fff'); r(3, i, 10, 1, '#222'); } },
    m_asm: (r) => { r(3, 3, 3, 3, '#222'); r(10, 3, 3, 3, '#222'); r(5, 6, 2, 4, metal); r(9, 6, 2, 4, metal); r(4, 10, 8, 3, '#222'); },
    g_crank: (r) => { r(5, 6, 6, 6, '#222'); r(7, 2, 2, 6, metal); r(8, 2, 5, 2, metal); },
    g_wheel: (r) => { r(3, 3, 10, 10, '#5a3f1c'); r(7, 1, 2, 14, '#b08a4a'); r(1, 7, 14, 2, '#b08a4a'); r(6, 6, 4, 4, '#222'); },
    g_engine: (r) => { r(3, 6, 10, 7, '#222'); r(5, 2, 2, 4, metal); r(9, 2, 2, 4, metal); r(5, 9, 6, 2, '#ff7a20'); },
    d_lamp: (r) => { r(5, 3, 6, 7, '#fff6c0'); r(6, 10, 4, 3, '#666'); },
    d_fan: (r) => { r(7, 2, 3, 5, '#fff'); r(9, 7, 5, 3, '#fff'); r(6, 9, 3, 5, '#fff'); r(2, 6, 5, 3, '#fff'); r(7, 7, 2, 2, '#222'); },
    d_pump: (r) => { r(5, 5, 6, 8, '#222'); r(7, 1, 2, 4, '#3a7bd5'); r(1, 10, 4, 2, '#3a7bd5'); },
    d_drill: (r) => { r(5, 2, 6, 4, '#222'); for (let i = 0; i < 4; i++) r(5 + i * 0.8, 6 + i * 2, 6 - i * 1.6, 2, metal); },
    d_harvest: (r) => { r(3, 3, 8, 2, metal); r(10, 4, 3, 3, metal); r(6, 5, 2, 9, '#6b4a2a'); },
    d_spray: (r) => { r(7, 8, 2, 6, metal); r(5, 6, 6, 2, metal); for (const [x, y] of [[2, 3], [5, 1], [9, 1], [12, 3], [7, 3]]) r(x, y, 2, 2, '#3a9bf5'); },
  };
  for (const def of Object.values(BLOCK)) {
    if (!def.look) continue;
    const [shape, rgb] = def.look;
    const running = shape.endsWith('_on');
    const face = faces[running ? shape.slice(0, -3) : shape];
    yield [running ? `ind_on_${def.id}` : (def.tiles?.top || def.icon), tile((r) => {
      if (!face) { icons[shape.replace(/_on$/, '')](r, hex(rgb), rgb); return; }
      grain(r, rgb, 14); frame(r, '#333'); face(r, hex(rgb));
      // A green light says it is running.
      if (running) r(12, 12, 3, 3, '#4dff66'); else r(12, 12, 3, 3, '#552222');
    })];
  }

  // ---- blocks ----
  yield ['stone_bricks', tile((r) => {
    grain(r, 0x8a8a8a, 22);
    for (const y of [0, 8]) r(0, y, 16, 1, '#555');
    r(7, 1, 1, 7, '#555'); r(3, 9, 1, 7, '#555'); r(12, 9, 1, 7, '#555');
  })];
  yield ['sandstone', tile((r) => {
    grain(r, 0xe0cf98, 16);
    r(0, 0, 16, 2, '#cbb779'); r(0, 7, 16, 1, '#c3ad6c'); r(0, 13, 16, 1, '#c3ad6c');
  })];
  yield ['smooth_stone', tile((r) => { grain(r, 0x9d9d9d, 8); frame(r, '#6f6f6f'); })];
  for (const [name, color] of [['white', 0xe8e8e8], ['red', 0xb83a30], ['blue', 0x3458b0], ['green', 0x4a7f30], ['yellow', 0xdcb42c], ['black', 0x26262b]]) {
    yield [`wool_${name}`, tile((r) => {
      grain(r, color, 26);
      for (let y = 1; y < 16; y += 3) for (let x = (y % 2); x < 16; x += 4) r(x, y, 2, 1, 'rgba(0,0,0,0.12)');
    })];
  }
  yield ['bookshelf', tile((r) => {
    grain(r, 0xa9814f, 16);
    const spines = ['#8b2e2e', '#2e5a8b', '#3d7a3d', '#b08a2e', '#6a3d7a'];
    for (const top of [2, 9]) {
      r(1, top, 14, 6, '#3a2a18');
      for (let x = 1; x < 15; x += 2) r(x, top + 1 + Math.floor(rng() * 2), 2, 5, spines[Math.floor(rng() * spines.length)]);
      r(1, top + 5, 14, 1, '#3a2a18');
    }
  })];
  yield ['glow_crystal', tile((r) => {
    grain(r, 0xc89444, 40);
    for (let i = 0; i < 18; i++) r(Math.floor(rng() * 14), Math.floor(rng() * 14), 2, 2, i % 2 ? '#fff2b0' : '#ffd25a');
  })];
  yield ['chest_top', tile((r) => { grain(r, 0x9a6a2a, 18); frame(r, '#4a2e0e'); r(1, 7, 14, 1, '#6a451a'); })];
  yield ['chest_side', tile((r) => {
    grain(r, 0x9a6a2a, 18); frame(r, '#4a2e0e');
    r(0, 2, 16, 1, '#4a2e0e'); r(0, 6, 16, 1, '#4a2e0e'); r(7, 5, 2, 4, '#d8d8d8'); r(7, 8, 2, 1, '#777');
  })];
  yield ['farmland', tile((r) => { grain(r, 0x6a4320, 24); for (let x = 1; x < 16; x += 4) r(x, 0, 2, 16, 'rgba(0,0,0,0.28)'); })];
  yield ['wire_off', tile((r) => grain(r, 0x5a0d0d, 24))];
  yield ['wire_on', tile((r) => grain(r, 0xff3322, 36))];
  yield ['lever', tile((r) => { grain(r, 0x7a5a30, 22); r(0, 13, 16, 3, '#6d6d6d'); })];
  for (const [name, base, spot] of [['lamp_off', 0x6a4428, '#8a5c34'], ['lamp_on', 0xf0b050, '#fff0b0']]) {
    yield [name, tile((r) => {
      grain(r, base, 24); frame(r, '#3a2410');
      for (const [x, y] of [[3, 3], [9, 3], [3, 9], [9, 9]]) r(x, y, 4, 4, spot);
    })];
  }
  const tntSide = (r) => {
    grain(r, 0xc0392b, 22);
    for (let x = 0; x < 16; x += 4) r(x, 0, 1, 16, 'rgba(0,0,0,0.25)');
    r(0, 5, 16, 6, '#eeeeee');
    const k = '#222';
    r(2, 6, 3, 1, k); r(3, 7, 1, 3, k);                                        // T
    r(6, 6, 1, 4, k); r(9, 6, 1, 4, k); r(7, 7, 1, 1, k); r(8, 8, 1, 1, k);     // N
    r(11, 6, 3, 1, k); r(12, 7, 1, 3, k);                                       // T
  };
  yield ['tnt_side', tile(tntSide)];
  yield ['tnt_top', tile((r) => { grain(r, 0xc0392b, 22); frame(r, '#7a2018'); r(6, 6, 4, 4, '#ddd'); r(7, 7, 2, 2, '#222'); })];
  yield ['tnt_primed', tile((r, g) => { tntSide(r); g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(0, 0, TILE, TILE); })];
  yield ['signal_ore', tile((r) => {
    grain(r, 0x808080, 20);
    for (const [x, y] of [[3, 3], [10, 2], [6, 8], [12, 10], [2, 12]]) { r(x, y, 2, 2, '#cc1111'); r(x + 1, y + 1, 1, 1, '#ff6655'); }
  })];
  yield ['flame', tile((r) => { grain(r, 0xffc83c, 40); r(7, 7, 2, 2, '#fff6c0'); })];
  yield ['red_flame', tile((r) => grain(r, 0xff3a22, 40))];
  yield ['torch', tile((r) => { grain(r, 0x7a5a30, 24); r(0, 6, 16, 3, '#ffc83c'); r(7, 7, 2, 1, '#fff6c0'); })];
  yield ['wall_torch', tile((r) => { grain(r, 0x7a5a30, 24); r(0, 0, 16, 6, '#ffc83c'); r(7, 4, 2, 1, '#fff6c0'); })];
  yield ['signal_torch', tile((r) => { grain(r, 0x7a5a30, 24); r(0, 6, 16, 3, '#ff3a22'); })];
  yield ['signal_torch_off', tile((r) => { grain(r, 0x7a5a30, 24); r(0, 6, 16, 3, '#4a0d0d'); })];
  const door = (r) => {
    grain(r, 0xb08a4a, 18); frame(r, '#5a3f1c');
    r(2, 1, 1, 14, 'rgba(0,0,0,0.18)'); r(13, 1, 1, 14, 'rgba(0,0,0,0.18)');
  };
  yield ['door_top', tile((r) => {
    door(r);
    r(3, 3, 10, 8, '#5a3f1c'); r(4, 4, 3, 2, '#bfe4ff'); r(9, 4, 3, 2, '#bfe4ff'); r(4, 8, 3, 2, '#bfe4ff'); r(9, 8, 3, 2, '#bfe4ff');
  })];
  yield ['door_bottom', tile((r) => { door(r); r(3, 6, 10, 7, 'rgba(0,0,0,0.15)'); r(12, 1, 2, 2, '#444'); })];

  // ---- fittings ----
  yield ['ladder', tile((r) => {
    for (const x of [2, 12]) r(x, 0, 2, 16, '#8a5a2b');
    for (let y = 1; y < 16; y += 4) r(2, y, 12, 2, '#a9743a');
  })];
  yield ['trapdoor', tile((r) => {
    grain(r, 0xb08a4a, 18); frame(r, '#5a3f1c');
    for (const [x, y] of [[3, 3], [9, 3], [3, 9], [9, 9]]) r(x, y, 4, 4, '#5a3f1c');
  })];
  yield ['bed_foot', tile((r) => { grain(r, 0xb83a30, 18); frame(r, '#7a2018'); })];
  yield ['bed_head', tile((r) => { grain(r, 0xb83a30, 18); frame(r, '#7a2018'); r(2, 2, 12, 12, '#eeeeea'); r(3, 3, 10, 1, '#ffffff'); })];
  yield ['bed_side', tile((r) => { grain(r, 0xb08a4a, 16); r(0, 7, 16, 5, '#b83a30'); r(0, 11, 16, 1, '#7a2018'); })];

  // ---- crops (transparent around the stalks) ----
  for (let stage = 0; stage < 4; stage++) {
    const h = 4 + stage * 4;
    yield [`wheat_${stage}`, tile((r) => {
      for (const x of [1, 4, 7, 10, 13]) {
        const top = 16 - h + Math.floor(rng() * 2);
        r(x, top, 1, 16 - top, stage === 3 ? '#b99a32' : '#5f9e3a');
        r(x + 1, top + 2, 1, 2, stage === 3 ? '#d9b84a' : '#7cbc4a');
        if (stage >= 2) r(x - 1, top, 3, 3, stage === 3 ? '#e8cc5c' : '#9cc34a');
      }
    })];
    yield [`carrot_${stage}`, tile((r) => {
      for (const x of [2, 7, 12]) {
        const top = 16 - h + Math.floor(rng() * 2);
        r(x, top, 1, 16 - top, '#3f8a30');
        r(x - 1, top + 1, 1, 2, '#52a83c'); r(x + 1, top + 2, 1, 2, '#52a83c');
        if (stage === 3) r(x - 1, 13, 3, 3, '#e67e22');
      }
    })];
  }

  // ---- item icons ----
  const WOOD = '#8a5a2b', PLANK = '#c4a35a', STONE = '#8c8c8c', IRON = '#e6e1d6', GOLD = '#f4d35e', DIAMOND = '#5fe0e8';
  const handle = (r) => { for (let i = 0; i < 10; i++) r(3 + i, 12 - i, 2, 2, WOOD); };
  yield ['item_stick', tile(handle)];
  for (const [mat, color] of [['wood', PLANK], ['stone', STONE], ['iron', IRON], ['diamond', DIAMOND]]) {
    yield [`item_pick_${mat}`, tile((r) => {
      handle(r);
      r(4, 2, 7, 2, color); r(10, 3, 3, 2, color); r(12, 5, 2, 7, color); r(2, 3, 2, 2, color);
    })];
    yield [`item_sword_${mat}`, tile((r) => {
      for (let i = 0; i < 9; i++) r(5 + i, 9 - i, 2, 2, color);
      r(3, 8, 2, 2, color); r(5, 10, 2, 2, color); r(7, 12, 2, 2, color);
      r(3, 12, 2, 2, WOOD); r(1, 14, 2, 2, WOOD);
    })];
  }
  for (const [mat, color] of [['wood', PLANK], ['stone', STONE]]) {
    yield [`item_hoe_${mat}`, tile((r) => { handle(r); r(7, 2, 8, 2, color); r(7, 4, 2, 2, color); })];
  }
  for (const [mat, color] of [['wood', PLANK], ['stone', STONE], ['iron', IRON], ['diamond', DIAMOND]]) {
    yield [`item_axe_${mat}`, tile((r) => { handle(r); r(7, 2, 6, 3, color); r(10, 5, 4, 4, color); r(6, 3, 2, 3, color); })];
    yield [`item_shovel_${mat}`, tile((r) => { handle(r); r(9, 1, 5, 5, color); r(10, 6, 3, 1, color); r(8, 3, 1, 3, color); })];
  }
  yield ['item_ladder', tile((r) => { r(3, 1, 2, 14, WOOD); r(11, 1, 2, 14, WOOD); for (const y of [3, 7, 11]) r(5, y, 6, 2, PLANK); })];
  yield ['item_fence', tile((r) => { for (const x of [3, 11]) r(x, 2, 2, 13, PLANK); r(1, 4, 14, 2, PLANK); r(1, 9, 14, 2, PLANK); })];
  yield ['item_gate', tile((r) => { for (const x of [1, 13]) r(x, 3, 2, 12, WOOD); r(3, 5, 10, 2, PLANK); r(3, 10, 10, 2, PLANK); r(7, 5, 2, 7, PLANK); })];
  yield ['item_pane', tile((r) => { r(3, 2, 10, 12, '#bfe4ff'); r(3, 2, 10, 1, '#fff'); r(3, 2, 1, 12, '#fff'); r(12, 2, 1, 12, '#7fa8c8'); r(3, 13, 10, 1, '#7fa8c8'); })];
  yield ['item_trapdoor', tile((r) => { r(1, 4, 14, 8, '#b08a4a'); for (const x of [3, 9]) r(x, 6, 4, 4, '#5a3f1c'); })];
  yield ['item_bed', tile((r) => { r(1, 7, 14, 4, '#b83a30'); r(1, 5, 5, 3, '#eeeeea'); r(1, 11, 14, 1, WOOD); r(1, 12, 2, 2, WOOD); r(13, 12, 2, 2, WOOD); })];
  yield ['item_sign', tile((r) => { r(2, 2, 12, 7, PLANK); r(4, 4, 8, 1, '#5a3f1c'); r(4, 6, 6, 1, '#5a3f1c'); r(7, 9, 2, 6, WOOD); })];
  const bucket = (r) => { r(3, 5, 10, 2, '#8a8a8a'); r(4, 7, 8, 7, IRON); r(5, 14, 6, 1, '#8a8a8a'); r(4, 3, 1, 2, '#777'); r(11, 3, 1, 2, '#777'); r(5, 2, 6, 1, '#777'); };
  yield ['item_bucket', tile(bucket)];
  yield ['item_water_bucket', tile((r) => { bucket(r); r(4, 5, 8, 2, '#3a7bd5'); })];
  yield ['item_apple', tile((r) => { r(3, 5, 10, 8, '#d63031'); r(4, 13, 8, 1, '#d63031'); r(4, 4, 3, 1, '#d63031'); r(9, 4, 3, 1, '#d63031'); r(7, 2, 2, 3, WOOD); r(9, 2, 3, 2, '#3f8a30'); r(4, 6, 2, 2, '#ff8a80'); })];
  const meat = (body, fat) => (r) => { r(3, 4, 9, 8, body); r(5, 3, 6, 10, body); r(11, 9, 3, 3, fat); r(13, 11, 2, 2, fat); r(5, 6, 3, 2, 'rgba(255,255,255,0.25)'); };
  yield ['item_raw_meat', tile(meat('#d9706a', '#f2e6d8'))];
  yield ['item_cooked_meat', tile(meat('#8a4a2a', '#e8d8b8'))];
  for (const [name, color] of [['iron_ingot', IRON], ['gold_ingot', GOLD]]) {
    yield [`item_${name}`, tile((r) => { r(2, 7, 12, 5, color); r(4, 5, 10, 2, color); r(2, 11, 12, 1, 'rgba(0,0,0,0.35)'); r(5, 6, 5, 1, '#fff'); })];
  }
  yield ['item_leather', tile((r) => { r(3, 3, 10, 10, '#8a5a3a'); r(2, 2, 3, 3, '#8a5a3a'); r(11, 2, 3, 3, '#8a5a3a'); r(2, 11, 3, 3, '#8a5a3a'); r(11, 11, 3, 3, '#8a5a3a'); r(5, 5, 4, 3, '#a8744c'); })];
  for (const [mat, color] of [['leather', '#8a5a3a'], ['iron', IRON], ['diamond', DIAMOND]]) {
    yield [`item_armor_${mat}`, tile((r) => { r(2, 2, 4, 5, color); r(10, 2, 4, 5, color); r(4, 5, 8, 9, color); r(6, 2, 4, 2, 'rgba(0,0,0,0)'); r(5, 12, 6, 1, 'rgba(0,0,0,0.3)'); })];
  }
  yield ['item_flint', tile((r) => { r(3, 3, 8, 2, IRON); r(2, 5, 2, 6, IRON); r(4, 11, 5, 2, IRON); r(9, 8, 5, 5, '#444'); r(10, 7, 3, 1, '#444'); })];
  yield ['item_pistol', tile((r) => { r(2, 5, 12, 3, '#3a3a3a'); r(3, 8, 4, 6, '#2a2a2a'); r(7, 8, 2, 2, '#555'); })];
  yield ['item_rifle', tile((r) => { r(1, 6, 14, 2, '#2a2a22'); r(1, 7, 5, 4, WOOD); r(7, 8, 2, 4, '#2a2a22'); r(8, 4, 4, 2, '#555'); })];
  yield ['item_door', tile((r) => { r(4, 1, 8, 14, '#b08a4a'); r(5, 3, 2, 3, '#bfe4ff'); r(9, 3, 2, 3, '#bfe4ff'); r(10, 9, 1, 2, '#333'); r(4, 14, 8, 1, '#5a3f1c'); })];
  yield ['item_torch', tile((r) => { r(7, 7, 2, 8, WOOD); r(6, 3, 4, 4, '#ffc83c'); r(7, 2, 2, 2, '#fff6c0'); })];
  yield ['item_signal_torch', tile((r) => { r(7, 7, 2, 8, WOOD); r(6, 3, 4, 4, '#ff3a22'); r(7, 4, 1, 1, '#ffb0a0'); })];
  yield ['item_signal', tile((r) => { r(4, 9, 8, 4, '#b01515'); r(6, 7, 5, 2, '#d62020'); r(3, 12, 10, 2, '#8a0f0f'); r(7, 8, 2, 2, '#ff6655'); })];
  yield ['item_lever', tile((r) => { r(3, 11, 10, 4, STONE); for (let i = 0; i < 8; i++) r(7 + i * 0.6, 10 - i, 2, 2, WOOD); })];
  yield ['item_button', tile((r) => { r(4, 6, 8, 5, STONE); r(4, 10, 8, 1, '#555'); r(5, 7, 4, 1, '#bbb'); })];
  yield ['item_plate', tile((r) => { r(1, 9, 14, 3, '#9d9d9d'); r(1, 11, 14, 1, '#666'); })];
  yield ['item_seeds', tile((r) => { for (const [x, y] of [[4, 5], [9, 4], [6, 9], [11, 10], [3, 11]]) { r(x, y, 2, 3, '#7a9a3a'); r(x, y, 1, 1, '#c2d86a'); } })];
  yield ['repeater_off', tile((r) => { grain(r, 0x9d9d9d, 8); r(7, 2, 2, 12, '#5a0d0d'); r(5, 3, 6, 2, '#5a0d0d'); })];
  yield ['repeater_on', tile((r) => { grain(r, 0x9d9d9d, 8); r(7, 2, 2, 12, '#ff3a22'); r(5, 3, 6, 2, '#ff3a22'); })];
  yield ['signal_block', tile((r) => { grain(r, 0xb01515, 22); frame(r, '#7a0c0c'); })];
  yield ['piston_face', tile((r) => { grain(r, 0xa8884a, 12); frame(r, '#6b552a'); r(2, 2, 2, 2, '#555'); r(12, 12, 2, 2, '#555'); r(12, 2, 2, 2, '#555'); r(2, 12, 2, 2, '#555'); })];
  yield ['piston_sticky', tile((r) => { grain(r, 0xa8884a, 12); frame(r, '#6b552a'); r(3, 3, 10, 10, '#6f9a3a'); r(5, 5, 4, 3, '#8fbe55'); })];
  yield ['piston_side', tile((r) => { grain(r, 0x777777, 14); r(0, 0, 16, 4, '#a8884a'); r(0, 4, 16, 1, '#555'); r(6, 6, 4, 8, '#999'); })];
  yield ['item_repeater', tile((r) => { r(1, 9, 14, 4, '#9d9d9d'); r(4, 5, 2, 4, '#ff3a22'); r(10, 5, 2, 4, '#ff3a22'); r(6, 10, 4, 1, '#8a0f0f'); })];
  yield ['item_piston', tile((r) => { r(2, 2, 12, 3, '#a8884a'); r(6, 5, 4, 3, '#999'); r(2, 8, 12, 6, '#777'); })];
  yield ['item_sticky_piston', tile((r) => { r(2, 2, 12, 3, '#6f9a3a'); r(6, 5, 4, 3, '#999'); r(2, 8, 12, 6, '#777'); })];
  yield ['sapling', tile((r) => { r(7, 9, 2, 7, '#6b4a2a'); r(3, 4, 10, 5, '#3f8a30'); r(5, 1, 6, 3, '#4a9a3a'); r(5, 9, 3, 2, '#3f8a30'); r(9, 10, 3, 2, '#4a9a3a'); r(6, 5, 2, 2, '#63b84e'); })];
  yield ['item_wheat', tile((r) => { for (let i = 0; i < 9; i++) r(4 + i, 12 - i, 1, 2, '#b99a32'); for (const [x, y] of [[9, 3], [11, 5], [8, 6], [12, 2], [6, 8]]) r(x, y, 3, 2, '#e8cc5c'); })];
  yield ['item_carrot', tile((r) => { r(7, 5, 5, 4, '#e67e22'); r(5, 8, 4, 4, '#e67e22'); r(3, 11, 3, 3, '#d96d12'); r(11, 2, 2, 4, '#3f8a30'); r(12, 5, 3, 2, '#3f8a30'); })];
  yield ['item_bread', tile((r) => { r(2, 7, 12, 6, '#c88a3c'); r(3, 6, 10, 1, '#c88a3c'); for (const x of [4, 7, 10]) r(x, 7, 2, 3, '#e8b868'); r(2, 12, 12, 1, '#8a5a20'); })];
  yield ['item_bone_meal', tile((r) => { r(4, 10, 8, 3, '#eeeedc'); r(5, 8, 6, 2, '#f8f8ec'); r(7, 6, 3, 2, '#fff'); r(3, 12, 10, 1, '#c8c8b4'); })];

  // ---- fishing, paint, railway ----
  yield ['item_rod', tile((r) => { for (let i = 0; i < 12; i++) r(2 + i, 13 - i, 2, 1, WOOD); r(13, 3, 1, 5, '#ddd'); r(13, 8, 1, 1, '#d63031'); })];
  const fish = (body, fin) => (r) => { r(4, 5, 8, 6, body); r(3, 6, 10, 4, body); r(12, 4, 3, 3, fin); r(12, 9, 3, 3, fin); r(5, 7, 1, 1, '#111'); r(7, 4, 3, 1, fin); r(5, 10, 6, 1, 'rgba(255,255,255,0.35)'); };
  yield ['item_fish', tile(fish('#6fa8c8', '#3f7898'))];
  yield ['item_cooked_fish', tile(fish('#c88a4a', '#8a5a2a'))];
  const PAINT_COLORS = [0xc0392b, 0xe5c23a, 0x3f8a3a, 0x2e5fbf, 0x2a2a2e, 0xeeeeee];
  for (let i = 0; i < PAINT_COLORS.length; i++) {
    const c = hex(PAINT_COLORS[i]);
    yield [`item_paint_${i}`, tile((r) => { r(3, 6, 10, 9, '#8a8a8a'); r(4, 7, 8, 7, '#c9d2da'); r(4, 4, 8, 3, c); r(3, 5, 10, 1, '#666'); r(5, 8, 6, 4, c); r(10, 7, 2, 3, c); })];
    yield [`paint_${i}`, tile((r) => { grain(r, PAINT_COLORS[i], 12); for (const y of [0, 5, 10]) r(0, y, 16, 1, 'rgba(0,0,0,0.18)'); })];
  }
  yield ['rail_wood', tile((r) => { grain(r, 0x6f4e2e, 22); })];
  yield ['rail_steel', tile((r) => { grain(r, 0x9fb4c4, 16); })];
  yield ['item_rail', tile((r) => { for (const y of [2, 6, 10, 14]) r(2, y, 12, 1, '#8a5a2b'); r(4, 0, 2, 16, '#9fb4c4'); r(10, 0, 2, 16, '#9fb4c4'); })];
  yield ['item_cart', tile((r) => { r(2, 5, 12, 6, PLANK); r(2, 5, 12, 1, WOOD); r(5, 5, 1, 6, WOOD); r(10, 5, 1, 6, WOOD); r(1, 11, 14, 1, '#333'); r(3, 12, 3, 3, '#222'); r(10, 12, 3, 3, '#222'); })];

  // Slab and stairs icons are cut out of the material's own tile.
  for (const material of ['planks', 'cobble', 'stone_bricks', 'sandstone']) {
    const image = getImage(material);
    yield [`slab_${material}`, tile((r, g) => { g.drawImage(image, 0, TILE / 2, TILE, TILE / 2, 0, TILE / 2, TILE, TILE / 2); })];
    yield [`stairs_${material}`, tile((r, g) => {
      g.drawImage(image, 0, TILE / 2, TILE, TILE / 2, 0, TILE / 2, TILE, TILE / 2);
      g.drawImage(image, TILE / 2, 0, TILE / 2, TILE / 2, TILE / 2, 0, TILE / 2, TILE / 2);
      r(8, 0, 8, 1, 'rgba(255,255,255,0.35)'); r(0, 8, 8, 1, 'rgba(255,255,255,0.35)');
    })];
  }

  // Newest last: every tile takes its grain from one random sequence, so adding
  // in the middle would change the look of all the tiles after it.
  yield ['depot_top', tile((r) => { grain(r, 0x9a7a3a, 18); frame(r, '#3a2a10'); r(3, 7, 10, 2, '#2f8fa0'); r(7, 3, 2, 10, '#2f8fa0'); })];
  yield ['depot_side', tile((r) => {
    grain(r, 0x9a7a3a, 18); frame(r, '#3a2a10'); r(3, 3, 10, 8, '#2f8fa0'); r(4, 4, 8, 6, '#e8f6f8');
    r(7, 5, 2, 3, '#2f6f80'); r(7, 9, 2, 1, '#2f6f80');
  })];
}
