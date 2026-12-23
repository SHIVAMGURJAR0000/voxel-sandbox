import * as THREE from 'three';
import { buildVehicle } from './vehicleModels.js';

function colorForId(id) {
  // Deterministic distinct-ish hue per player id so multiple remote players
  // are visually distinguishable without needing skin assets.
  const hue = (id * 67) % 360;
  return new THREE.Color().setHSL(hue / 360, 0.55, 0.55);
}

function makeNameTag(username) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textWidth = ctx.measureText(username).width;
  const boxW = Math.min(canvas.width, textWidth + 32);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect((canvas.width - boxW) / 2, canvas.height / 2 - 20, boxW, 40);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(username, canvas.width / 2, canvas.height / 2 + 1);
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(1.4, 0.35, 1);
  sprite.position.set(0, 2.15, 0);
  return sprite;
}

// A simple boxy humanoid avatar for other players, sized to roughly match
// Player (height 1.8, width 0.6, player.js:17-19). Position/rotation are
// interpolated toward the latest server-relayed `playerUpdate` instead of
// snapping, so ~10-15Hz network updates still look like smooth motion.
export class RemotePlayer {
  constructor(scene, id, username, x = 0, y = 40, z = 0, yaw = 0, skinHex = null) {
    this.scene = scene;
    this.id = id;
    this.username = username;

    this.position = new THREE.Vector3(x, y, z);
    this.yaw = yaw;
    this.targetPosition = this.position.clone();
    this.targetYaw = yaw;

    this.group = new THREE.Group();
    this.group.position.copy(this.position);
    this.group.rotation.y = yaw;

    // Hub players wear the colour they picked at onboarding; everyone else gets a stable colour from their id.
    const skin = /^#[0-9a-f]{6}$/i.test(skinHex || '') ? new THREE.Color(skinHex) : colorForId(id);
    const bodyMat = new THREE.MeshLambertMaterial({ color: skin });
    const limbMat = new THREE.MeshLambertMaterial({ color: skin.clone().multiplyScalar(0.8) });
    const headMat = new THREE.MeshLambertMaterial({ color: 0xe8b98a });

    const legGeo = new THREE.BoxGeometry(0.22, 0.8, 0.22);
    const leg1 = new THREE.Mesh(legGeo, limbMat); leg1.position.set(0.14, 0.4, 0);
    const leg2 = new THREE.Mesh(legGeo, limbMat); leg2.position.set(-0.14, 0.4, 0);
    this.group.add(leg1, leg2);

    const torsoGeo = new THREE.BoxGeometry(0.5, 0.7, 0.3);
    const torso = new THREE.Mesh(torsoGeo, bodyMat);
    torso.position.set(0, 1.15, 0);
    this.group.add(torso);

    const armGeo = new THREE.BoxGeometry(0.2, 0.7, 0.2);
    const arm1 = new THREE.Mesh(armGeo, bodyMat); arm1.position.set(0.35, 1.15, 0);
    const arm2 = new THREE.Mesh(armGeo, bodyMat); arm2.position.set(-0.35, 1.15, 0);
    this.group.add(arm1, arm2);

    const headGeo = new THREE.BoxGeometry(0.45, 0.45, 0.45);
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.set(0, 1.75, -0.05);
    this.group.add(head);

    this.nameTag = makeNameTag(username);
    this.group.add(this.nameTag); // sprite - traverse below leaves it alone (not a Mesh)

    this.group.traverse((obj) => {
      if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; }
    });

    this.scene.add(this.group);
  }

  /** Shows them in a vehicle (with the model's own seated rider), or on foot. */
  setRide(type) {
    if ((type || null) === (this.ride || null)) return;
    this.ride = type || null;
    this._dropVehicle();
    for (const part of this.group.children) if (part !== this.nameTag) part.visible = !this.ride;
    if (!this.ride) return;
    this.vehicle = buildVehicle(this.ride);
    this.vehicle.rider.visible = true;
    this.group.add(this.vehicle.group);
  }

  _dropVehicle() {
    if (!this.vehicle) return;
    this.group.remove(this.vehicle.group);
    this.vehicle.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.vehicle = null;
  }

  setTarget(x, y, z, yaw) {
    this.targetPosition.set(x, y, z);
    this.targetYaw = yaw;
  }

  update(dt) {
    // Snap on the first update / large jumps (teleport, respawn) instead of
    // visibly sliding across the map; otherwise smoothly interpolate.
    const distSq = this.position.distanceToSquared(this.targetPosition);
    const lerpT = distSq > 64 ? 1 : Math.min(1, dt * 12);
    this.position.lerp(this.targetPosition, lerpT);

    let dYaw = this.targetYaw - this.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.yaw += dYaw * Math.min(1, dt * 12);

    const moved = Math.hypot(this.position.x - this.group.position.x, this.position.z - this.group.position.z);
    this.group.position.copy(this.position);
    this.group.rotation.y = this.yaw;
    for (const s of this.vehicle?.spinners || []) {
      if (s.driven === 'wheel') s.part.rotation[s.axis] -= moved / s.radius;
      else s.part.rotation[s.axis] += s.rate * dt;
    }
  }

  dispose() {
    this._dropVehicle();
    this.scene.remove(this.group);
    this.group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    });
  }
}
