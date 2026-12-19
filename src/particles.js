import * as THREE from 'three';

const POOL = 384;
const TRACER_POOL = 12;
const FLASH_POOL = 8;

export class ParticleSystem {
  constructor(scene) {
    this.scene = scene;
    this.geom = new THREE.BoxGeometry(0.18, 0.18, 0.18);
    this.bubbleGeom = new THREE.SphereGeometry(0.08, 6, 6);
    this.mat = new THREE.MeshLambertMaterial({ vertexColors: false, color: 0xffffff });
    this.bubbleMat = new THREE.MeshBasicMaterial({ color: 0x88ccff, transparent: true, opacity: 0.7 });

    this.pool = [];
    for (let i = 0; i < POOL; i++) {
      const isBubble = (i >= 256);
      const m = new THREE.Mesh(isBubble ? this.bubbleGeom : this.geom, isBubble ? this.bubbleMat.clone() : this.mat.clone());
      m.visible = false;
      scene.add(m);
      this.pool.push({
        mesh: m,
        active: false,
        isBubble: isBubble,
        vel: new THREE.Vector3(),
        life: 0,
        max: 0,
      });
    }

    // Gun tracers + muzzle flashes (Arcade mode). Previously a shot only
    // produced a tiny particle burst, and only on an actual hit - a miss
    // (the overwhelming majority of shots) had zero visual at all, which
    // read as "shooting doesn't do anything". These fire on every shot
    // regardless of outcome, for both the shooter's own view and anyone
    // else's (see main.js's onGunTracer, fed by the server's broadcast of
    // every shot fired).
    this.tracerPool = [];
    for (let i = 0; i < TRACER_POOL; i++) {
      const geom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      const mat = new THREE.LineBasicMaterial({ color: 0xfff5c0, transparent: true, opacity: 0.9, depthTest: false });
      const line = new THREE.Line(geom, mat);
      line.visible = false;
      line.frustumCulled = false;
      line.renderOrder = 10;
      scene.add(line);
      this.tracerPool.push({ line, active: false, life: 0, max: 0.1 });
    }

    this.flashPool = [];
    for (let i = 0; i < FLASH_POOL; i++) {
      const mat = new THREE.SpriteMaterial({ color: 0xffe066, transparent: true, opacity: 1, depthTest: false });
      const sprite = new THREE.Sprite(mat);
      sprite.scale.set(0.4, 0.4, 0.4);
      sprite.visible = false;
      sprite.renderOrder = 11;
      scene.add(sprite);
      this.flashPool.push({ sprite, active: false, life: 0, max: 0.05 });
    }
  }

  tracer(start, end, color = 0xfff5c0) {
    for (const t of this.tracerPool) {
      if (t.active) continue;
      t.active = true;
      t.line.visible = true;
      t.line.material.color.setHex(color);
      t.line.material.opacity = 0.9;
      const pos = t.line.geometry.attributes.position;
      pos.setXYZ(0, start.x, start.y, start.z);
      pos.setXYZ(1, end.x, end.y, end.z);
      pos.needsUpdate = true;
      t.line.geometry.computeBoundingSphere();
      t.life = 0;
      return;
    }
  }

  muzzleFlash(pos, color = 0xffe066) {
    for (const f of this.flashPool) {
      if (f.active) continue;
      f.active = true;
      f.sprite.visible = true;
      f.sprite.position.copy(pos);
      f.sprite.material.color.setHex(color);
      f.sprite.material.opacity = 1;
      f.life = 0;
      return;
    }
  }

  burst(pos, color, count = 12) {
    let placed = 0;
    for (let i = 0; i < this.pool.length && placed < count; i++) {
      const p = this.pool[i];
      if (p.active || p.isBubble) continue;
      p.active = true;
      p.mesh.visible = true;
      p.mesh.position.copy(pos);
      p.mesh.position.x += (Math.random() - 0.5) * 0.5;
      p.mesh.position.y += (Math.random() - 0.5) * 0.5;
      p.mesh.position.z += (Math.random() - 0.5) * 0.5;
      p.mesh.material.color.setHex(color);
      p.vel.set(
        (Math.random() - 0.5) * 6,
        2 + Math.random() * 4,
        (Math.random() - 0.5) * 6
      );
      p.life = 0;
      p.max = 0.6 + Math.random() * 0.4;
      placed++;
    }
  }

  spawnBubbles(pos, count = 6) {
    let placed = 0;
    for (let i = 0; i < this.pool.length && placed < count; i++) {
      const p = this.pool[i];
      if (p.active || !p.isBubble) continue;
      p.active = true;
      p.mesh.visible = true;
      p.mesh.position.copy(pos);
      p.mesh.position.x += (Math.random() - 0.5) * 1.2;
      p.mesh.position.y += (Math.random() - 0.5) * 0.8;
      p.mesh.position.z += (Math.random() - 0.5) * 1.2;
      p.vel.set(
        (Math.random() - 0.5) * 0.5,
        1.5 + Math.random() * 1.5,
        (Math.random() - 0.5) * 0.5
      );
      p.life = 0;
      p.max = 1.0 + Math.random() * 1.5;
      placed++;
    }
  }

  update(dt) {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.max) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }

      if (p.isBubble) {
        // Floating bubbles drift upward
        p.mesh.position.x += p.vel.x * dt + Math.sin(p.life * 4) * 0.01;
        p.mesh.position.y += p.vel.y * dt;
        p.mesh.position.z += p.vel.z * dt;
        const t = p.life / p.max;
        p.mesh.material.opacity = Math.max(0, (1 - t) * 0.7);
      } else {
        p.vel.y += -22 * dt;
        p.mesh.position.x += p.vel.x * dt;
        p.mesh.position.y += p.vel.y * dt;
        p.mesh.position.z += p.vel.z * dt;
        const t = 1 - p.life / p.max;
        p.mesh.scale.setScalar(0.4 + t * 0.6);
      }
    }

    for (const t of this.tracerPool) {
      if (!t.active) continue;
      t.life += dt;
      if (t.life >= t.max) { t.active = false; t.line.visible = false; continue; }
      t.line.material.opacity = 0.9 * (1 - t.life / t.max);
    }

    for (const f of this.flashPool) {
      if (!f.active) continue;
      f.life += dt;
      if (f.life >= f.max) { f.active = false; f.sprite.visible = false; continue; }
      f.sprite.material.opacity = 1 - f.life / f.max;
    }
  }
}
