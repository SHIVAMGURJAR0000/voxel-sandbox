import * as THREE from 'three';
import { createRNG } from './rng.js';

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

// A real sky dome (a big sphere around the camera) instead of a single
// flat scene.background color - this was the single biggest "toy-like"
// tell versus a real sky: no atmospheric perspective at all, the whole
// dome from horizon to straight up was one uniform color. Now it's a
// vertical gradient (deep zenith blue fading to a hazy horizon - reusing
// the existing sky/fog color stops as the two ends, so no new authored
// data) plus a soft glow around the sun's actual position, the way real
// atmospheric scattering brightens the sky near the sun.
const DAY_TINT = new THREE.Color().setRGB(0.55, 0.78, 1);
const DAY_CLOUD = new THREE.Color().setRGB(0.95, 0.95, 0.97);
const NIGHT_CLOUD = new THREE.Color().setRGB(0.025, 0.03, 0.055);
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
  uniform vec2 cloudAt;    // where the player is, so clouds pass overhead as they walk
  uniform float cloudTime;
  uniform vec3 cloudLight; // the sunlit side
  uniform vec3 cloudShade; // the thick middle
  uniform float overcast;  // 0 fair weather, 1 raining
  uniform float flash;     // lightning
  uniform float rainbow;   // how clearly one shows
  uniform vec3 rainbowAxis; // the middle of its circle, below the horizon
  varying vec3 vPos;

  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    // Each octave is turned a little, or the noise grid shows up as streaks.
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = mat2(1.62, 1.19, -1.19, 1.62) * p + 17.1; a *= 0.5; }
    return v;
  }
  float cloud(vec2 p) {
    // The narrow band gives each puff a clear edge; before rain they spread until they join.
    return smoothstep(0.53 - 0.32 * overcast, 0.72 - 0.3 * overcast, fbm(p));
  }

  void main() {
    float h = normalize(vPos).y;
    vec3 sky = mix(bottomColor, topColor, clamp(pow(max(h, 0.0) + 0.02, 0.55), 0.0, 1.0));
    vec3 dir = normalize(vPos);
    if (dir.y > 0.02) {
      // A flat layer 140 blocks overhead, carried along by the wind.
      vec2 p = (cloudAt + dir.xz / dir.y * 140.0) * 0.012 + vec2(0.035, 0.012) * cloudTime;
      // The warp drifts on its own, so shapes slowly change instead of only sliding past.
      p += 0.45 * vec2(noise(p * 1.1 + cloudTime * 0.04), noise(p * 1.1 + 40.0 - cloudTime * 0.033));
      float d = cloud(p);
      if (d > 0.0) {
        // Less cloud on the side facing the sun means this part is lit.
        float toSun = cloud(p + sunDirection.xz * 0.2);
        float lit = clamp(0.8 + (d - toSun) * 1.1 - d * 0.35, 0.0, 1.0);
        sky = mix(sky, mix(cloudShade, cloudLight, lit), d * smoothstep(0.02, 0.25, dir.y) * 0.95);
      }
    }
    sky += vec3(0.16, 0.18, 0.26) * flash;
    if (rainbow > 0.0 && dir.y > 0.0) {
      // A ring about 42 degrees wide round the point opposite the sun: violet inside, red outside.
      float across = (degrees(acos(clamp(dot(dir, rainbowAxis), -1.0, 1.0))) - 39.5) / 4.0;
      if (across > 0.0 && across < 1.0) {
        float hue = (1.0 - across) * 0.78;
        vec3 band = clamp(abs(mod(hue * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
        float edge = smoothstep(0.0, 0.25, across) * smoothstep(1.0, 0.75, across);
        sky = mix(sky, band, edge * rainbow * smoothstep(0.0, 0.12, dir.y) * 0.5);
      }
    }
    float sunDot = max(dot(dir, sunDirection), 0.0);
    vec3 glow = vec3(1.0, 0.86, 0.6) * pow(sunDot, 380.0) * 3.5 * sunIntensity;
    vec3 haze = vec3(1.0, 0.82, 0.6) * pow(sunDot, 6.0) * 0.35 * sunIntensity;
    gl_FragColor = vec4(sky + (glow + haze) * (1.0 - overcast), 1.0);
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
      cloudAt: { value: new THREE.Vector2() },
      cloudTime: { value: 0 },
      cloudLight: { value: new THREE.Color(0xffffff) },
      cloudShade: { value: new THREE.Color(0x8899aa) },
      overcast: { value: 0 },
      flash: { value: 0 },
      rainbow: { value: 0 },
      rainbowAxis: { value: new THREE.Vector3(0, -1, 0) },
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
    // After the ground, so clouds are only worked out for sky that is on screen.
    this.mesh.renderOrder = 1000;
    scene.add(this.mesh);
  }

  update(dt, playerPos, topColor, bottomColor, sunDir, sunIntensity, overcast = 0) {
    this.mesh.position.copy(playerPos);
    this.uniforms.cloudAt.value.set(playerPos.x, playerPos.z);
    this.uniforms.cloudTime.value += dt;
    // White by day, warm at dawn and dusk, dim blue at night.
    const up = Math.min(1, sunIntensity / 0.4);
    const day = Math.min(1, Math.max(0, (sunIntensity - 0.4) / 0.4));
    const light = this.uniforms.cloudLight.value.setRGB(1, 0.62, 0.45).lerp(DAY_CLOUD, day);
    light.lerp(NIGHT_CLOUD, 1 - up);
    light.multiplyScalar(1 - 0.5 * overcast); // rain clouds are dark
    this.uniforms.cloudShade.value.copy(bottomColor).lerp(light, 0.5).multiplyScalar(1 - 0.3 * overcast);
    this.uniforms.overcast.value = overcast;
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
    this.rain = false;   // set by the game; the sky closes over a few seconds
    this.overcast = 0;
    this.daylight = 0.8; // how much sun there is behind any clouds
    this.flash = 0;      // lightning, set by the game
    this.bowLeft = 0;    // seconds the rainbow after a shower has left
    this._wet = false;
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
      fog: false, // the sky is past where fog ends: with it they never showed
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
    const m = new THREE.MeshBasicMaterial({ color: c, toneMapped: hdrBoost === 1, fog: false }); // or fog hides it at rise and set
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
    lerpColor(this.sun.color, sunA, sunB, k);
    const toward = this.rain ? 1 : 0;
    this.overcast += Math.max(-dt / 6, Math.min(dt / 6, toward - this.overcast));
    const cloud = this.overcast;
    // Clouds dim the day but do not turn it into night: monsters go by `daylight`.
    this.daylight = sunI;
    if (cloud > 0) {
      for (const c of [zenith, horizon]) {
        const grey = (c.r * 0.3 + c.g * 0.6 + c.b * 0.1) * 0.75;
        c.lerp(this._tmpB.setRGB(grey, grey, grey * 1.05), cloud * 0.85);
      }
    }
    this.sun.intensity = sunI * (1 - 0.65 * cloud);
    // When a shower clears while the sun is up, a rainbow stands opposite it.
    if (this.rain && cloud > 0.9) this._wet = true;
    else if (this._wet && !this.rain && cloud < 0.5) { this._wet = false; this.bowLeft = 60; }
    this.bowLeft = this.rain ? 0 : Math.max(0, this.bowLeft - dt);
    lerpColor(this.ambient.color, ambA, ambB, k);
    this.ambient.intensity = (0.35 + 0.4 * sunI) * (1 - 0.2 * cloud) + this.flash * 0.45;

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

    // The glow is drawn around this direction: it must point at the sun disc, or there are two suns.
    this._sunDir.copy(this.sunMesh.position).sub(playerPos).normalize();
    // The authored sky/fog color pairs are close enough to each other
    // (they were designed as "one flat color" + "a distance-fade tint",
    // not as two ends of a sky gradient) that feeding them to the dome
    // directly barely reads as a gradient at all - deepen the zenith and
    // brighten the horizon a bit further apart so the atmospheric-
    // perspective effect is actually visible, especially looking straight
    // up versus at the horizon.
    this._domeZenith.copy(zenith).multiplyScalar(0.62);
    this._domeHorizon.copy(horizon);
    // Tone mapping washes a pale blue out to grey, so by day deepen it. Dawn and
    // dusk keep their warm horizon.
    this._domeHorizon.multiply(this._tmpB.setRGB(1, 1, 1).lerp(DAY_TINT, Math.min(1, Math.max(0, (sunI - 0.4) / 0.4))));
    this.skyDome.update(dt, playerPos, this._domeZenith, this._domeHorizon, this._sunDir, sunI, cloud);
    const sky = this.skyDome.uniforms;
    sky.flash.value = this.flash;
    const fade = Math.min(1, this.bowLeft / 12, (60 - this.bowLeft) / 6);
    sky.rainbow.value = this.bowLeft > 0 ? fade * Math.min(1, Math.max(0, (sunI - 0.45) / 0.3)) : 0;
    if (sky.rainbow.value > 0) {
      // Opposite the sun; kept low enough that the arc is always above the hills.
      const low = Math.min(0.45, Math.max(0.14, Math.asin(this._sunDir.y)));
      const flat = Math.hypot(this._sunDir.x, this._sunDir.z) || 1;
      sky.rainbowAxis.value.set(-this._sunDir.x / flat * Math.cos(low), -Math.sin(low), -this._sunDir.z / flat * Math.cos(low));
    }
    // Fog must be the colour the sky shows at the horizon (the shader's gradient at
    // height 0), or distant blocks stand out as blue shapes against it.
    if (this.scene.fog) this.scene.fog.color.copy(this._domeHorizon).lerp(this._domeZenith, 0.116);

    // Stars only visible at night
    this.stars.position.set(playerPos.x, 0, playerPos.z);
    const nightBlend = Math.max(0, 1 - sunI * 1.4);
    this.stars.material.opacity = nightBlend * (1 - cloud);
    this.stars.visible = nightBlend > 0.02 && cloud < 0.9;
    // Sun/moon visibility
    this.sunMesh.visible = sunI > 0.05 && cloud < 0.5;
    this.moonMesh.visible = nightBlend > 0.1 && cloud < 0.5;
  }
}
