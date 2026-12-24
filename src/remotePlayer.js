import * as THREE from 'three';
import { buildVehicle } from './vehicleModels.js';
import { buildAvatar, poseAvatar, disposeModel } from './avatar.js';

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
    this.avatar = buildAvatar(skin);
    this.group.add(this.avatar.group);
    this.pitch = 0;
    this.held = 0;
    this.swinging = false;
    this._swingLeft = 0;

    this.nameTag = makeNameTag(username);
    this.group.add(this.nameTag); // sprite - traverse below leaves it alone (not a Mesh)

    this.group.traverse((obj) => {
      if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; }
    });

    this.scene.add(this.group);
  }

  /** Shows them in a vehicle (with the model's own seated rider), or on foot. */
  setRide(type, paint = null) {
    const look = type ? `${type}:${paint ?? ''}` : null;
    if (look === (this.look || null)) return;
    this.look = look;
    this.ride = type || null;
    this._dropVehicle();
    for (const part of this.group.children) if (part !== this.nameTag) part.visible = !this.ride;
    if (!this.ride) return;
    this.vehicle = buildVehicle(this.ride, paint);
    this.vehicle.rider.visible = true;
    this.group.add(this.vehicle.group);
  }

  _dropVehicle() {
    if (!this.vehicle) return;
    this.group.remove(this.vehicle.group);
    this.vehicle.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.vehicle = null;
  }

  /** What their arm and head are doing. */
  setAction(pitch, held, swinging, emote = 0) {
    this.emote = emote || 0;
    this.pitch = Number(pitch) || 0;
    this.held = held || 0;
    this.swinging = !!swinging;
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
    if (this.swinging && this._swingLeft <= 0) this._swingLeft = 0.3;
    this._swingLeft = Math.max(0, this._swingLeft - dt);
    poseAvatar(this.avatar, dt, {
      speed: moved / Math.max(dt, 0.001), pitch: this.pitch, held: this.held, emote: this.emote,
      swing: this._swingLeft > 0 ? 1 - this._swingLeft / 0.3 : 0,
    });
    for (const s of this.vehicle?.spinners || []) {
      if (s.driven === 'wheel') s.part.rotation[s.axis] -= moved / s.radius;
      else s.part.rotation[s.axis] += s.rate * dt;
    }
  }

  dispose() {
    this._dropVehicle();
    this.scene.remove(this.group);
    disposeModel(this.group);
  }
}
