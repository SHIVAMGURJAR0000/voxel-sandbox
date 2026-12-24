// Block-built models for the vehicles, with a rider on the seat. Every model
// stands on y = 0 with its nose towards -z.
import * as THREE from 'three';
import { PAINTS } from './blocks.js';

const RED = 0xc0392b, BLUE = 0x2980b9, DARK = 0x2b2b30, STEEL = 0x9fb4c4;
const WOOD = 0x8a5a2b, GLASS = 0x8fd3ff, WHITE = 0xe8e8e8, YELLOW = 0xdcb42c;

function box(group, w, h, d, x, y, z, color, opacity = 1) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshLambertMaterial({ color, transparent: opacity < 1, opacity }),
  );
  mesh.position.set(x, y, z);
  group.add(mesh);
  return mesh;
}

// A wheel on its axle, with a spoke so that turning shows.
function wheel(group, spinners, radius, x, z, thick = 0.14) {
  const hub = new THREE.Group();
  hub.position.set(x, radius, z);
  const tyre = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, thick, 14),
    new THREE.MeshLambertMaterial({ color: DARK }),
  );
  tyre.rotation.z = Math.PI / 2;
  hub.add(tyre);
  box(hub, thick + 0.02, radius * 1.5, 0.07, 0, 0, 0, STEEL);
  group.add(hub);
  spinners.push({ part: hub, axis: 'x', driven: 'wheel', radius });
}

/** Someone sitting with their seat at height `y`. */
function rider(y, z, standing = false) {
  const g = new THREE.Group();
  g.position.set(0, y, z);
  const skin = 0xdfb896, shirt = 0x1f9e8a, trousers = 0x4b3f9e;
  if (standing) {
    for (const x of [-0.12, 0.12]) box(g, 0.18, 0.6, 0.2, x, 0.3, 0, trousers);
    g.position.y = y;
  } else {
    for (const x of [-0.12, 0.12]) {
      box(g, 0.18, 0.18, 0.45, x, 0.09, -0.2, trousers);
      box(g, 0.18, 0.4, 0.18, x, -0.14, -0.4, trousers);
    }
  }
  const hip = standing ? 0.6 : 0.18;
  box(g, 0.44, 0.55, 0.24, 0, hip + 0.27, 0, shirt);
  box(g, 0.34, 0.34, 0.34, 0, hip + 0.73, 0, skin);
  for (const x of [-0.29, 0.29]) box(g, 0.12, 0.12, 0.45, x, hip + 0.38, -0.2, skin);
  return g;
}

// The colour that a tin of paint changes, for each vehicle.
const PRIMARY = { bicycle: RED, scooter: BLUE, boat: WOOD, car: YELLOW, helicopter: RED, plane: RED, train: 0x2f6b4f };

const BUILD = {
  train(body, spin) {
    const green = PRIMARY.train;
    for (const x of [-0.36, 0.36]) for (const z of [-0.6, 0, 0.6]) wheel(body, spin, 0.2, x, z, 0.1);
    box(body, 0.8, 0.14, 1.9, 0, 0.42, 0, DARK);
    box(body, 0.62, 0.62, 1.05, 0, 0.8, -0.4, green);       // boiler
    box(body, 0.66, 0.66, 0.08, 0, 0.8, -0.95, DARK);
    box(body, 0.2, 0.45, 0.2, 0, 1.33, -0.72, DARK);        // chimney
    box(body, 0.3, 0.08, 0.3, 0, 1.58, -0.72, DARK);
    box(body, 0.14, 0.14, 0.05, 0, 0.95, -1.0, YELLOW);     // lamp
    for (const x of [-0.42, 0.42]) {
      box(body, 0.08, 0.6, 0.8, x, 0.8, 0.52, green);
      for (const z of [0.15, 0.9]) box(body, 0.08, 1.0, 0.08, x, 1.6, z, DARK);
    }
    box(body, 0.92, 0.6, 0.08, 0, 0.8, 0.94, green);
    box(body, 1.0, 0.1, 0.95, 0, 2.15, 0.52, green);        // cab roof
    return rider(0.5, 0.5, true);
  },
  bicycle(body, spin) {
    wheel(body, spin, 0.34, 0, -0.55, 0.08);
    wheel(body, spin, 0.34, 0, 0.55, 0.08);
    box(body, 0.07, 0.07, 1.0, 0, 0.55, 0, RED);
    box(body, 0.07, 0.4, 0.07, 0, 0.55, 0.25, RED);
    box(body, 0.07, 0.6, 0.07, 0, 0.65, -0.5, RED);
    box(body, 0.5, 0.07, 0.07, 0, 0.98, -0.5, DARK);
    box(body, 0.2, 0.07, 0.3, 0, 0.77, 0.25, DARK);
    return rider(0.78, 0.25);
  },
  scooter(body, spin) {
    wheel(body, spin, 0.2, 0, -0.55);
    wheel(body, spin, 0.2, 0, 0.55);
    box(body, 0.34, 0.1, 1.0, 0, 0.24, 0, BLUE);
    box(body, 0.1, 0.95, 0.1, 0, 0.7, -0.5, BLUE);
    box(body, 0.55, 0.07, 0.07, 0, 1.2, -0.5, DARK);
    return rider(0.29, 0.05, true);
  },
  boat(body) {
    box(body, 1.2, 0.16, 2.0, 0, 0.1, 0, WOOD);
    for (const x of [-0.65, 0.65]) box(body, 0.14, 0.45, 2.0, x, 0.35, 0, WOOD);
    box(body, 1.2, 0.45, 0.14, 0, 0.35, 1.0, WOOD);
    box(body, 0.8, 0.45, 0.3, 0, 0.35, -1.1, WOOD);
    box(body, 1.16, 0.1, 0.3, 0, 0.38, 0.35, 0x6e4520);
    for (const x of [-1.0, 1.0]) box(body, 0.9, 0.06, 0.08, x, 0.6, 0, 0x6e4520);
    return rider(0.45, 0.35);
  },
  car(body, spin) {
    for (const x of [-0.68, 0.68]) for (const z of [-0.75, 0.75]) wheel(body, spin, 0.3, x, z, 0.2);
    box(body, 1.25, 0.4, 2.4, 0, 0.55, 0, YELLOW);
    box(body, 1.15, 0.55, 0.06, 0, 1.02, -0.45, GLASS, 0.4);
    for (const x of [-0.56, 0.56]) for (const z of [-0.45, 0.65]) box(body, 0.07, 0.95, 0.07, x, 1.2, z, DARK);
    box(body, 1.25, 0.1, 1.2, 0, 1.72, 0.1, YELLOW);
    for (const x of [-0.4, 0.4]) box(body, 0.22, 0.12, 0.05, x, 0.6, -1.21, WHITE);
    return rider(0.6, 0.25);
  },
  helicopter(body, spin, group) {
    box(body, 1.3, 0.25, 1.7, 0, 0.45, 0.1, RED);
    box(body, 1.3, 1.0, 0.45, 0, 1.07, 0.72, RED);
    box(body, 1.25, 0.95, 1.1, 0, 1.05, -0.2, GLASS, 0.3);
    box(body, 1.3, 0.12, 1.7, 0, 1.75, 0.1, RED);
    box(body, 0.3, 0.3, 2.0, 0, 1.2, 1.9, RED);
    box(body, 0.1, 0.7, 0.35, 0, 1.55, 2.85, RED);
    for (const x of [-0.6, 0.6]) {
      box(body, 0.12, 0.1, 1.9, x, 0.05, 0.1, DARK);
      for (const z of [-0.45, 0.65]) box(body, 0.08, 0.3, 0.08, x, 0.22, z, DARK);
    }
    box(body, 0.16, 0.35, 0.16, 0, 1.97, 0.2, DARK);
    const rotor = new THREE.Group();
    rotor.position.set(0, 2.17, 0.2);
    box(rotor, 5.2, 0.05, 0.24, 0, 0, 0, STEEL);
    box(rotor, 0.24, 0.05, 5.2, 0, 0, 0, STEEL);
    group.add(rotor);
    const tail = new THREE.Group();
    tail.position.set(0.22, 1.25, 2.8);
    box(tail, 0.04, 1.0, 0.12, 0, 0, 0, STEEL);
    box(tail, 0.04, 0.12, 1.0, 0, 0, 0, STEEL);
    body.add(tail);
    spin.push({ part: rotor, axis: 'y', driven: 'rotor', rate: 25 }, { part: tail, axis: 'x', driven: 'rotor', rate: 40 });
    return rider(0.62, -0.05);
  },
  plane(body, spin) {
    wheel(body, spin, 0.22, -0.6, -0.3);
    wheel(body, spin, 0.22, 0.6, -0.3);
    wheel(body, spin, 0.14, 0, 1.5);
    box(body, 0.8, 0.6, 2.8, 0, 0.75, 0.2, WHITE);
    box(body, 5.6, 0.1, 0.8, 0, 0.8, -0.1, RED);
    box(body, 2.0, 0.08, 0.45, 0, 0.9, 1.55, RED);
    box(body, 0.1, 0.75, 0.45, 0, 1.35, 1.55, RED);
    box(body, 0.6, 0.35, 0.06, 0, 1.22, -0.5, GLASS, 0.4);
    const prop = new THREE.Group();
    prop.position.set(0, 0.75, -1.3);
    box(prop, 1.4, 0.12, 0.05, 0, 0, 0, DARK);
    box(prop, 0.12, 1.4, 0.05, 0, 0, 0, DARK);
    body.add(prop);
    spin.push({ part: prop, axis: 'z', driven: 'engine', rate: 35 });
    return rider(0.82, 0.25);
  },
};

export function buildVehicle(type, paint = null) {
  const group = new THREE.Group();
  const body = new THREE.Group();
  const spinners = [];
  const person = BUILD[type](body, spinners, group);
  person.visible = false;
  if (paint !== null && PAINTS[paint]) {
    body.traverse((o) => { if (o.isMesh && o.material.color.getHex() === PRIMARY[type]) o.material.color.setHex(PAINTS[paint].color); });
  }
  group.add(body, person);
  group.rotation.order = 'YXZ';
  return { group, body, rider: person, spinners };
}
