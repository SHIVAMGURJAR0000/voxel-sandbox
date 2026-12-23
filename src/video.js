// The camera records what the player sees; a powered TV plays it back. Both
// stay on this computer: nothing is uploaded and nothing outside the game is
// used. Clips are held in memory, so they are gone when the page is closed.
import * as THREE from 'three';
import { BLOCK, getBlock } from './blocks.js';
import { TV_WIDTH, TV_HEIGHT, tvScreen } from './tvScreen.js';

const FPS = 10;
const MAX_SECONDS = 20;

export class Video {
  constructor(game) {
    this.game = game;
    this.recording = null; // { frames, clock } while the camera runs
    this.clip = [];
    this.show = null;      // { mesh, texture, context, cells, frame, clock }
  }

  toggleRecording() {
    if (this.recording) { this.stopRecording(); return; }
    this.recording = { frames: [], clock: 1 / FPS };
    this.game.creation.say(`Recording (up to ${MAX_SECONDS} s). Right-click the camera again to stop.`);
  }

  stopRecording() {
    this.clip = this.recording.frames;
    this.recording = null;
    this.game.creation.say(`Recorded ${(this.clip.length / FPS).toFixed(1)} s. Right-click a powered TV to watch.`);
  }

  /** Call right after the frame is drawn, while the canvas still holds it. */
  capture(dt, source) {
    const rec = this.recording;
    if (!rec) return;
    rec.clock += dt;
    if (rec.clock < 1 / FPS) return;
    rec.clock %= 1 / FPS;
    const frame = document.createElement('canvas');
    frame.width = TV_WIDTH; frame.height = TV_HEIGHT;
    // The middle of the view, cut to the screen's shape.
    const h = Math.min(source.height, source.width * TV_HEIGHT / TV_WIDTH);
    const w = h * TV_WIDTH / TV_HEIGHT;
    frame.getContext('2d').drawImage(source, (source.width - w) / 2, (source.height - h) / 2, w, h, 0, 0, TV_WIDTH, TV_HEIGHT);
    rec.frames.push(frame);
    if (rec.frames.length >= FPS * MAX_SECONDS) this.stopRecording();
  }

  /** Right click on a TV: start the clip on it, or switch it off again. */
  use(target) {
    const { x, y, z, prevX, prevY, prevZ } = target;
    if (this.show?.cells.some(([a, b, c]) => a === x && b === y && c === z)) { this.stop(); return; }
    const say = (text) => this.game.creation.say(text);
    if (getBlock(this.game.world.getBlockAt(x, y, z))?.id !== BLOCK.TV_ON.id) { say('The TV has no power. Put a running generator or a power cable beside it.'); return; }
    if (!this.clip.length) { say('No recording yet. Craft a camera and record something first.'); return; }
    this.stop();
    // The side that was clicked is the screen (the side toward the player for top or bottom).
    let nx = prevX - x, nz = prevZ - z;
    if (Math.abs(nx) + Math.abs(nz) !== 1) {
      const dx = this.game.player.position.x - (x + 0.5), dz = this.game.player.position.z - (z + 0.5);
      [nx, nz] = Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz) || 1];
    }
    const isTv = (a, b, c) => !!getBlock(this.game.world.getBlockAt(a, b, c))?.device && getBlock(this.game.world.getBlockAt(a, b, c)).device.type === 'tv';
    const screen = tvScreen(isTv, [x, y, z], [nx, nz]);

    const canvas = document.createElement('canvas');
    canvas.width = TV_WIDTH; canvas.height = TV_HEIGHT;
    const context = canvas.getContext('2d');
    context.drawImage(this.clip[0], 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    // Trim the picture to the screen's shape instead of stretching it.
    const fit = (screen.width / screen.height) / (TV_WIDTH / TV_HEIGHT);
    texture.repeat.set(Math.min(1, fit), Math.min(1, 1 / fit));
    texture.offset.set((1 - texture.repeat.x) / 2, (1 - texture.repeat.y) / 2);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(screen.width, screen.height),
      new THREE.MeshBasicMaterial({ map: texture, toneMapped: false, fog: false }),
    );
    mesh.position.set(...screen.centre);
    mesh.rotation.y = Math.atan2(nx, nz);
    this.game.scene.add(mesh);
    this.show = { mesh, texture, context, cells: screen.cells, frame: 0, clock: 0 };
  }

  update(dt) {
    const show = this.show;
    if (!show) return;
    // A broken or unpowered TV goes dark.
    if (show.cells.some(([x, y, z]) => getBlock(this.game.world.getBlockAt(x, y, z))?.device?.type !== 'tv')
      || this.game.world.getBlockAt(...show.cells[0]) !== BLOCK.TV_ON.id) { this.stop(); return; }
    show.clock += dt;
    if (show.clock < 1 / FPS) return;
    show.clock %= 1 / FPS;
    show.frame = (show.frame + 1) % this.clip.length;
    show.context.drawImage(this.clip[show.frame], 0, 0);
    show.texture.needsUpdate = true;
  }

  stop() {
    if (!this.show) return;
    const { mesh, texture } = this.show;
    this.game.scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    texture.dispose();
    this.show = null;
  }
}
