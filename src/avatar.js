// The player's body, and whatever they are holding. Used for your own body in
// third person, your arm in first person, and everyone else in multiplayer.
import * as THREE from 'three';
import { getBlock, selectionBoxes } from './blocks.js';
import { getTileCanvas, getTileIndex, TILE } from './world.js';

const SKIN = 0xe8b98a, HAIR = 0x4a2e1a, TROUSERS = 0x2f4470, SHOES = 0x222228, BELT = 0x3a2a1a;
export const DEFAULT_SHIRT = 0x1f9e8a;

const lambert = (color) => new THREE.MeshLambertMaterial({ color });

function box(parent, w, h, d, x, y, z, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function joint(parent, x, y, z) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}

// ---- held things ----

function tilePixels(name) {
  const atlas = getTileCanvas();
  const index = getTileIndex(name);
  if (!atlas || index == null) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TILE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const cols = atlas.width / TILE;
  ctx.drawImage(atlas, (index % cols) * TILE, Math.floor(index / cols) * TILE, TILE, TILE, 0, 0, TILE, TILE);
  return { canvas, data: ctx.getImageData(0, 0, TILE, TILE).data };
}

// How something is held, which decides where the hand grips it and how it is turned.
function kindOf(def) {
  if (def.isGun) return 'gun';
  if (def.isWeapon) return 'sword';
  if (def.isTool || def.isHoe || def.fishingRod || def.name === 'Stick') return 'tool';
  if (def.icon === 'item_torch') return 'torch';
  return 'thing';
}

// The pixel of the picture that sits inside the fist.
function gripPixel(pixels, kind, def) {
  if (kind === 'gun') return def.name === 'Rifle' ? [5.5, 11] : [4.5, 11];
  const solid = [];
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) if (pixels.data[(y * TILE + x) * 4 + 3] >= 128) solid.push([x, y]);
  if (!solid.length) return [TILE / 2, TILE / 2];
  if (kind === 'tool' || kind === 'sword') {
    // Tools are drawn corner to corner, with the handle at the bottom left.
    const [x, y] = solid.reduce((best, q) => (q[0] - q[1] < best[0] - best[1] ? q : best));
    return [x + 2.5, y - 1.5]; // puts a sword's guard just above the fist
  }
  const bottom = Math.max(...solid.map((q) => q[1]));
  const row = solid.filter((q) => q[1] === bottom);
  return [row.reduce((sum, q) => sum + q[0] + 0.5, 0) / row.length, bottom - (kind === 'torch' ? 1.5 : 0)];
}

// A picture with see-through parts (tool, torch, flower) becomes a thick cut-out: one small cube per pixel.
// Its origin is the grip, so turning it turns it about the hand.
function cutout(pixels, grip) {
  const unit = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const src = unit.attributes.position.array, srcNormal = unit.attributes.normal.array;
  const positions = [], normals = [], colors = [];
  const color = new THREE.Color();
  for (let py = 0; py < TILE; py++) {
    for (let px = 0; px < TILE; px++) {
      const i = (py * TILE + px) * 4;
      if (pixels.data[i + 3] < 128) continue;
      color.setRGB(pixels.data[i] / 255, pixels.data[i + 1] / 255, pixels.data[i + 2] / 255, THREE.SRGBColorSpace);
      for (let v = 0; v < src.length; v += 3) {
        positions.push((src[v] + px + 0.5 - grip[0]) / TILE, (src[v + 1] + grip[1] - py - 0.5) / TILE, src[v + 2] * 1.7 / TILE);
        normals.push(srcNormal[v], srcNormal[v + 1], srcNormal[v + 2]);
        colors.push(color.r, color.g, color.b);
      }
    }
  }
  unit.dispose();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true }));
}

/** A model of an item or block, about one unit across, with userData.kind. Null if the id is unknown. */
export function heldModel(id) {
  const def = id ? getBlock(id) : null;
  if (!def) return null;
  const tiles = def.tiles || {};
  const main = def.icon || tiles.side || tiles.top;
  const pixels = main && tilePixels(main);
  if (!pixels) {
    const plain = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), lambert(def.color || 0x888888));
    plain.userData.kind = 'block';
    return plain;
  }
  let clear = 0;
  for (let i = 3; i < pixels.data.length; i += 4) if (pixels.data[i] < 128) clear++;
  if (def.item || def.cross || def.icon || clear > TILE * TILE / 4) {
    const kind = kindOf(def);
    const flat = cutout(pixels, gripPixel(pixels, kind, def));
    flat.userData.kind = kind;
    return flat;
  }

  const face = (name) => {
    const p = tilePixels(name || main) || pixels;
    const map = new THREE.CanvasTexture(p.canvas);
    map.magFilter = map.minFilter = THREE.NearestFilter;
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshLambertMaterial({ map, alphaTest: 0.1, transparent: !!def.transparent });
  };
  const side = face(tiles.side), top = face(tiles.top), bottom = face(tiles.bottom);
  const materials = [side, side, top, bottom, side, side];
  const group = new THREE.Group();
  group.userData.kind = 'block';
  // Slabs, stairs and the like keep their own shape.
  for (const [x0, y0, z0, x1, y1, z1] of selectionBoxes(id)) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), materials);
    mesh.position.set((x0 + x1) / 2 - 0.5, (y0 + y1) / 2 - 0.5, (z0 + z1) / 2 - 0.5);
    group.add(mesh);
  }
  return group;
}

export function disposeModel(model) {
  model?.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [o.material].flat()) if (m) { m.map?.dispose(); m.dispose(); }
  });
}

// Size, turn and nudge of each kind, in your own view and on a body. The turn is applied z, then y, then x.
const Q = Math.PI / 4, H = Math.PI / 2;
const POSES = {
  own: {
    tool: [0.52, [-0.45, -0.55, Q + 0.22]],
    sword: [0.54, [-0.45, -0.55, Q + 0.3]],
    torch: [0.55, [-0.3, 0.3, 0.15]],
    thing: [0.36, [-0.1, -0.35, 0.1]],
    gun: [0.66, [0.03, H + 0.72, 0], [-0.015, 0.075, -0.02]],
    block: [0.21, [0.2, Q, 0], [-0.02, 0.13, -0.02]],
  },
  body: {
    tool: [0.62, [-1.2, H - 0.45, Q]],
    sword: [0.66, [-1.2, H - 0.45, Q]],
    torch: [0.55, [-0.35, 0, 0]],
    thing: [0.36, [-0.35, H - 0.6, 0]],
    gun: [0.55, [-0.35, H, 0]],
    block: [0.26, [-0.35, Q, 0], [0, 0, -0.12]],
  },
};

// Puts the model for `id` in the hand, replacing what was there.
function putInHand(holder, id) {
  if (holder.userData.id === id) return;
  holder.userData.id = id;
  disposeModel(holder.children[0]);
  holder.clear();
  const model = heldModel(id);
  holder.userData.kind = model?.userData.kind || null;
  if (!model) return;
  const [size, turn, nudge = [0, 0, 0]] = POSES[holder.userData.view][model.userData.kind];
  model.scale.setScalar(size);
  model.rotation.set(...turn);
  model.position.set(...nudge);
  model.traverse((o) => { if (o.isMesh) o.castShadow = holder.userData.view === 'body'; });
  holder.add(model);
}

// ---- the body ----

/** Stands on y = 0, 1.8 tall, facing -z. */
export function buildAvatar(shirtColor = DEFAULT_SHIRT) {
  const group = new THREE.Group();
  const skin = lambert(SKIN), hair = lambert(HAIR), trousers = lambert(TROUSERS), shoes = lambert(SHOES);
  const shirt = lambert(new THREE.Color(shirtColor));
  const white = lambert(0xffffff), dark = lambert(0x1c2533), lips = lambert(0x9c5a4a);

  const legs = [-0.12, 0.12].map((x) => {
    const hip = joint(group, x, 0.74, 0);
    box(hip, 0.21, 0.62, 0.23, 0, -0.31, 0, trousers);
    box(hip, 0.22, 0.13, 0.29, 0, -0.675, -0.03, shoes);
    return hip;
  });

  box(group, 0.47, 0.07, 0.26, 0, 0.775, 0, lambert(BELT));
  box(group, 0.48, 0.56, 0.26, 0, 1.085, 0, shirt);
  box(group, 0.16, 0.05, 0.14, 0, 1.385, 0, skin); // neck

  const head = joint(group, 0, 1.40, 0);
  box(head, 0.40, 0.38, 0.38, 0, 0.20, 0, skin);
  box(head, 0.43, 0.10, 0.41, 0, 0.38, 0.005, hair);       // top
  box(head, 0.43, 0.24, 0.08, 0, 0.23, 0.18, hair);        // back
  for (const x of [-0.205, 0.205]) box(head, 0.03, 0.14, 0.24, x, 0.28, 0.07, hair);
  for (const x of [-0.085, 0.085]) {
    box(head, 0.09, 0.055, 0.02, x, 0.23, -0.195, white);
    box(head, 0.045, 0.055, 0.02, x * 0.85, 0.23, -0.202, dark);
    box(head, 0.11, 0.025, 0.02, x, 0.29, -0.195, hair);   // eyebrow
  }
  box(head, 0.06, 0.07, 0.04, 0, 0.16, -0.205, skin);      // nose
  box(head, 0.14, 0.03, 0.02, 0, 0.085, -0.195, lips);

  const arms = [-0.335, 0.335].map((x) => {
    const shoulder = joint(group, x, 1.33, 0);
    box(shoulder, 0.17, 0.28, 0.20, 0, -0.09, 0, shirt);
    box(shoulder, 0.15, 0.30, 0.17, 0, -0.38, 0, skin);
    box(shoulder, 0.16, 0.12, 0.18, 0, -0.59, 0, skin);
    return shoulder;
  });
  const holder = joint(arms[1], 0, -0.6, -0.03); // inside the right hand
  holder.userData.view = 'body';

  return { group, head, legs, arms, holder, phase: 0 };
}

/** speed in blocks a second; swing 0..1 while the arm is striking. */
export function poseAvatar(avatar, dt, { speed = 0, pitch = 0, swing = 0, held = 0, grounded = true, emote = 0 }) {
  putInHand(avatar.holder, held);
  avatar.phase += Math.min(speed, 9) * dt * 2;
  const stride = grounded ? Math.sin(avatar.phase) * Math.min(1, speed / 4) * 0.8 : 0;
  const [left, right] = avatar.arms;
  avatar.legs[0].rotation.x = stride;
  avatar.legs[1].rotation.x = -stride;
  left.rotation.x = -stride * 0.8;
  right.rotation.x = (held ? 0.35 + stride * 0.25 : stride * 0.8) + Math.sin(swing * Math.PI) * 1.3;
  avatar.head.rotation.x = Math.max(-0.9, Math.min(0.9, pitch));
  left.rotation.z = right.rotation.z = avatar.head.rotation.z = 0;
  if (!emote) { avatar.beat = 0; return; }
  avatar.beat = (avatar.beat || 0) + dt;
  const t = avatar.beat;
  if (emote === 1) { // wave: the right arm up, swinging from side to side
    right.rotation.x = 0;
    right.rotation.z = 2.5 + Math.sin(t * 9) * 0.35;
  } else {           // dance: both arms up in turn, stepping on the spot
    const beat = Math.sin(t * 7);
    left.rotation.x = right.rotation.x = 0;
    left.rotation.z = -2.1 - beat * 0.7;
    right.rotation.z = 2.1 - beat * 0.7;
    avatar.legs[0].rotation.x = Math.max(0, beat) * 0.7;
    avatar.legs[1].rotation.x = Math.max(0, -beat) * 0.7;
    avatar.head.rotation.z = beat * 0.25;
  }
}

/** Your own arm and held item as seen in first person, in the camera's space. */
export function buildFirstPersonArm(shirtColor = DEFAULT_SHIRT) {
  const group = new THREE.Group();
  const shoulder = new THREE.Vector3(0.74, -0.74, -0.42), wrist = new THREE.Vector3(0.47, -0.40, -0.72);
  const arm = joint(group, shoulder.x, shoulder.y, shoulder.z);
  const along = wrist.clone().sub(shoulder);
  const length = along.length();
  arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), along.normalize());
  box(arm, 0.14, 0.14, length * 0.68, 0, 0, -length * 0.34, lambert(new THREE.Color(shirtColor)));
  box(arm, 0.115, 0.115, length * 0.32, 0, 0, -length * 0.84, lambert(SKIN));

  // A closed fist round whatever is held, thumb on the inside.
  const fist = joint(group, wrist.x, wrist.y, wrist.z);
  fist.rotation.set(0.1, 0.35, 0.15);
  box(fist, 0.13, 0.12, 0.13, 0, 0, 0, lambert(SKIN));
  box(fist, 0.05, 0.10, 0.06, -0.08, 0.02, 0.02, lambert(0xd9a577));
  for (const y of [-0.03, 0.01]) box(fist, 0.11, 0.006, 0.004, 0, y, 0.067, lambert(0xbf8a62)); // between the fingers

  const holder = joint(group, wrist.x, wrist.y, wrist.z);
  holder.userData.view = 'own';
  group.traverse((o) => { o.castShadow = false; });
  return { group, holder };
}

export function holdInFirstPerson(arm, id) {
  putInHand(arm.holder, id);
}
