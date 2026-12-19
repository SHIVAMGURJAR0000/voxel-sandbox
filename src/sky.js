import * as THREE from 'three';
import { createNoise2D, createRNG } from './rng.js';
import { CHUNK_SIZE } from './world.js';

// A simple day/night cycle that drives sky color, sun/moon light intensity
// and color, and ambient light. Day length is in real-world seconds; default
// is 8 minutes so a full cycle happens reasonably fast.

const DAY_LENGTH_S = 8 * 60;

// Color stops for sky/fog as a function of `t` in [0,1] (0 = midnight, 0.5 = noon).
const SKY_STOPS = [
  { t: 0.00, sky: 0x0b1426, fog: 0x0b1426, sun: 0x223355, amb: 0x223355, sunI: 0.0 },
  { t: 0.18, sky: 0xd0a080, fog: 0xd0b090, sun: 0xff8a55, amb: 0x6a4a3a, sunI: 0.4 },
  { t: 0.30, sky: 0x9ec8e8, fog: 0xbcdcff, sun: 0xfff1c8, amb: 0x9ab0c0, sunI: 0.8 },
  { t: 0.50, sky: 0x6fa8d8, fog: 0x87b9ff, sun: 0xfff5d6, amb: 0xffffff, sunI: 1.0 },
  { t: 0.70, sky: 0x9ec8e8, fog: 0xbcdcff, sun: 0xfff1c8, amb: 0x9ab0c0, sunI: 0.8 },
  { t: 0.82, sky: 0xd0a080, fog: 0xd0b090, sun: 0xff8a55, amb: 0x6a4a3a, sunI: 0.4 },
  { t: 1.00, sky: 0x0b1426, fog: 0x0b1426, sun: 0x223355, amb: 0x223355, sunI: 0.0 },
];

function lerp(a, b, t) { return a + (b - a) * t; }
function lerpColor(out, a, b, t) {
  out.r = lerp(a.r, b.r, t);
  out.g = lerp(a.g, b.g, t);
  out.b = lerp(a.b, b.b, t);
  return out;
}
const WHITE = new THREE.Color(0xffffff);

// A real sky dome (a big sphere around the camera) instead of a single
// flat scene.background color - this was the single biggest "toy-like"
// tell versus a real sky: no atmospheric perspective at all, the whole
// dome from horizon to straight up was one uniform color. Now it's a
// vertical gradient (deep zenith blue fading to a hazy horizon - reusing
// the existing sky/fog color stops as the two ends, so no new authored
// data) plus a soft glow around the sun's actual position, the way real
// atmospheric scattering brightens the sky near the sun.
const SKY_VERTEX_SHADER = `
  varying vec3 vPos;
  void main() {
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SKY_FRAGMENT_SHADER = `
  uniform vec3 topColor;
  uniform vec3 bottomColor;
  uniform vec3 sunDirection;
  uniform float sunIntensity;
  varying vec3 vPos;
  void main() {
    float h = normalize(vPos).y;
    vec3 sky = mix(bottomColor, topColor, clamp(pow(max(h, 0.0) + 0.02, 0.55), 0.0, 1.0));
    float sunDot = max(dot(normalize(vPos), sunDirection), 0.0);
    vec3 glow = vec3(1.0, 0.86, 0.6) * pow(sunDot, 380.0) * 3.5 * sunIntensity;
    vec3 haze = vec3(1.0, 0.82, 0.6) * pow(sunDot, 6.0) * 0.35 * sunIntensity;
    gl_FragColor = vec4(sky + glow + haze, 1.0);
  }
`;

class SkyDome {
  constructor(scene) {
    const geo = new THREE.SphereGeometry(480, 32, 16);
    this.uniforms = {
      topColor: { value: new THREE.Color(0x6fa8d8) },
      bottomColor: { value: new THREE.Color(0x87b9ff) },
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      sunIntensity: { value: 1.0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000; // always drawn first/furthest, like a real sky
    scene.add(this.mesh);
  }

  update(playerPos, topColor, bottomColor, sunDir, sunIntensity) {
    this.mesh.position.copy(playerPos);
    this.uniforms.topColor.value.copy(topColor);
    this.uniforms.bottomColor.value.copy(bottomColor);
    this.uniforms.sunDirection.value.copy(sunDir);
    this.uniforms.sunIntensity.value = sunIntensity;
  }
}

export class DayNight {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.ambient = new THREE.AmbientLight(0xffffff, 0.55);
    scene.add(this.ambient);
    this.sun = new THREE.DirectionalLight(0xfff1c8, 1.0);
    this.sun.position.set(50, 100, 30);
    scene.add(this.sun);

    // Shadows: the shadow camera is an orthographic box that must be
    // re-centered on the player every frame (see update() below) since it
    // only covers a fixed radius, not the whole world. Radius is a
    // performance/quality tradeoff - big enough to cover nearby trees and
    // structures, small enough to keep the shadow map sharp and cheap.
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 300;
    const SHADOW_RADIUS = 55;
    this.sun.shadow.camera.left = -SHADOW_RADIUS;
    this.sun.shadow.camera.right = SHADOW_RADIUS;
    this.sun.shadow.camera.top = SHADOW_RADIUS;
    this.sun.shadow.camera.bottom = -SHADOW_RADIUS;
    this.sun.shadow.bias = -0.0015;
    this.sun.target = new THREE.Object3D();
    scene.add(this.sun.target);
    // Slight hemisphere fill for sky tint.
    this.hemi = new THREE.HemisphereLight(0x9ec8e8, 0x4a3a2a, 0.25);
    scene.add(this.hemi);

    this.t = 0.25; // start mid-morning (multiplayer overrides via setTime() once connected)
    this._tmpA = new THREE.Color();
    this._tmpB = new THREE.Color();

    // Star field: a Points cloud, only visible at night.
    this.stars = this._buildStars();
    scene.add(this.stars);

    // Sun + moon billboards
    this.sunMesh = this._buildCelestial(0xfff5d6, 6, 3.2);
    scene.add(this.sunMesh);
    this.moonMesh = this._buildCelestial(0xe0e0ee, 4);
    scene.add(this.moonMesh);

    // Real gradient sky dome instead of a flat scene.background color -
    // see SkyDome above. scene.background is left null so the dome (drawn
    // first, behind everything) shows through.
    this.skyDome = new SkyDome(scene);
    scene.background = null;
    this._sunDir = new THREE.Vector3();
    this._domeZenith = new THREE.Color();
    this._domeHorizon = new THREE.Color();
  }

  _buildStars() {
    const rng = createRNG(2025);
    const N = 800;
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      // sphere distribution at large radius
      const u = rng() * 2 - 1;
      const a = rng() * Math.PI * 2;
      const r = 400;
      const s = Math.sqrt(1 - u * u);
      pos[i * 3]     = Math.cos(a) * s * r;
      pos[i * 3 + 1] = u * r;
      pos[i * 3 + 2] = Math.sin(a) * s * r;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const m = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 1.2,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.0,
    });
    return new THREE.Points(g, m);
  }

  _buildCelestial(color, size, hdrBoost = 1) {
    const g = new THREE.SphereGeometry(size, 12, 12);
    // A color with components >1 renders "over-bright" in the linear buffer
    // and is exactly what the post-process bloom pass (see main.js) keys off
    // of - so the sun disc actually glows/flares under ACES tone mapping
    // instead of looking like a flat, merely light-colored circle. The moon
    // keeps hdrBoost=1 (no bloom) since a glowing moon at night reads wrong.
    const c = new THREE.Color(color);
    if (hdrBoost !== 1) c.multiplyScalar(hdrBoost);
    const m = new THREE.MeshBasicMaterial({ color: c, toneMapped: hdrBoost === 1 });
    return new THREE.Mesh(g, m);
  }

  // Multiplayer: the server broadcasts a periodic authoritative worldTime
  // (see server/index.js's timeSync) so every player's day/night cycle -
  // and the hostile-mob danger window it gates - stays in sync instead of
  // drifting apart from whenever each client happened to load. A hard snap
  // is a small, infrequent visual jump; blending it would be smoother but
  // isn't worth the complexity for a ~2s-interval correction.
  setTime(t) {
    this.t = ((t % 1) + 1) % 1;
  }

  update(dt, playerPos) {
    this.t = (this.t + dt / DAY_LENGTH_S) % 1;

    // Find the two stops that bracket t.
    let a = SKY_STOPS[0], b = SKY_STOPS[0];
    for (let i = 0; i < SKY_STOPS.length - 1; i++) {
      if (this.t >= SKY_STOPS[i].t && this.t <= SKY_STOPS[i + 1].t) {
        a = SKY_STOPS[i]; b = SKY_STOPS[i + 1]; break;
      }
    }
    const span = (b.t - a.t) || 1;
    const k = (this.t - a.t) / span;

    const skyA = new THREE.Color(a.sky);
    const skyB = new THREE.Color(b.sky);
    const fogA = new THREE.Color(a.fog);
    const fogB = new THREE.Color(b.fog);
    const sunA = new THREE.Color(a.sun);
    const sunB = new THREE.Color(b.sun);
    const ambA = new THREE.Color(a.amb);
    const ambB = new THREE.Color(b.amb);
    const sunI = lerp(a.sunI, b.sunI, k);

    // Zenith = the old flat "sky" stop, horizon = the old "fog" stop (fog
    // was already a lighter/hazier variant of the sky color, exactly what
    // a horizon should look like under atmospheric scattering) - the sky
    // dome gradient uses both ends without needing any new authored data.
    const zenith = lerpColor(this._tmpA, skyA, skyB, k).clone();
    const horizon = lerpColor(this._tmpB, fogA, fogB, k).clone();
    if (this.scene.fog) this.scene.fog.color.copy(horizon);
    lerpColor(this.sun.color, sunA, sunB, k);
    this.sun.intensity = sunI;
    lerpColor(this.ambient.color, ambA, ambB, k);
    this.ambient.intensity = 0.35 + 0.4 * sunI;

    // Hemisphere light was created for "sky tint" but previously never
    // updated after construction, so it stayed a fixed color/intensity for
    // the whole day/night cycle. Track the current sky color so terrain
    // picks up a subtle blue night / warm dusk tint from above, and dims
    // along with the sun like everything else.
    this.hemi.color.copy(zenith);
    this.hemi.intensity = 0.15 + 0.25 * sunI;

    // Sun position: rotates around the world on the XZ plane offset by Y.
    const angle = (this.t - 0.25) * Math.PI * 2;
    const r = 200;
    const sx = Math.cos(angle) * r;
    const sy = Math.sin(angle) * r;
    // The light itself (for shading) only needs a direction, but the SHADOW
    // camera is anchored to sun.position/sun.target, so both must follow the
    // player - otherwise the shadow frustum stays centered on world origin
    // and never covers wherever the player actually is.
    this.sun.position.set(playerPos.x + sx, playerPos.y + sy, playerPos.z + 80);
    this.sun.target.position.copy(playerPos);
    this.sunMesh.position.set(playerPos.x + sx * 0.6, playerPos.y + sy * 0.6 + 50, playerPos.z + 80);
    // Moon is opposite
    this.moonMesh.position.set(playerPos.x - sx * 0.6, playerPos.y - sy * 0.6 + 50, playerPos.z - 80);

    this._sunDir.set(sx, sy, 80).normalize();
    // The authored sky/fog color pairs are close enough to each other
    // (they were designed as "one flat color" + "a distance-fade tint",
    // not as two ends of a sky gradient) that feeding them to the dome
    // directly barely reads as a gradient at all - deepen the zenith and
    // brighten the horizon a bit further apart so the atmospheric-
    // perspective effect is actually visible, especially looking straight
    // up versus at the horizon.
    this._domeZenith.copy(zenith).multiplyScalar(0.62);
    this._domeHorizon.copy(horizon).lerp(WHITE, 0.35);
    this.skyDome.update(playerPos, this._domeZenith, this._domeHorizon, this._sunDir, sunI);

    // Stars only visible at night
    this.stars.position.set(playerPos.x, 0, playerPos.z);
    const nightBlend = Math.max(0, 1 - sunI * 1.4);
    this.stars.material.opacity = nightBlend;
    this.stars.visible = nightBlend > 0.02;
    // Sun/moon visibility
    this.sunMesh.visible = sunI > 0.05;
    this.moonMesh.visible = nightBlend > 0.1;
  }
}

export class Clouds {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.rng = createRNG(424242);
    this.noise = createNoise2D(91);
    this._cloudTexture = this._buildCloudTexture();
    this._build();
  }

  // A soft, wispy alpha mask (a few overlapping feathered blobs stretched
  // horizontally) instead of a flat-opacity rectangle - hard plane edges are
  // exactly what made the old clouds read as "floating cardboard cutouts"
  // rather than actual cloud wisps like the streaky, feather-edged ones in
  // a real sky.
  _buildCloudTexture() {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const blobs = 5 + Math.floor(this.rng() * 4);
    for (let i = 0; i < blobs; i++) {
      const cx = size * (0.15 + this.rng() * 0.7);
      const cy = size * (0.35 + this.rng() * 0.3);
      const rx = size * (0.18 + this.rng() * 0.22);
      const ry = rx * (0.35 + this.rng() * 0.25);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, 1);
      grad.addColorStop(0, 'rgba(255,255,255,0.9)');
      grad.addColorStop(0.6, 'rgba(255,255,255,0.5)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _build() {
    // Many small flat planes at high altitude, textured with the soft wisp
    // mask above. They drift slowly along X.
    const mat = new THREE.MeshBasicMaterial({
      map: this._cloudTexture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const COUNT = 90;
    for (let i = 0; i < COUNT; i++) {
      // Stretched noticeably wider/flatter than before (up to 3.5x wider
      // than tall) for the long, streaky wisp look instead of puffy blobs.
      const w = 45 + this.rng() * 90;
      const h = 8 + this.rng() * 14;
      const g = new THREE.PlaneGeometry(w, h);
      const m = new THREE.Mesh(g, mat.clone());
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = (this.rng() - 0.5) * 0.5;
      m.position.set(
        (this.rng() - 0.5) * 800,
        85 + this.rng() * 10,
        (this.rng() - 0.5) * 800
      );
      m.material.opacity = 0.55 + this.rng() * 0.35;
      m.userData.driftSpeed = 0.4 + this.rng() * 0.4;
      m.userData.bobPhase = this.rng() * Math.PI * 2;
      this.group.add(m);
    }
  }

  update(dt, playerPos, sunIntensity) {
    // Move group with player so clouds appear infinite.
    this.group.position.x = playerPos.x;
    this.group.position.z = playerPos.z;
    // Darken clouds at night.
    for (const m of this.group.children) {
      m.material.color.setRGB(sunIntensity * 0.95 + 0.05, sunIntensity * 0.95 + 0.05, sunIntensity);
      m.material.opacity = Math.max(0.0, 0.4 * sunIntensity + 0.4);
      m.position.x += m.userData.driftSpeed * dt;
      if (m.position.x > 400) m.position.x -= 800;
      m.position.y += Math.sin(performance.now() * 0.0005 + m.userData.bobPhase) * 0.005;
    }
  }
}
