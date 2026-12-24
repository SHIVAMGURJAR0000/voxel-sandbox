import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { World, CHUNK_SIZE, getAtlasTexture, getTileIndex, getTileCanvas, ARENA_BX, ARENA_BZ, TILE, GrassOverlay, TAJ_SITE, TAJ_CHUNKS, VILLAGE_TARGETS, VILLAGE_SEED } from './world.js';
import { Player } from './player.js';
import { BLOCK, getBlock, getBlockColor, isSolid, isWater, selectionBoxes, VILLAGER_PROFESSIONS } from './blocks.js';
import { DayNight } from './sky.js';
import { MobManager } from './mobs.js';
import { ParticleSystem } from './particles.js';
import { audio } from './audio.js';
import { ItemManager } from './items.js';
import { clearSight } from './raycast.js';
import { Inventory, Furnace } from './inventory.js';
import { storage } from './storage.js';
import { AIAgent } from './aiAgent.js';
import { NetClient } from './net.js';
import { RemotePlayer } from './remotePlayer.js';
import { buildAvatar, poseAvatar, buildFirstPersonArm, holdInFirstPerson, disposeModel, DEFAULT_SHIRT } from './avatar.js';
import { Guide } from './guide.js';
import { Compass } from './compass.js';
import { Sounds } from './sounds.js';
import { perfRecord, PERF_ENABLED } from './perf.js';
import { Creation } from './creation.js';
import { Video } from './video.js';
import { Vehicles } from './vehicles.js';
import { Rain } from './rain.js';
import { Fishing } from './fishing.js';
import { WorldMap } from './worldMap.js';
import { VIEW_DISTANCE } from './chunkConsts.js';

// Built before the game starts. The rest of VIEW_DISTANCE fills in while playing.
const SWING_S = 0.3; // one swing of the arm
const START_DISTANCE = 6;
// Milliseconds a frame that may go into making far chunks.
const CHUNK_BUDGET_MS = 8;
// Fog must be fully opaque by the time a chunk is streamed in/out (at
// VIEW_DISTANCE * CHUNK_SIZE, see generateInitialChunks/updateStreamedChunks)
// or terrain visibly "pops"/materializes through a translucent haze instead
// of emerging from solid fog. Previously fog only reached ~45% opacity at
// that boundary. Starting the fade further back also makes it a gradual
// atmospheric fade instead of an abrupt wall.
const FOG_NEAR = (VIEW_DISTANCE - 2) * CHUNK_SIZE;
const FOG_FAR = VIEW_DISTANCE * CHUNK_SIZE;
// What F switches to: a thinner haze, still closed before the edge of the loaded world.
const FOG_NEAR_CLEAR = (VIEW_DISTANCE - 0.75) * CHUNK_SIZE;

// Fog by distance along the ground. three.js measures straight ahead only, which
// leaves the sides of a wide screen clear right up to where the world stops.
THREE.ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  vFogDepth = length((mvPosition.xyz * mat3(viewMatrix)).xz);
#endif
`;

// Below this, villagers refuse to trade with you (see
// renderVillagerTradeModal) - attacking one costs REPUTATION_HIT_PER_ATTACK.
const REPUTATION_TRADE_THRESHOLD = -3;
const REPUTATION_HIT_PER_ATTACK = -1;

// Chunk-coordinate bounds of the arcade arena, padded a bit past its 48-
// block footprint. Client-side chunks aren't persisted anywhere (unlike
// player block edits) - a chunk that gets unloaded and later reloaded is
// regenerated from pure terrain noise, silently losing any custom
// structure placed in it. The Taj Mahal never hits this because it sits
// inside normal view distance of the survival spawn, but the arena is
// deliberately 3000+ blocks away specifically so it can't collide with the
// survival world - which means updateStreamedChunks()'s normal distance-
// based unload would immediately discard it the moment the player wasn't
// standing in it. These bounds are excluded from that unload pass entirely.
const ARENA_CHUNK_MIN_CX = Math.floor((ARENA_BX - 2) / CHUNK_SIZE);
const ARENA_CHUNK_MAX_CX = Math.floor((ARENA_BX + 50) / CHUNK_SIZE);
const ARENA_CHUNK_MIN_CZ = Math.floor((ARENA_BZ - 2) / CHUNK_SIZE);
const ARENA_CHUNK_MAX_CZ = Math.floor((ARENA_BZ + 50) / CHUNK_SIZE);

// player.lastDamageCause is either a fixed keyword (environmental death),
// a mob's display name (combat death, see Mob.update's hostile-attack
// branch and main.js's onMobAttackPlayer), or another player's username
// (PvP, see onPlayerAttackedBy) - anything else is treated as "killed by
// that named thing/player". No article ("Slain by Wraith" not "a Wraith")
// so the same phrasing reads correctly for both a mob species and a name.
function deathMessage(cause) {
  if (!cause) return 'Struck down.';
  if (cause === 'drown') return 'You drowned.';
  if (cause === 'fall') return 'You fell to your death.';
  if (cause === 'void') return 'You fell into the void.';
  if (cause === 'explosion') return 'You were blown up.';
  return `Slain by ${cause}.`;
}

class Game {
  constructor() {
    window.gameAudio = audio;

    this.scene = new THREE.Scene();
    // scene.background is left unset here - DayNight (constructed below)
    // owns it via a real gradient sky dome instead of a flat color; see
    // sky.js's SkyDome.
    this.scene.fog = new THREE.Fog(0x87b9ff, FOG_NEAR, FOG_FAR);
    this.fogEnabled = true;

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // ACES Filmic (film-style highlight rolloff + a punchier midtone contrast
    // curve than the flat linear/Reinhard default) is what makes bloom read
    // as "bright sun glare" instead of "washed-out white blob" - matches the
    // dramatic, slightly warm contrast of a real-world screenshot far better
    // than an unmapped HDR buffer.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    // Real-time sun shadows (see sky.js DayNight for the shadow camera setup)
    // are the single biggest lever for making the voxel world read as solid
    // and grounded instead of flat/toy-like - trees casting shadows onto the
    // ground under them is what was mainly "missing" for a more real look.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.appendChild(this.renderer.domElement);

    // Post-processing: bloom is what actually sells "bright sun/sky glare" -
    // without it, the sun disc and any sky highlight are just flat-colored
    // shapes no matter how bright their raw color value is. The threshold
    // (0.86) is tuned so only genuinely bright things (the sun, sky glow
    // near it) bloom - ordinary daylit terrain and foliage should NOT glow.
    // OutputPass is last so tone mapping + sRGB conversion happen once, after
    // bloom has been composited in linear space (matches three.js's own
    // postprocessing examples for correct color).
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.35, 0.9
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.dayNight = new DayNight(this.scene, this.renderer);

    this.world = new World(this.scene);
    if (PERF_ENABLED && window.__perf) window.__perf.world = this.world; // for console debugging with ?perf
    this.grassOverlay = new GrassOverlay(this.scene, this.world);
    this.player = new Player(this.camera, this.world);
    this.loadSensitivity();

    this.mobs = new MobManager(this.scene, this.world);
    this.particles = new ParticleSystem(this.scene);
    this.items = new ItemManager(this.scene, this.world);
    this.mobs.itemManager = this.items; // lets a killed mob drop loot via ItemManager
    this.inventory = new Inventory();
    this.furnace = new Furnace();
    this.aiAgent = new AIAgent(this.scene, this.world, this.particles);
    this._attackCooldown = 0;
    this._gunCooldown = 0;

    // Arcade: a separate, always-multiplayer PvP gun-fight mode selected on
    // the start screen (see setupUI's mode buttons) rather than a setting
    // within the main survival game. `arenaInfo` is filled in by start()
    // once the arena is built (same deterministic-build pattern as the Taj
    // Mahal), and read by respawnInArcade()/beginPlay() for spawn points.
    this.arcadeMode = false;
    this.arenaInfo = null;
    this._selectedMode = 'survival';
    this._lastArcadeKillerId = null;

    this.gameMode = 'survival';

    // Villager reputation: a single global counter (not per-village like
    // some games - simpler, and there's no per-village identity tracked
    // anywhere else in this codebase either). Starts neutral; attacking any
    // villager lowers it (see handleMeleeAttack), and villagers refuse to
    // trade with you below REPUTATION_TRADE_THRESHOLD (see
    // renderVillagerTradeModal). Persisted alongside health/hunger.
    this.villagerReputation = 0;
    this._activeTradeVillager = null;

    // First-person held block + outline + break overlay
    this.viewMode = 0; // on foot: 0 first person, 1 from behind, 2 from the front (V)
    this.outline = this._buildOutline();
    this.breakOverlay = this._buildBreakOverlay();
    this._tmpDir = new THREE.Vector3();
    this._tmpRight = new THREE.Vector3();

    this.input = { keys: new Set() };
    this.selectedSlot = 0;
    this.breakProgress = 0;
    this.breakingBlock = null;
    this._mouseDown = null;
    this._lastPlayerChunk = [Infinity, Infinity];
    this._totalTime = 0;

    // Multiplayer state. `pendingEdits` mirrors storage.js's shape
    // ("cx,cz" -> Map("lx,y,lz", blockId)) but holds the *server's* diff
    // log instead of localStorage's - kept separate so a multiplayer
    // session never touches the player's solo save.
    this.multiplayer = false;
    this.net = null;
    this.remotePlayers = new Map(); // id -> RemotePlayer
    this.remoteUsernames = new Map(); // id -> username, for avatars not yet created
    this.remoteSkins = new Map(); // id -> skin colour (hub players), same purpose
    this.pendingEdits = new Map();
    this._netSendTimer = 0;

    this.lastTime = performance.now();
    this.frameCount = 0;
    this.fpsLastUpdate = this.lastTime;
    this.currentFps = 0;

    // Load persisted world edits
    storage.loadWorldEdits();

    this.setupInput();
    this.setupUI();
    this.setupInventoryUI();
    this.creation = new Creation(this);
    this.vehicles = new Vehicles(this);
    this.guide = new Guide(this);
    this.compass = new Compass(this);
    this.sounds = new Sounds(this);
    this.video = new Video(this);
    this.rain = new Rain(this.scene);
    this.fishing = new Fishing(this);
    this.worldMap = new WorldMap(this);
    this.emote = null;       // { kind: 1 wave | 2 dance, t }
    this._photo = false;     // take the picture on the next frame
    this.items.onPickup = () => this.updateHotbarUI();
  }

  _buildOutline() {
    const g = new THREE.BoxGeometry(1.002, 1.002, 1.002);
    const e = new THREE.EdgesGeometry(g);
    const m = new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.7 });
    const line = new THREE.LineSegments(e, m);
    line.visible = false;
    this.scene.add(line);
    return line;
  }

  _buildBreakOverlay() {
    const overlay = new THREE.Group();
    const g = new THREE.PlaneGeometry(1.001, 1.001);
    const faceDefs = [
      { pos: [0, 0.501, 0], rot: [-Math.PI / 2, 0, 0] },
      { pos: [0, -0.501, 0], rot: [Math.PI / 2, 0, 0] },
      { pos: [0, 0, 0.501], rot: [0, 0, 0] },
      { pos: [0, 0, -0.501], rot: [0, Math.PI, 0] },
      { pos: [0.501, 0, 0], rot: [0, Math.PI / 2, 0] },
      { pos: [-0.501, 0, 0], rot: [0, -Math.PI / 2, 0] },
    ];
    for (const f of faceDefs) {
      const m = new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const plane = new THREE.Mesh(g, m);
      plane.position.set(...f.pos);
      plane.rotation.set(...f.rot);
      overlay.add(plane);
    }
    overlay.visible = false;
    this.scene.add(overlay);
    return overlay;
  }

  async start() {
    const loadingEl = document.getElementById('loading');
    const loadingText = document.getElementById('loadingText');

    await this.generateInitialChunks();

    if (loadingText) loadingText.textContent = 'Building Taj Mahal...';
    await new Promise(r => setTimeout(r, 50));

    const tajCX = Math.floor(80 / CHUNK_SIZE);
    const tajCZ = Math.floor(80 / CHUNK_SIZE);
    for (let dx = -1; dx <= 2; dx++) {
      for (let dz = -1; dz <= 2; dz++) {
        this.world.ensureChunk(tajCX + dx, tajCZ + dz);
      }
    }

    this.world.buildTajMahal(...TAJ_SITE);
    if (loadingText) loadingText.textContent = 'Building Taj Mahal... Done!';

    // Arcade arena: built the same way for every client regardless of
    // which mode they end up choosing (matches the Taj Mahal above) so the
    // structure always exists deterministically at ARENA_BX/BZ - if only
    // arcade-selecting clients built it, a survival player who somehow
    // wandered out to those coordinates would see missing geometry.
    this.arenaInfo = this.world.buildArcadeArena(ARENA_BX, ARENA_BZ);

    // Villages: a handful of deterministic sites spread around spawn (built
    // the same way as Taj Mahal/the Arcade arena above - every client
    // generates the identical layout since findVillageSite + buildVillage
    // are both pure functions of world noise + a fixed seed, no randomness
    // that could desync between clients).
    if (loadingText) loadingText.textContent = 'Building villages...';
    await new Promise(r => setTimeout(r, 50));
    this.villages = VILLAGE_TARGETS.map(([tx, tz], i) => {
      const site = this.world.findVillageSite(tx, tz);
      const v = this.world.buildVillage(site.x, site.z, VILLAGE_SEED + i);
      // Same problem/fix as ARENA_CHUNK_MIN_CX above: villages sit far
      // outside the survival spawn's view distance, so without this they'd
      // be unloaded-and-regenerated (losing the whole structure) the moment
      // the player wasn't standing in them.
      v.chunkBounds = {
        minCX: Math.floor((v.bx - 2) / CHUNK_SIZE),
        maxCX: Math.floor((v.bx + v.size + 2) / CHUNK_SIZE),
        minCZ: Math.floor((v.bz - 2) / CHUNK_SIZE),
        maxCZ: Math.floor((v.bz + v.size + 2) / CHUNK_SIZE),
      };
      return v;
    });

    // Populate each village with one villager per house, standing at its
    // doorstep - a random profession per villager (see VILLAGER_PROFESSIONS
    // in blocks.js) so a village has a mix of who you can trade with.
    const professionKeys = Object.keys(VILLAGER_PROFESSIONS);
    for (const v of this.villages) {
      for (const house of v.houses) {
        const profession = professionKeys[Math.floor(Math.random() * professionKeys.length)];
        this.mobs.spawnVillager(house.doorX + 0.5, house.baseY + 1, house.doorZ + 0.5, profession);
      }
    }

    // Apply storage edits to loaded chunks
    for (const [key, chunk] of this.world.chunks) {
      this.applyKnownEditsToChunk(chunk);
      chunk.dirty = true;
      this.world.requestChunkBuild(chunk);
    }

    while (this.world.hasPendingBuilds()) {
      this.world.processBuildQueue(12);
      await new Promise(r => setTimeout(r, 0));
    }
    await new Promise(r => setTimeout(r, 200));

    loadingEl.classList.add('hidden');
    document.getElementById('startScreen').style.display = 'flex';

    // Restore saved player state if present
    const savedState = storage.loadPlayerState();
    if (savedState && savedState.pos) {
      this.player.position.set(savedState.pos.x, savedState.pos.y, savedState.pos.z);
      this.player.yaw = savedState.yaw || 0;
      this.player.pitch = savedState.pitch || 0;
      this.player.health = savedState.health || 20;
      this.player.hunger = savedState.hunger ?? 20;
      this.gameMode = savedState.gameMode || 'survival';
      this.inventory.deserialize(savedState.inventory);
      this.villagerReputation = savedState.villagerReputation || 0;
    } else {
      const start = this.world.findSpawn();
      this.player.position.set(start.x, start.y + 2, start.z);
      this.player.velocity.set(0, 0, 0);
      this.player.yaw = 0.1; // towards the Taj Mahal
      this.player.pitch = 0.18;
    }
    // Both branches above set position directly rather than through
    // spawn()/respawn() (which already do this) - without it, lastY stays
    // at its constructor default (50) and fallDistance stays 0, so the very
    // first frame of gravity computes fallDistance += (50 - realSpawnY),
    // a bogus ~20+ block "fall" that kills the player instantly on every
    // single load, saved-state or not. This was the actual cause of the
    // "You fell to your death" seen immediately on start - not a loading/
    // performance issue.
    this.player.lastY = this.player.position.y;
    this.player.fallDistance = 0;

    this.mobs.spawnNear(this.player.position, 10);
    this.restoreDogs();
    this.updateHotbarUI();
    this.lastTime = performance.now();
    this.loop();

    // Tell the screens in front of the game (src/hub/screens.js) it can start now.
    window.__gameReady = true;
    document.dispatchEvent(new Event('game:ready'));
  }

  async generateInitialChunks() {
    const [pcx, pcz] = this.world.worldToChunk(80, 80);
    const chunks = [];
    for (let dx = -START_DISTANCE; dx <= START_DISTANCE; dx++) {
      for (let dz = -START_DISTANCE; dz <= START_DISTANCE; dz++) {
        chunks.push([pcx + dx, pcz + dz]);
      }
    }
    const total = chunks.length;
    let done = 0;
    for (const [cx, cz] of chunks) {
      const chunk = this.world.ensureChunk(cx, cz);
      this.applyKnownEditsToChunk(chunk);
      this.world.requestChunkBuild(chunk);
    }
    const loadingText = document.getElementById('loadingText');
    while (this.world.hasPendingBuilds()) {
      this.world.processBuildQueue(12);
      done = Math.max(0, total - this.world.pendingBuildCount());
      if (loadingText) {
        loadingText.textContent = `Generating world... ${Math.round((done / total) * 100)}%`;
      }
      await new Promise(r => setTimeout(r, 0));
    }
    if (loadingText) loadingText.textContent = '✓ Generating world... Done!';
    await new Promise(r => setTimeout(r, 200));
  }

  setupInput() {
    const codeKey = (e) => e.code;

    document.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      this.input.keys.add(codeKey(e));

      if (e.key >= '1' && e.key <= '9') {
        this.selectedSlot = parseInt(e.key, 10) - 1;
        this.inventory.selectedSlot = this.selectedSlot;
        this.updateHotbarUI();
      }
      if (this.creation.chest && (e.code === 'KeyE' || e.code === 'Escape')) {
        this.creation.closeChest();
        return;
      }
      if (e.code === 'Escape' && this.inventory.isOpen) {
        this.toggleInventory();
        return;
      }
      if (e.code === 'KeyE') {
        this.toggleInventory();
      }
      if (e.code === 'KeyK') {
        this.toggleAiModal();
      }
      if (e.code === 'KeyR' && !this.vehicles.active) this.player.toggleFly();
      if (e.code === 'KeyV') { if (this.vehicles.active) this.vehicles.toggleView(); else this.cycleView(); }
      if (e.code === 'KeyH') this.showHelp();
      if (e.code === 'KeyM') this.toggleChat();
      if (e.code === 'KeyG') this.guide.toggle();
      // F3 (or P, where the browser keeps F3 for itself): position, FPS, target.
      if (e.code === 'F3' || e.code === 'KeyP') {
        e.preventDefault();
        document.getElementById('hud').classList.toggle('debug');
      }
      if (e.code === 'KeyF') this.toggleFog();
      if (e.code === 'KeyT') this.dayNight.t = 0.49;
      if (this._playing && !e.ctrlKey && !e.metaKey) {
        if (e.code === 'KeyN') this.worldMap.toggle();
        if (e.code === 'KeyY') this.creation.toggleRain();
        if (e.code === 'KeyZ') this.startEmote(1);
        if (e.code === 'KeyX') this.startEmote(2);
        if (e.code === 'KeyO') this._photo = true;
      }
      if (e.code === 'Enter' || e.code === 'NumpadEnter') this.openChatInput();
      if (e.code === 'BracketLeft') this.adjustSensitivity(-0.15);
      if (e.code === 'BracketRight') this.adjustSensitivity(0.15);
      if (e.code === 'Escape') {
        this.togglePauseMenu();
      }
    });

    document.addEventListener('keyup', (e) => {
      this.input.keys.delete(codeKey(e));
    });

    // Chat input has its own listener (not the document-level one above,
    // which deliberately ignores INPUT elements so typing doesn't trigger
    // WASD/hotbar/etc bindings).
    const chatInput = document.getElementById('chatInput');
    if (chatInput) {
      chatInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.code === 'Enter' || e.code === 'NumpadEnter') this.sendChatFromInput();
        else if (e.code === 'Escape') this.closeChatInput();
      });
    }

    this._usePointerLock = true;
    // Previously the no-pointer-lock fallback path computed rotation from
    // the cursor's ABSOLUTE position relative to screen center
    // (`clientX - innerWidth/2`) rather than movement since the last
    // event, then applied it with `-=` every single mousemove - so holding
    // the cursor anywhere off-center kept subtracting from yaw on every
    // event, not just while actively moving it. That's not "mouse look",
    // it's runaway spinning tied to cursor position. `movementX/Y` is
    // populated on ordinary mousemove events too (not just under pointer
    // lock), so there's no reason for the two paths to use different math.
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement || this._mouseLookActive) {
        this.player.setRotation(e.movementX, e.movementY);
      }
    });

    // The browser can release pointer lock at any time for reasons that
    // have nothing to do with our own UI code (alt-tab, clicking outside
    // the window/tab, any OS focus change) - not just an explicit Escape
    // press, which the pause-menu binding already handles. Without this
    // listener that left mouse-look and mining silently dead - neither
    // document.pointerLockElement nor _mouseLookActive would be true - with
    // no visual change at all (HUD still fully rendered, no pause menu),
    // which reads exactly like "the mouse/sensitivity just stopped
    // working" rather than what it actually was. Surface it as the pause
    // menu (skipped if one of our own modals already caused the loss and
    // is already showing its own UI) so there's always an obvious, clickable
    // way back into mouse control.
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement) return;
      const isHidden = (id) => document.getElementById(id)?.classList.contains('hidden') ?? true;
      const startScreenShown = document.getElementById('startScreen')?.style.display !== 'none';
      if (startScreenShown || !isHidden('inventoryModal') || !isHidden('aiModal') ||
          !isHidden('chestModal') || !isHidden('signModal') || !isHidden('furnaceModal') || !isHidden('villagerModal') ||
          !isHidden('pauseMenu') || !isHidden('deathScreen')) {
        return; // one of our own flows already caused this and owns the UI
      }
      document.getElementById('pauseMenu')?.classList.remove('hidden');
      this.syncSensitivitySlider();
    });

    document.addEventListener('mousedown', (e) => {
      audio.ensureContext();
      if (!document.pointerLockElement && !this._mouseLookActive) return;
      this._mouseDown = { button: e.button };
      this._swingLeft = SWING_S;
    });

    document.addEventListener('mouseup', (e) => {
      if (!document.pointerLockElement && !this._mouseLookActive) return;
      this._mouseDown = null;
      this.breakProgress = 0;
      this.breakingBlock = null;
      this.breakOverlay.visible = false;
    });

    document.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.composer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  loadSensitivity() {
    let saved = null;
    try { saved = localStorage.getItem('voxel_mouseSensitivity'); } catch (e) {}
    const value = saved !== null ? parseFloat(saved) : this.player.mouseSensitivity;
    this.player.setSensitivity(value);
  }

  saveSensitivity() {
    try { localStorage.setItem('voxel_mouseSensitivity', String(this.player.mouseSensitivity)); }
    catch (e) {}
  }

  adjustSensitivity(deltaFraction) {
    const range = this.player.maxSensitivity - this.player.minSensitivity;
    this.player.setSensitivity(this.player.mouseSensitivity + range * deltaFraction * 0.25);
    this.saveSensitivity();
    this.syncSensitivitySlider();
  }

  // Keeps the start-screen slider and the in-game pause-menu slider (added
  // so sensitivity can be fixed without leaving the game) both in sync with
  // whichever one the player actually moved, or with [ / ] key adjustments.
  syncSensitivitySlider() {
    const { minSensitivity, maxSensitivity, mouseSensitivity } = this.player;
    const pct = Math.round(((mouseSensitivity - minSensitivity) / (maxSensitivity - minSensitivity)) * 100);
    for (const [sliderId, valueId] of [
      ['sensitivitySlider', 'sensitivityValue'],
      ['sensitivitySliderPause', 'sensitivityValuePause'],
    ]) {
      const slider = document.getElementById(sliderId);
      if (slider) slider.value = String(pct);
      const valueEl = document.getElementById(valueId);
      if (valueEl) valueEl.textContent = `${pct}%`;
    }
  }

  toggleFog() {
    this.fogEnabled = !this.fogEnabled; // the loop picks the distances
  }

  markAroundDirty(wx, wz) {
    const [cx, cz] = this.world.worldToChunk(wx, wz);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const c = this.world.getChunk(cx + dx, cz + dz);
        if (c) {
          c.dirty = true;
          this.world.requestChunkBuild(c);
        }
      }
    }
  }

  // Applies whichever edit log this session cares about to a freshly
  // (re)loaded chunk: the player's local save when playing solo, or the
  // server's shared diff log when in multiplayer.
  applyKnownEditsToChunk(chunk) {
    if (!this.multiplayer) {
      // Keep the chunk as it was made: a room joined next must not show what
      // was built in solo play.
      if (storage.modifiedBlocks.has(`${chunk.cx},${chunk.cz}`)) chunk.beforeSolo ||= chunk.blocks.slice();
      storage.applyEditsToChunk(chunk);
      return;
    }
    const edits = this.pendingEdits.get(`${chunk.cx},${chunk.cz}`);
    if (!edits) return;
    for (const [bKey, blockId] of edits.entries()) {
      const [lx, y, lz] = bKey.split(',').map(Number);
      chunk.setBlock(lx, y, lz, blockId);
    }
  }

  // Merge the server's full diff log (received once, on join) into pendingEdits.
  mergePendingEdits(editsObj) {
    for (const cKey in editsObj) {
      if (!this.pendingEdits.has(cKey)) this.pendingEdits.set(cKey, new Map());
      const map = this.pendingEdits.get(cKey);
      for (const bKey in editsObj[cKey]) map.set(bKey, editsObj[cKey][bKey]);
    }
  }

  recordPendingEdit(wx, wy, wz, blockId) {
    const [cx, cz] = this.world.worldToChunk(wx, wz);
    const lx = ((wx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const lz = ((wz % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    const cKey = `${cx},${cz}`;
    if (!this.pendingEdits.has(cKey)) this.pendingEdits.set(cKey, new Map());
    this.pendingEdits.get(cKey).set(`${lx},${wy},${lz}`, blockId);
  }

  // Chunks already loaded before a multiplayer connection completes (the
  // initial view-distance load happens before the player can even choose
  // "Join Server") need the server's edits applied retroactively.
  applyPendingEditsToLoadedChunks() {
    for (const [, chunk] of this.world.chunks) {
      const edits = this.pendingEdits.get(`${chunk.cx},${chunk.cz}`);
      const solo = chunk.beforeSolo;
      if (solo) { // take the solo world's blocks out again
        chunk.blocks.set(solo);
        chunk.beforeSolo = null;
        chunk._emits = undefined;
      }
      if (!edits && !solo) continue;
      for (const [bKey, blockId] of edits?.entries() || []) {
        const [lx, y, lz] = bKey.split(',').map(Number);
        chunk.setBlock(lx, y, lz, blockId);
      }
      chunk.dirty = true;
      this.world.requestChunkBuild(chunk);
    }
  }

  // Single seam every local block edit (break/place) goes through - mirrors
  // how storage.saveBlockEdit + world.setBlockAt were always paired before
  // multiplayer existed, just branching on where persistence now lives.
  /** True when somebody put this block here: it is a saved edit, not terrain. */
  wasPlaced(x, y, z, id) {
    const [cx, cz] = this.world.worldToChunk(x, z);
    const edits = (this.multiplayer ? this.pendingEdits : storage.modifiedBlocks).get(`${cx},${cz}`);
    const local = (v) => ((v % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
    return edits?.get(`${local(x)},${y},${local(z)}`) === id;
  }

  persistBlockEdit(wx, wy, wz, blockId) {
    if (this.multiplayer && this.net) {
      this.net.sendBlockChange(wx, wy, wz, blockId);
    } else {
      storage.saveBlockEdit(wx, wy, wz, blockId);
    }
  }

  // Applies a block change relayed by the server (from any player,
  // including our own echoed edits). Only touches already-loaded chunks
  // immediately; edits to not-yet-streamed chunks are cached in
  // pendingEdits and applied when that chunk is generated.
  applyRemoteBlockChange(wx, wy, wz, blockId) {
    this.recordPendingEdit(wx, wy, wz, blockId);
    const [cx, cz] = this.world.worldToChunk(wx, wz);
    if (!this.world.getChunk(cx, cz)) return;
    const prevId = this.world.getBlockAt(wx, wy, wz);
    if (prevId === blockId) return;
    this.world.setBlockAt(wx, wy, wz, blockId);
    this.markAroundDirty(wx, wz);

    const pos = new THREE.Vector3(wx + 0.5, wy + 0.5, wz + 0.5);
    if (blockId === BLOCK.AIR.id) {
      audio.playBlockBreak(getBlock(prevId)?.name || 'Stone');
      this.particles.burst(pos, getBlockColor(prevId, 'top'), 14);
    } else {
      audio.playBlockPlace(getBlock(blockId)?.name || 'Stone');
    }
  }

  setMpStatus(text, isError = false) {
    const el = document.getElementById('mpStatus');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('mp-error', isError);
  }

  updatePlayersOnlineHud() {
    const row = document.getElementById('mpPlayersRow');
    const countEl = document.getElementById('playersOnline');
    if (!row || !countEl) return;
    if (this.multiplayer) {
      row.classList.remove('hidden');
      countEl.textContent = this.remotePlayers.size + 1;
    } else {
      row.classList.add('hidden');
    }
  }

  async connectMultiplayer(url, username, mode = 'survival', ticket = null) {
    // Defense in depth alongside beginPlay's _playing guard: if this ever
    // gets called while a previous connection is still live, close it
    // first rather than silently orphaning it - an open-but-abandoned
    // WebSocket stays registered as a live "player" on the server forever
    // (nothing ever tells the server it's gone), which is exactly how
    // stray connections turn into ghost duplicate players.
    if (this.net) { this.net.disconnect(); this.net = null; }

    this.net = new NetClient({
      url,
      username,
      mode,
      ticket,
      onKicked: (msg) => document.dispatchEvent(new CustomEvent('hub:kicked', { detail: msg })),
      onPlayerJoin: (msg) => {
        this.remoteUsernames.set(msg.id, msg.username);
        if (msg.skin) this.remoteSkins.set(msg.id, msg.skin);
        this.updatePlayersOnlineHud();
      },
      onPlayerLeave: (msg) => {
        const rp = this.remotePlayers.get(msg.id);
        if (rp) { rp.dispose(); this.remotePlayers.delete(msg.id); }
        this.remoteUsernames.delete(msg.id);
        this.remoteSkins.delete(msg.id);
        this.updatePlayersOnlineHud();
      },
      onPlayerUpdate: (msg) => {
        let rp = this.remotePlayers.get(msg.id);
        if (!rp) {
          const name = this.remoteUsernames.get(msg.id) || `Player ${msg.id}`;
          rp = new RemotePlayer(this.scene, msg.id, name, msg.x, msg.y, msg.z, msg.yaw, this.remoteSkins.get(msg.id) || null);
          this.remotePlayers.set(msg.id, rp);
          this.updatePlayersOnlineHud();
        } else {
          rp.setTarget(msg.x, msg.y, msg.z, msg.yaw);
        }
        rp.setRide(msg.ride, msg.paint);
        rp.setAction(msg.pitch, msg.held, msg.swing, msg.emote);
      },
      onBlockChange: (msg) => this.applyRemoteBlockChange(msg.x, msg.y, msg.z, msg.blockId),
      onChat: (msg) => this.addNetworkChatMessage(msg.username, msg.text),
      onDisconnect: () => {
        this.setMpStatus('Disconnected from the server.', true);
        // Lost a hub room mid-game: the screens in front of the game take it from here.
        if (this.multiplayer && this._hubSession) document.dispatchEvent(new Event('hub:disconnected'));
      },
      onError: () => {},
      onMobSpawn: (msg) => this.mobs.netSpawn(msg.id, msg.mobType, msg.x, msg.y, msg.z, msg.yaw, msg.baby),
      onMobsUpdate: (msg) => {
        for (const m of msg.mobs || []) this.mobs.netUpdate(m.id, m.x, m.y, m.z, m.yaw);
      },
      onMobDespawn: (msg) => this.mobs.netDespawn(msg.id),
      onMobHurt: (msg) => this.mobs.netHurt(msg.id),
      onMobAttackPlayer: (msg) => {
        this.player.takeDamage(msg.damage || 2, msg.mobName || null);
        this.player.velocity.x += msg.knockX || 0;
        this.player.velocity.z += msg.knockZ || 0;
        this.player.velocity.y = Math.max(this.player.velocity.y, 3);
      },
      onLootDrop: (msg) => this.items.spawnDrop(msg.itemId, new THREE.Vector3(msg.x, msg.y, msg.z)),
      onTimeSync: (msg) => this.dayNight.setTime(msg.t),
      onPlayerAttackedBy: (msg) => {
        this.player.takeDamage(msg.damage || 2, msg.attackerName || 'another player');
        this.player.velocity.x += msg.knockX || 0;
        this.player.velocity.z += msg.knockZ || 0;
        this.player.velocity.y = Math.max(this.player.velocity.y, 3);
      },
      onGunHitYou: (msg) => {
        // Recorded so updateDamageFeedback() can report who got the kill
        // once isDead actually flips true - takeDamage()'s `cause` only
        // carries a display name, not an id the server can attribute a
        // scoreboard kill to.
        this._lastArcadeKillerId = msg.attackerId;
        this.player.takeDamage(msg.damage || 5, msg.attackerName || 'an enemy');
      },
      onArcadeKillFeed: (msg) => {
        this.addArcadeKillFeedLine(msg.killerName, msg.victimName);
        this.renderArcadeScoreboard(msg.scoreboard);
      },
      onArcadeScoreboard: (msg) => this.renderArcadeScoreboard(msg.scoreboard),
      onMessage: (msg) => this.creation.onMessage(msg),
      onGunTracer: (msg) => {
        const origin = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
        const dir = new THREE.Vector3(msg.dx, msg.dy, msg.dz);
        const flashPos = origin.clone().addScaledVector(dir, 0.4);
        const end = origin.clone().addScaledVector(dir, msg.range || 40);
        this.particles.muzzleFlash(flashPos, 0xffaa66);
        this.particles.tracer(flashPos, end, 0xffaa66);
      },
    });

    const welcome = await this.net.connect();
    this.multiplayer = true;
    for (const p of welcome.players || []) {
      this.remoteUsernames.set(p.id, p.username);
      if (p.skin) this.remoteSkins.set(p.id, p.skin);
    }
    this.mergePendingEdits(welcome.edits || {});
    this.applyPendingEditsToLoadedChunks();
    // Server owns the shared animal population once multiplayer is active -
    // drop any locally-spawned decorative mobs and seed from its snapshot,
    // then let onMobSpawn/onMobsUpdate/onMobDespawn keep it in sync.
    this.mobs.setNetworked(true);
    for (const m of welcome.mobs || []) {
      this.mobs.netSpawn(m.id, m.mobType, m.x, m.y, m.z, m.yaw, m.baby);
      if (m.tamed) this.mobs.netMobs.get(m.id)?.setTame(m.mine, m.sitting);
    }
    this.creation.onWelcome(welcome);
    if (typeof welcome.t === 'number') this.dayNight.setTime(welcome.t);
    if (mode === 'arcade') {
      if (welcome.arena) this.arenaInfo = welcome.arena;
      this.renderArcadeScoreboard(welcome.arcadeScoreboard || []);
    } else if (welcome.spawnPos) {
      // The server remembered this username's last position (Postgres-
      // backed - see server/index.js's player_profiles) - previously every
      // survival multiplayer join started fresh at world.findSpawn() no
      // matter how many times you'd played before, unlike a real
      // dedicated game server that logs you back in where you left.
      const s = welcome.spawnPos;
      this.player.position.set(s.x, s.y, s.z);
      this.player.yaw = s.yaw || 0;
      this.player.pitch = s.pitch || 0;
      this.player.velocity.set(0, 0, 0);
    }
    this.updatePlayersOnlineHud();
    return welcome;
  }

  // Your dogs are where you left them; with none yet, a wild one waits nearby.
  restoreDogs() {
    const saved = storage.getPets();
    for (const d of saved) this.mobs.spawnDog(d.x, d.y, d.z, true, d.sitting);
    if (saved.length) return;
    const p = this.player.position;
    this.mobs.spawnDog(p.x + 3, p.y + 1, p.z - 5);
  }

  startEmote(kind) {
    if (this.vehicles.active || this.player.isDead) return;
    this.emote = this.emote?.kind === kind ? null : { kind, t: 0 };
  }

  // What the canvas shows right now, saved as a picture file.
  takePhoto() {
    this._photo = false;
    const link = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    link.download = `voxel-photo-${stamp}.png`;
    link.href = this.renderer.domElement.toDataURL('image/png');
    link.click();
    audio.playShutter();
    const flash = document.getElementById('photoFlash');
    flash?.classList.remove('flash');
    void flash?.offsetWidth; // restart the animation
    flash?.classList.add('flash');
    this.creation.say('Photo saved to your downloads.');
  }

  async beginPlay() {
    // beginPlay is wired to the renderer canvas's own 'click' listener (see
    // setupUI) as a "click anywhere to start" convenience for the start
    // screen - but that canvas IS the game's own canvas, so every ordinary
    // gameplay click (mining, melee, firing a gun) also fires it. The old
    // guard against re-entry (`if (document.pointerLockElement) return`)
    // sat at the very end of this function, AFTER the multiplayer-connect
    // and Arcade-respawn logic below - so every single shot fired in
    // Arcade also opened a brand new WebSocket connection without ever
    // closing the previous one (server saw a new "player" join on every
    // click) and re-ran respawnInArcade(), yanking the shooter back to a
    // random spawn with a reset inventory right after their shot landed -
    // which is exactly what made both "duplicate players" and "shooting
    // does nothing" show up together. This must be the very first thing
    // beginPlay does, not a check buried after the side effects it's
    // supposed to prevent.
    if (this._playing) return;
    this._playing = true;
    this.showHelp();

    const startScreen = document.getElementById('startScreen');
    // Set by the hub screens (src/hub/screens.js) with a single-use join ticket.
    const hubJoin = this._hubJoin || null;
    this._hubJoin = null;
    const failHub = (message) => {
      if (hubJoin) document.dispatchEvent(new CustomEvent('hub:play-failed', { detail: { message } }));
    };
    // Everything below used to run unguarded - if ANY of it threw (audio
    // init, a multiplayer hiccup not already caught below, anything), this
    // async function would abort silently with _playing stuck at true
    // forever. Since the very first line of beginPlay() returns early
    // whenever _playing is already true, that one failure permanently
    // blocked every future click on Start - exactly "click start but it
    // never starts", with no error visible unless you had devtools open.
    try {
      audio.init();

      const mode = (hubJoin ? hubJoin.mode : this._selectedMode) === 'arcade' ? 'arcade' : 'survival';
      this.arcadeMode = mode === 'arcade';

      const mpToggle = document.getElementById('mpModeToggle');
      // Arcade is inherently multiplayer (it's PvP) - it connects regardless
      // of the "Join a multiplayer server" checkbox state, which the mode
      // buttons also force-check for clarity (see setupUI).
      if (hubJoin || this.arcadeMode || (mpToggle && mpToggle.checked)) {
        const url = hubJoin ? hubJoin.wsUrl : ((document.getElementById('mpServerUrl')?.value || '').trim() || 'ws://localhost:8081');
        const username = hubJoin ? hubJoin.username : ((document.getElementById('mpUsername')?.value || '').trim() || 'Player');
        this.setMpStatus('Connecting to server...');
        try {
          await this.connectMultiplayer(url, username, mode, hubJoin ? hubJoin.ticket : null);
          this.setMpStatus('');
        } catch (err) {
          failHub(err.message);
          const hint = this.arcadeMode ? 'Arcade needs a running multiplayer server.' : 'Check the address, or uncheck this to play solo.';
          this.setMpStatus(`Could not connect: ${err.message}. ${hint}`, true);
          this._playing = false; // let the player fix the address and click Start again
          return;
        }
      }

      if (this.arcadeMode) {
        this.respawnInArcade();
        document.getElementById('arcadeKillFeed')?.classList.remove('hidden');
        document.getElementById('arcadeScoreboard')?.classList.remove('hidden');
      }

      // Always hide the start screen once we get here - it used to return
      // early (leaving the screen up, looking exactly like a hung "Start"
      // click) whenever pointer lock happened to already be held; now
      // pointer lock is just a best-effort enhancement attempted after,
      // with requestPointerLock's own rejection already handled below.
      startScreen.style.display = 'none';
      if (hubJoin) {
        this._hubSession = hubJoin;
        document.getElementById('leaveRoomBtn')?.classList.remove('hidden');
        document.dispatchEvent(new Event('hub:started'));
      }
      if (!document.pointerLockElement) {
        const p = this.renderer.domElement.requestPointerLock();
        if (p && typeof p.catch === 'function') p.catch(() => {
          this._mouseLookActive = true;
        });
      }
    } catch (err) {
      console.error('beginPlay failed:', err);
      failHub(err.message);
      startScreen.style.display = 'flex';
      this._playing = false;
    }
  }

  // Fresh loadout + a random arena spawn point every time - called both to
  // enter Arcade mode and every time an arcade player respawns after being
  // eliminated (see updateDamageFeedback's arcade branch). Unlike survival
  // respawn() this never touches world.findSpawn() - that would send an
  // eliminated player back to the ordinary overworld spawn, not the arena.
  respawnInArcade() {
    const spawns = this.arenaInfo?.spawns || [];
    const s = spawns.length ? spawns[Math.floor(Math.random() * spawns.length)] : { x: ARENA_BX + 24, z: ARENA_BZ + 24 };
    const floorY = this.arenaInfo?.floorY ?? 20;
    this.player.respawn({ x: s.x + 0.5, y: floorY + 1, z: s.z + 0.5 });
    this._deathScreenShown = false;

    this.inventory.slots = new Array(this.inventory.slots.length).fill(null);
    this.inventory.slots[0] = { id: BLOCK.PISTOL.id, count: 1 };
    this.inventory.slots[1] = { id: BLOCK.RIFLE.id, count: 1 };
    this.selectedSlot = 0;
    this.inventory.selectedSlot = 0;
    this.inventory.equippedArmor = null;
    this.updateHotbarUI();
  }

  addArcadeKillFeedLine(killerName, victimName) {
    const feed = document.getElementById('arcadeKillFeed');
    if (!feed) return;
    const line = document.createElement('div');
    line.className = 'kill-feed-line';
    if (killerName) {
      const k = document.createElement('span'); k.className = 'killer'; k.textContent = killerName;
      const v = document.createElement('span'); v.className = 'victim'; v.textContent = victimName;
      line.append(k, ' eliminated ', v);
    } else {
      const v = document.createElement('span'); v.className = 'victim'; v.textContent = victimName;
      line.append(v, ' died.');
    }
    feed.appendChild(line);
    setTimeout(() => line.remove(), 5000);
    while (feed.children.length > 5) feed.firstChild.remove();
  }

  renderArcadeScoreboard(rows) {
    const el = document.getElementById('arcadeScoreboardRows');
    if (!el || !Array.isArray(rows)) return;
    el.innerHTML = '';
    for (const row of rows) {
      const div = document.createElement('div');
      div.className = 'scoreboard-row' + (this.net && row.id === this.net.id ? ' is-me' : '');
      const name = document.createElement('span'); name.textContent = row.username;
      const score = document.createElement('span'); score.textContent = `${row.kills}/${row.deaths}`;
      div.append(name, score);
      el.appendChild(div);
    }
  }

  toggleInventory(isCraftingTable = false) {
    const invModal = document.getElementById('inventoryModal');
    if (!invModal) return;

    this.inventory.isOpen = !this.inventory.isOpen;
    this.inventory.isCraftingTableOpen = isCraftingTable;

    if (this.inventory.isOpen) {
      invModal.classList.remove('hidden');
      document.exitPointerLock();
      this.renderInventoryModal();
    } else {
      this.inventory.stowLooseItems();
      this.updateHotbarUI();
      this.creation.syncInventory();
      invModal.classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    }
  }

  toggleFurnaceModal() {
    const modal = document.getElementById('furnaceModal');
    if (!modal) return;
    const isHidden = modal.classList.contains('hidden');
    if (isHidden) {
      modal.classList.remove('hidden');
      document.exitPointerLock();
      this.renderFurnaceModal();
    } else {
      modal.classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    }
  }

  renderFurnaceModal() {
    const f = this.furnace;
    const paint = (elId, item) => {
      const el = document.getElementById(elId);
      if (!el) return;
      el.innerHTML = '';
      if (!item) return;
      const b = getBlock(item.id);
      const icon = document.createElement('div');
      icon.className = 'block-icon';
      const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
      this._paintHotbarIcon(icon, tileName, b);
      el.appendChild(icon);
      if (item.count > 1) {
        const cnt = document.createElement('span');
        cnt.className = 'item-count';
        cnt.textContent = item.count;
        icon.appendChild(cnt);
      }
    };
    paint('furnaceInputSlot', f.inputSlot);
    paint('furnaceFuelSlot', f.fuelSlot);
    paint('furnaceOutputSlot', f.outputSlot);
    const flame = document.getElementById('furnaceFlame');
    if (flame) flame.style.height = `${Math.round(f.burnFraction * 100)}%`;
    const arrow = document.getElementById('furnaceProgressFill');
    if (arrow) arrow.style.width = `${Math.round(f.smeltFraction * 100)}%`;
  }

  // Swaps the held cursor item with whatever's in the given furnace slot -
  // `filter` rejects drops that don't belong there (only smeltable items in
  // the input slot, only valid fuel in the fuel slot; the output slot only
  // ever gives, never accepts).
  _furnaceSlotClick(slotName, filter) {
    const held = this.inventory.heldItem;
    if (held && filter && !filter(held.id)) return;
    const current = this.furnace[slotName];
    this.furnace[slotName] = held;
    this.inventory.heldItem = current;
    this.renderFurnaceModal();
  }

  toggleVillagerTradeModal(villager = null) {
    const modal = document.getElementById('villagerModal');
    if (!modal) return;
    const isHidden = modal.classList.contains('hidden');
    if (isHidden && villager) {
      this._activeTradeVillager = villager;
      modal.classList.remove('hidden');
      document.exitPointerLock();
      this.renderVillagerTradeModal();
    } else {
      this._activeTradeVillager = null;
      modal.classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    }
  }

  renderVillagerTradeModal() {
    const villager = this._activeTradeVillager;
    const modal = document.getElementById('villagerModal');
    if (!villager || !modal) return;
    // The villager could have died (or wandered off and been despawned)
    // while the trade window was open - close instead of trading with a
    // mob that no longer exists.
    if (villager.dead) { this.toggleVillagerTradeModal(); return; }

    const profession = VILLAGER_PROFESSIONS[villager.profession];
    document.getElementById('villagerTradeName').textContent = profession ? profession.name : 'Villager';

    const distrustful = this.villagerReputation < REPUTATION_TRADE_THRESHOLD;
    const noteEl = document.getElementById('villagerTradeNote');
    if (noteEl) {
      noteEl.textContent = distrustful ? "This villager doesn't trust you and refuses to trade." : '';
      noteEl.classList.toggle('hidden', !distrustful);
    }

    const rowsEl = document.getElementById('villagerTradeRows');
    if (!rowsEl) return;
    rowsEl.innerHTML = '';
    if (!profession) return;

    const paintIcon = (item) => {
      const b = getBlock(item.id);
      const icon = document.createElement('div');
      icon.className = 'block-icon';
      const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
      this._paintHotbarIcon(icon, tileName, b);
      const cnt = document.createElement('span');
      cnt.className = 'item-count';
      cnt.textContent = item.count;
      icon.appendChild(cnt);
      return icon;
    };

    for (const trade of profession.trades) {
      const row = document.createElement('div');
      row.className = 'trade-row';

      const giveSlot = document.createElement('div');
      giveSlot.className = 'item-slot';
      giveSlot.appendChild(paintIcon(trade.give));
      row.appendChild(giveSlot);

      const arrow = document.createElement('div');
      arrow.className = 'trade-arrow';
      arrow.textContent = '➔';
      row.appendChild(arrow);

      const getSlot = document.createElement('div');
      getSlot.className = 'item-slot result-slot';
      getSlot.appendChild(paintIcon(trade.get));
      row.appendChild(getSlot);

      const btn = document.createElement('button');
      btn.className = 'trade-btn';
      const canAfford = this.inventory.countItem(trade.give.id) >= trade.give.count;
      btn.disabled = distrustful || !canAfford;
      btn.textContent = 'Trade';
      btn.addEventListener('click', () => {
        if (!this.inventory.removeItemById(trade.give.id, trade.give.count)) return;
        this.inventory.addItem(trade.get.id, trade.get.count);
        this.updateHotbarUI();
        this.renderVillagerTradeModal();
      });
      row.appendChild(btn);

      rowsEl.appendChild(row);
    }
  }

  togglePauseMenu() {
    const pauseMenu = document.getElementById('pauseMenu');
    if (!pauseMenu) return;
    const isVisible = !pauseMenu.classList.contains('hidden');
    if (isVisible) {
      pauseMenu.classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    } else {
      pauseMenu.classList.remove('hidden');
      document.exitPointerLock();
      this.syncSensitivitySlider();
    }
  }

  toggleAiModal() {
    const aiModal = document.getElementById('aiModal');
    if (!aiModal) return;
    const isVisible = !aiModal.classList.contains('hidden');
    if (isVisible) {
      aiModal.classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    } else {
      aiModal.classList.remove('hidden');
      document.exitPointerLock();
      const keyInput = document.getElementById('aiApiKeyInput');
      if (keyInput) keyInput.value = localStorage.getItem('voxel_gemini_api_key') || '';
      const input = document.getElementById('aiPromptInput');
      if (input) setTimeout(() => input.focus(), 100);
    }
  }

  addChatMessage(sender, text, type = 'agent') {
    const chatLog = document.getElementById('aiChatLog');
    if (!chatLog) return;
    const msgEl = document.createElement('div');
    msgEl.className = `chat-msg ${type}`;
    msgEl.innerHTML = `<b>${sender}:</b> ${text}`;
    this._showMessage(chatLog, msgEl);
  }

  // Separate from addChatMessage(): sender/text here come from OTHER
  // PLAYERS over the network, so they're untrusted - built with
  // textContent instead of innerHTML to avoid XSS from a malicious
  // username/message (e.g. someone naming themselves "<img onerror=...>").
  addNetworkChatMessage(sender, text) {
    const chatLog = document.getElementById('aiChatLog');
    if (!chatLog) return;
    const msgEl = document.createElement('div');
    msgEl.className = 'chat-msg user';
    const b = document.createElement('b');
    b.textContent = `${sender}: `;
    msgEl.appendChild(b);
    msgEl.appendChild(document.createTextNode(text));
    this._showMessage(chatLog, msgEl);
  }

  _showMessage(chatLog, msgEl) {
    chatLog.appendChild(msgEl);
    while (chatLog.childElementCount > 30) chatLog.firstElementChild.remove();
    setTimeout(() => msgEl.classList.add('old'), 6000);
    const panel = document.getElementById('aiChatLogContainer');
    if (panel.classList.contains('open')) chatLog.scrollTop = chatLog.scrollHeight;
    else if (panel.classList.contains('collapsed')) this._setUnread((this._unread || 0) + 1);
  }

  _setUnread(n) {
    this._unread = n;
    const badge = document.getElementById('chatUnread');
    if (badge) badge.textContent = n ? String(n) : '';
  }

  // Collapsed, only the small button stays; the choice is remembered.
  setChatCollapsed(collapsed) {
    document.getElementById('aiChatLogContainer').classList.toggle('collapsed', collapsed);
    document.getElementById('chatArrow').textContent = collapsed ? '▸' : '▾';
    localStorage.setItem('voxel_chat_collapsed', collapsed ? '1' : '');
    this._setUnread(0);
  }

  toggleChat() {
    this.setChatCollapsed(!document.getElementById('aiChatLogContainer').classList.contains('collapsed'));
  }

  // The controls list is for the first few seconds; H brings it back.
  showHelp(seconds = 10) {
    const help = document.getElementById('help');
    if (!help) return;
    help.classList.remove('old');
    clearTimeout(this._helpTimer);
    this._helpTimer = setTimeout(() => help.classList.add('old'), seconds * 1000);
  }

  openChatInput() {
    const input = document.getElementById('chatInput');
    if (!input) return;
    input.classList.remove('hidden');
    document.getElementById('aiChatLogContainer')?.classList.add('open');
    const log = document.getElementById('aiChatLog');
    if (log) log.scrollTop = log.scrollHeight;
    this._setUnread(0);
    input.value = '';
    input.focus();
  }

  closeChatInput() {
    const input = document.getElementById('chatInput');
    if (!input) return;
    input.classList.add('hidden');
    document.getElementById('aiChatLogContainer')?.classList.remove('open');
    input.blur();
  }

  sendChatFromInput() {
    const input = document.getElementById('chatInput');
    if (!input) return;
    const text = input.value.trim();
    if (text) {
      if (this.multiplayer && this.net) {
        this.net.sendChat(text);
      } else {
        this.addNetworkChatMessage('You', text); // no server - just echo locally
      }
    }
    this.closeChatInput();
  }

  async runAiTask(customPrompt = null) {
    const input = document.getElementById('aiPromptInput');
    const prompt = customPrompt || (input ? input.value : '');
    if (!prompt) return;

    const keyInput = document.getElementById('aiApiKeyInput');
    const apiKey = keyInput ? keyInput.value.trim() : '';
    if (apiKey) {
      localStorage.setItem('voxel_gemini_api_key', apiKey);
    }

    const aiModal = document.getElementById('aiModal');
    if (aiModal) aiModal.classList.add('hidden');
    this.renderer.domElement.requestPointerLock();

    this.addChatMessage('You', prompt, 'user');

    const statusBar = document.getElementById('aiStatusBar');
    const statusText = document.getElementById('aiStatusText');
    if (statusBar) statusBar.classList.remove('hidden');
    if (statusText) statusText.textContent = `🤖 AI Agent: Analyzing request "${prompt}"...`;

    this.aiAgent.onStartCallback = (name, x, y, z, totalSteps) => {
      this.addChatMessage(
        'Foreman AI 🤖',
        `Understood! Building <b>${name}</b> at X: ${x}, Y: ${y}, Z: ${z} (${totalSteps} blocks).`,
        'agent'
      );
    };

    this.aiAgent.onProgressCallback = (name, pct) => {
      if (statusBar) statusBar.classList.remove('hidden');
      if (statusText) statusText.textContent = `🤖 ${name}: ${pct}% complete`;
      if (pct === 50) {
        this.addChatMessage('Foreman AI 🤖', `Progress 50%: Building structure framework...`, 'agent');
      }
    };

    this.aiAgent.onCompleteCallback = (name, loc) => {
      if (statusText) statusText.textContent = `✓ 🤖 ${name}: Complete!`;
      this.addChatMessage(
        'Foreman AI 🤖',
        `✅ Finished <b>${name}</b> at X: ${loc?.x || 0}, Y: ${loc?.y || 0}, Z: ${loc?.z || 0}!`,
        'success'
      );
      setTimeout(() => {
        if (statusBar) statusBar.classList.add('hidden');
      }, 3000);
    };

    await this.aiAgent.processCommandAsync(prompt, this.player.position, apiKey);
  }

  setupUI() {
    this.updateHotbarUI();
    this.syncSensitivitySlider();
    this.setChatCollapsed(!!localStorage.getItem('voxel_chat_collapsed'));
    document.getElementById('chatToggle')?.addEventListener('click', (e) => { e.stopPropagation(); this.toggleChat(); });

    const closeAiBtn = document.getElementById('closeAiModalBtn');
    if (closeAiBtn) {
      closeAiBtn.addEventListener('click', () => this.toggleAiModal());
    }

    const runAiBtn = document.getElementById('runAiBtn');
    if (runAiBtn) {
      runAiBtn.addEventListener('click', () => this.runAiTask());
    }

    const aiInput = document.getElementById('aiPromptInput');
    if (aiInput) {
      aiInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.runAiTask();
      });
    }

    document.querySelectorAll('.ai-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        const cmd = e.target.getAttribute('data-cmd');
        this.runAiTask(cmd);
      });
    });

    const cancelAiBtn = document.getElementById('cancelAiBtn');
    if (cancelAiBtn) {
      cancelAiBtn.addEventListener('click', () => {
        this.aiAgent.cancelTask();
        const statusBar = document.getElementById('aiStatusBar');
        if (statusBar) statusBar.classList.add('hidden');
      });
    }

    const onSensitivitySliderInput = (e) => {
      e.stopPropagation();
      const pct = parseFloat(e.target.value) / 100;
      const { minSensitivity, maxSensitivity } = this.player;
      this.player.setSensitivity(minSensitivity + pct * (maxSensitivity - minSensitivity));
      this.saveSensitivity();
      this.syncSensitivitySlider(); // mirror the other slider + update the % readouts
    };
    document.getElementById('sensitivitySlider')?.addEventListener('input', onSensitivitySliderInput);
    document.getElementById('sensitivitySliderPause')?.addEventListener('input', onSensitivitySliderInput);

    const startBtn = document.getElementById('startBtn');
    const loadingEl = document.getElementById('loading');

    const mpToggle = document.getElementById('mpModeToggle');
    const mpFields = document.getElementById('mpFields');
    if (mpToggle && mpFields) {
      mpToggle.addEventListener('change', () => {
        mpFields.classList.toggle('hidden', !mpToggle.checked);
      });
    }

    // Game mode selection (Survival vs Arcade). Arcade is inherently
    // multiplayer - selecting it force-checks and locks the "join a
    // server" checkbox rather than adding a second, redundant way to
    // configure the same thing.
    const modeButtons = [document.getElementById('modeSurvivalBtn'), document.getElementById('modeArcadeBtn')];
    const arcadeHint = document.getElementById('arcadeHint');
    for (const btn of modeButtons) {
      if (!btn) continue;
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        this._selectedMode = mode;
        for (const b of modeButtons) b?.classList.toggle('active', b === btn);
        const isArcade = mode === 'arcade';
        arcadeHint?.classList.toggle('hidden', !isArcade);
        if (mpToggle) {
          if (isArcade) {
            mpToggle.checked = true;
            mpToggle.disabled = true;
            mpFields?.classList.remove('hidden');
          } else {
            mpToggle.disabled = false;
            mpFields?.classList.toggle('hidden', !mpToggle.checked);
          }
        }
      });
    }

    // Things the screens around the game want the player to hear.
    document.addEventListener('game:notice', (e) => { if (this._playing) this.creation.say(e.detail.text); });

    // "Play now" on the first screen goes straight in, past the start screen.
    document.addEventListener('solo:play', () => {
      this._selectedMode = 'survival';
      if (mpToggle) mpToggle.checked = false;
      this.beginPlay();
    });
    document.getElementById('goalHide')?.addEventListener('click', (e) => { e.stopPropagation(); this.guide.toggle(); });

    startBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.beginPlay();
    });

    loadingEl.addEventListener('click', () => {
      this.beginPlay();
    });

    this.renderer.domElement.addEventListener('click', () => {
      // Mid-game without the mouse (the browser refuses to re-lock it after
      // Esc), clicks would be ignored for good: the click takes it back.
      if (this._playing && !document.pointerLockElement) {
        const p = this.renderer.domElement.requestPointerLock();
        if (p && typeof p.catch === 'function') p.catch(() => { this._mouseLookActive = true; });
        return;
      }
      this.beginPlay();
    });

    // Pause menu buttons
    document.getElementById('resumeBtn').addEventListener('click', () => {
      this.togglePauseMenu();
    });

    // Hub rooms: leaving is a clean restart back to the rooms lobby (the
    // refresh token in localStorage signs the player straight back in).
    document.getElementById('leaveRoomBtn')?.addEventListener('click', () => {
      this.creation.syncInventory();
      this._hubSession = null;
      this.net?.disconnect();
      location.reload();
    });
    document.addEventListener('hub:play', (e) => {
      this._hubJoin = e.detail;
      this.beginPlay();
    });

    document.getElementById('saveWorldBtn').addEventListener('click', () => {
      if (this.multiplayer) {
        this.creation.syncInventory();
        alert('Multiplayer worlds are saved by the server.');
        return;
      }
      this.creation.saveSolo();
      alert('World and Player State Saved Successfully!');
    });

    document.getElementById('resetWorldBtn').addEventListener('click', () => {
      if (confirm('Are you sure you want to reset all world edits and inventory?')) {
        this._noAutosave = true;
        storage.resetWorld();
        window.location.reload();
      }
    });

    document.getElementById('toggleGameModeBtn').addEventListener('click', (e) => {
      this.gameMode = this.gameMode === 'survival' ? 'creative' : 'survival';
      e.target.textContent = this.gameMode.toUpperCase();
      this.player.flying = (this.gameMode === 'creative');
    });

    document.getElementById('sfxVolumeSlider').addEventListener('input', (e) => {
      audio.setSfxVolume(parseFloat(e.target.value) / 100);
    });

    document.getElementById('musicVolumeSlider').addEventListener('input', (e) => {
      audio.setMusicVolume(parseFloat(e.target.value) / 100);
    });

    document.getElementById('closeInventoryBtn').addEventListener('click', () => {
      this.toggleInventory();
    });

    document.getElementById('respawnBtn').addEventListener('click', () => {
      this.creation.respawn();
      document.getElementById('deathScreen').classList.add('hidden');
      this.renderer.domElement.requestPointerLock();
    });
  }

  setupInventoryUI() {
    // Inventory modal interaction handlers
    const render = () => this.renderInventoryModal();

    document.getElementById('craftResultSlot').addEventListener('click', (e) => {
      if (e.shiftKey) this.creation.craftAll(); else this.inventory.takeCraftingResult();
      render();
      this.updateHotbarUI();
    });

    // Furnace modal interaction handlers
    document.getElementById('closeFurnaceBtn')?.addEventListener('click', () => {
      this.toggleFurnaceModal();
    });
    document.getElementById('furnaceInputSlot')?.addEventListener('click', () => {
      this._furnaceSlotClick('inputSlot', (id) => this.furnace._recipeFor(id) !== null);
    });
    document.getElementById('furnaceFuelSlot')?.addEventListener('click', () => {
      this._furnaceSlotClick('fuelSlot', (id) => this.furnace.isValidFuel(id));
    });
    document.getElementById('furnaceOutputSlot')?.addEventListener('click', () => {
      // Output only ever gives - taking it just adds to the held stack
      // (or picks it up outright if the cursor is empty).
      const out = this.furnace.outputSlot;
      if (!out) return;
      const held = this.inventory.heldItem;
      if (held && held.id === out.id) {
        held.count += out.count;
        this.furnace.outputSlot = null;
      } else if (!held) {
        this.inventory.heldItem = out;
        this.furnace.outputSlot = null;
      }
      this.renderFurnaceModal();
      this.updateHotbarUI();
    });

    // Villager trade modal
    document.getElementById('closeVillagerBtn')?.addEventListener('click', () => {
      this.toggleVillagerTradeModal();
    });
  }

  _paintHotbarIcon(div, tileName, blockDef = null) {
    if (blockDef?.icon) tileName = blockDef.icon;
    const atlas = getAtlasTexture();
    if (!atlas || !atlas.image) {
      div.style.background = blockDef ? `#${(blockDef.color||0x888888).toString(16)}` : '#888';
      return;
    }
    if (!this._hotbarCache) this._hotbarCache = new Map();
    if (this._hotbarCache.has(tileName)) {
      div.style.backgroundImage = `url(${this._hotbarCache.get(tileName)})`;
      return;
    }
    const src = getTileCanvas();
    if (!src) return;
    const tileSize = TILE, cols = src.width / TILE;
    const idx = getTileIndex(tileName);
    if (idx == null) return;
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, col * tileSize, row * tileSize, tileSize, tileSize, 0, 0, 32, 32);
    const url = canvas.toDataURL();
    this._hotbarCache.set(tileName, url);
    div.style.backgroundImage = `url(${url})`;
  }

  renderInventoryModal() {
    const is3x3 = this.inventory.isCraftingTableOpen;
    document.getElementById('craftingLabel').textContent = is3x3 ? 'Crafting Table (3x3)' : 'Crafting (2x2)';
    
    const craftingGridEl = document.getElementById('craftingGrid');
    craftingGridEl.className = is3x3 ? 'grid-3x3' : 'grid-2x2';
    craftingGridEl.innerHTML = '';

    const grid = is3x3 ? this.inventory.crafting3x3 : this.inventory.crafting2x2;
    grid.forEach((item, i) => {
      const slot = document.createElement('div');
      slot.className = 'item-slot';
      if (item) {
        const b = getBlock(item.id);
        const icon = document.createElement('div');
        icon.className = 'block-icon';
        const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
        this._paintHotbarIcon(icon, tileName, b);
        slot.appendChild(icon);
        if (item.count > 1) {
          const cnt = document.createElement('span');
          cnt.className = 'item-count';
          cnt.textContent = item.count;
          slot.appendChild(cnt);
        }
      }
      this.creation.onSlotClicks(slot, (right) => {
        this.creation.clickSlot(grid, i, right);
        this.inventory.checkCrafting();
        this.renderInventoryModal();
      });
      craftingGridEl.appendChild(slot);
    });

    // Result slot
    const resultSlotEl = document.getElementById('craftResultSlot');
    resultSlotEl.innerHTML = '';
    if (this.inventory.craftResult) {
      const res = this.inventory.craftResult;
      const b = getBlock(res.id);
      const icon = document.createElement('div');
      icon.className = 'block-icon';
      const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
      this._paintHotbarIcon(icon, tileName, b);
      resultSlotEl.appendChild(icon);
      if (res.count > 1) {
        const cnt = document.createElement('span');
        cnt.className = 'item-count';
        cnt.textContent = res.count;
        resultSlotEl.appendChild(cnt);
      }
    }

    // Equipped armor slot - click to unequip back onto the cursor
    const armorSlotEl = document.getElementById('armorSlot');
    if (armorSlotEl) {
      armorSlotEl.innerHTML = '';
      const armor = this.inventory.equippedArmor;
      if (armor) {
        const b = getBlock(armor.id);
        const icon = document.createElement('div');
        icon.className = 'block-icon';
        const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
        this._paintHotbarIcon(icon, tileName, b);
        armorSlotEl.appendChild(icon);
      }
      armorSlotEl.onclick = () => {
        const held = this.inventory.heldItem;
        if (held && !getBlock(held.id)?.isArmor) return;
        const current = this.inventory.equippedArmor;
        this.inventory.equippedArmor = held;
        this.inventory.heldItem = current;
        this.renderInventoryModal();
      };
    }

    // Storage Grid (27 slots)
    const storageGridEl = document.getElementById('storageGrid');
    storageGridEl.innerHTML = '';
    for (let i = 9; i < 36; i++) {
      const item = this.inventory.slots[i];
      const slot = this._createSlotElement(item, i);
      storageGridEl.appendChild(slot);
    }

    // Inv Hotbar Grid (9 slots)
    const invHotbarGridEl = document.getElementById('invHotbarGrid');
    invHotbarGridEl.innerHTML = '';
    for (let i = 0; i < 9; i++) {
      const item = this.inventory.slots[i];
      const slot = this._createSlotElement(item, i);
      invHotbarGridEl.appendChild(slot);
    }
    this.creation.renderBook();
  }

  _createSlotElement(item, index) {
    const slot = document.createElement('div');
    slot.className = 'item-slot' + (index === this.selectedSlot ? ' active' : '');
    if (item) {
      const b = getBlock(item.id);
      const icon = document.createElement('div');
      icon.className = 'block-icon';
      const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
      this._paintHotbarIcon(icon, tileName, b);
      slot.appendChild(icon);
      if (item.count > 1) {
        const cnt = document.createElement('span');
        cnt.className = 'item-count';
        cnt.textContent = item.count;
        slot.appendChild(cnt);
      }
    }
    if (item) slot.title = getBlock(item.id)?.name || '';
    const click = (right, shift = false) => {
      // Shift-click an armor item to equip it instead of just picking it up
      // onto the cursor - the usual shift-click-to-equip.
      const clicked = this.inventory.slots[index];
      if (shift && clicked && getBlock(clicked.id)?.isArmor) this.inventory.equipArmorFromSlot(index);
      else this.creation.clickSlot(this.inventory.slots, index, right);
      this.renderInventoryModal();
      this.updateHotbarUI();
    };
    slot.addEventListener('click', (e) => click(false, e.shiftKey));
    slot.addEventListener('contextmenu', (e) => { e.preventDefault(); click(true); });
    return slot;
  }

  updateHotbarUI() {
    const hotbar = document.getElementById('hotbar');
    if (!hotbar) return;
    hotbar.innerHTML = '';
    for (let i = 0; i < 9; i++) {
      const item = this.inventory.slots[i];
      const slot = document.createElement('div');
      slot.className = 'hotbar-slot' + (i === this.selectedSlot ? ' active' : '');
      if (item) {
        const b = getBlock(item.id);
        const icon = document.createElement('div');
        icon.className = 'block-icon';
        const tileName = (b && b.tiles && (b.tiles.top || b.tiles.side)) || 'stone';
        this._paintHotbarIcon(icon, tileName, b);
        slot.appendChild(icon);
        if (item.count > 1) {
          const cnt = document.createElement('span');
          cnt.className = 'item-count';
          cnt.textContent = item.count;
          slot.appendChild(cnt);
        }
      }
      if (item) slot.title = getBlock(item.id)?.name || '';
      const num = document.createElement('span');
      num.className = 'slot-num';
      num.textContent = i + 1;
      slot.appendChild(num);
      hotbar.appendChild(slot);
    }
    this._showHeldName();
  }

  // Its name appears for a moment when you change what you are holding.
  _showHeldName() {
    const held = this.inventory.slots[this.selectedSlot];
    const now = `${this.selectedSlot}:${held?.id || 0}`;
    const label = document.getElementById('itemName');
    if (!label || now === this._heldShown) return;
    this._heldShown = now;
    label.textContent = held ? getBlock(held.id)?.name || '' : '';
    label.classList.toggle('show', !!label.textContent);
    clearTimeout(this._heldTimer);
    this._heldTimer = setTimeout(() => label.classList.remove('show'), 2000);
  }

  updateStreamedChunks() {
    const [pcx, pcz] = this.world.worldToChunk(this.player.position.x, this.player.position.z);
    // The Taj, villages and arena stay in memory however far away they are. Draw
    // them only within view, or they hang in the sky with nothing around them.
    for (const chunk of this.world.chunks.values()) {
      const rings = Math.max(Math.abs(chunk.cx - pcx), Math.abs(chunk.cz - pcz));
      for (const mesh of [chunk.mesh, chunk.waterMesh, chunk.cutoutMesh]) if (mesh) mesh.visible = rings <= VIEW_DISTANCE;
      // The shadow map reaches about 55 blocks (sky.js): drawing farther chunks
      // into it costs as much as drawing them, for shadows nobody sees.
      for (const mesh of [chunk.mesh, chunk.cutoutMesh]) if (mesh) mesh.castShadow = rings <= 4;
    }
    if (pcx === this._lastPlayerChunk[0] && pcz === this._lastPlayerChunk[1]) {
      this.makeWantedChunks();
      return;
    }
    this._lastPlayerChunk = [pcx, pcz];

    this._wanted = []; // [cx, cz, rings away], farthest first so that pop() takes the nearest
    for (let dx = -VIEW_DISTANCE; dx <= VIEW_DISTANCE; dx++) {
      for (let dz = -VIEW_DISTANCE; dz <= VIEW_DISTANCE; dz++) {
        const cx = pcx + dx, cz = pcz + dz;
        const c = this.world.getChunk(cx, cz);
        if (!c) this._wanted.push([cx, cz, Math.max(Math.abs(dx), Math.abs(dz))]);
        else if (c.dirty) this.world.requestChunkBuild(c); // made elsewhere and never drawn
      }
    }
    this._wanted.sort((a, b) => b[2] - a[2]);
    this.makeWantedChunks();
    const unloadDist = VIEW_DISTANCE + 1;
    for (const [key, chunk] of this.world.chunks) {
      const inArena = chunk.cx >= ARENA_CHUNK_MIN_CX && chunk.cx <= ARENA_CHUNK_MAX_CX &&
                       chunk.cz >= ARENA_CHUNK_MIN_CZ && chunk.cz <= ARENA_CHUNK_MAX_CZ;
      if (inArena) continue; // see ARENA_CHUNK_MIN_CX comment above - never unload the arena
      if (chunk.cx >= TAJ_CHUNKS.minCX && chunk.cx <= TAJ_CHUNKS.maxCX
        && chunk.cz >= TAJ_CHUNKS.minCZ && chunk.cz <= TAJ_CHUNKS.maxCZ) continue; // nor the Taj Mahal
      const inVillage = this.villages && this.villages.some((v) => {
        const b = v.chunkBounds;
        return b && chunk.cx >= b.minCX && chunk.cx <= b.maxCX && chunk.cz >= b.minCZ && chunk.cz <= b.maxCZ;
      });
      if (inVillage) continue;
      if (Math.abs(chunk.cx - pcx) > unloadDist || Math.abs(chunk.cz - pcz) > unloadDist) {
        this.world.unloadChunk(key, chunk);
      }
    }
  }

  // The ground close by is made at once, since the player stands on it. Farther
  // chunks take a few milliseconds a frame, so a long view does not stall the game.
  makeWantedChunks() {
    const start = performance.now();
    let made = 0;
    while (this._wanted?.length) {
      const [cx, cz, rings] = this._wanted[this._wanted.length - 1];
      if (rings > 2 && made && performance.now() - start > CHUNK_BUDGET_MS) return;
      this._wanted.pop();
      if (this.world.getChunk(cx, cz)) continue;
      const chunk = this.world.ensureChunk(cx, cz);
      this.applyKnownEditsToChunk(chunk);
      this.world.requestChunkBuild(chunk);
      // A neighbour drawn before this chunk existed has a wall along the shared
      // edge, which shows through water: draw it again.
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const next = this.world.getChunk(cx + dx, cz + dz);
        if (next?.mesh) { next.dirty = true; this.world.requestChunkBuild(next); }
      }
      made++;
    }
  }

  // Edge-detects health changes/death by comparing to last frame's value -
  // matches how the rest of the HUD already just polls player state every
  // frame instead of the game having any kind of damage-event system.
  updateDamageFeedback() {
    const health = this.player.health;
    if (this._lastHealth == null) this._lastHealth = health;

    if (health < this._lastHealth) {
      const flash = document.getElementById('deathFlash');
      if (flash) {
        flash.classList.remove('fading');
        flash.classList.add('flash');
        clearTimeout(this._flashTimer);
        this._flashTimer = setTimeout(() => {
          flash.classList.remove('flash');
          flash.classList.add('fading');
        }, 80);
      }
    }
    this._lastHealth = health;

    if (this.player.isDead && !this._deathScreenShown) {
      this._deathScreenShown = true;
      if (!this.arcadeMode) this.compass.died();
      this.creation.dropOnDeath();
      if (this.arcadeMode) {
        // Fast-paced deathmatch: report the kill, show a brief non-blocking
        // toast (not the click-through death screen), and auto-respawn -
        // waiting on a manual Respawn click would kill the pace of a match.
        this.net?.sendArcadeDeathReport(this._lastArcadeKillerId);
        this._lastArcadeKillerId = null;
        const toast = document.getElementById('arcadeEliminatedToast');
        if (toast) {
          toast.innerHTML = '';
          const title = document.createElement('div'); title.className = 'title'; title.textContent = 'Eliminated';
          const sub = document.createElement('div'); sub.className = 'sub'; sub.textContent = deathMessage(this.player.lastDamageCause);
          toast.append(title, sub);
          toast.classList.remove('hidden');
        }
        clearTimeout(this._arcadeRespawnTimer);
        this._arcadeRespawnTimer = setTimeout(() => {
          document.getElementById('arcadeEliminatedToast')?.classList.add('hidden');
          this.respawnInArcade();
        }, 2200);
      } else {
        document.exitPointerLock();
        const screen = document.getElementById('deathScreen');
        const causeEl = document.getElementById('deathCause');
        if (causeEl) causeEl.textContent = deathMessage(this.player.lastDamageCause);
        if (screen) screen.classList.remove('hidden');
      }
    } else if (!this.player.isDead && this._deathScreenShown) {
      this._deathScreenShown = false;
    }
  }

  _statBar(id, value, max) {
    const bar = document.getElementById(id);
    const shown = Math.max(0, Math.ceil(value));
    if (bar._shown === shown) return; // touch the page only when it changes
    bar._shown = shown;
    bar.querySelector('i').style.width = `${Math.min(100, (shown / max) * 100)}%`;
    bar.querySelector('.stat-value').textContent = shown;
    bar.classList.toggle('low', shown <= max * 0.3);
  }

  updateHud() {
    this.updateDamageFeedback();
    document.getElementById('fps').textContent = this.currentFps;
    const p = this.player.position;
    document.getElementById('pos').textContent = `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;
    const [cx, cz] = this.world.worldToChunk(p.x, p.z);
    document.getElementById('chunk').textContent = `${cx}, ${cz}`;
    
    const blocksEl = document.getElementById('blocks');
    if (blocksEl) blocksEl.textContent = this.world.chunks.size;

    const gameModeEl = document.getElementById('gameModeText');
    if (gameModeEl) gameModeEl.textContent = this.gameMode.toUpperCase();

    // Health, energy and (under water) air, each as one bar.
    const player = this.player;
    this._statBar('healthBar', player.health, player.maxHealth);
    this._statBar('energyBar', player.hunger, player.maxHunger);
    document.getElementById('airBar').classList.toggle('hidden', !player.isSubmerged);
    if (player.isSubmerged) this._statBar('airBar', player.oxygen, 20);

    // Underwater visual effect
    const waterOverlay = document.getElementById('underwaterOverlay');
    if (waterOverlay) {
      if (this.player.isSubmerged) waterOverlay.classList.add('visible');
      else waterOverlay.classList.remove('visible');
    }

    // Target block info
    const target = this.vehicles.active ? null : this.player.getTargetBlock();
    const targetNameEl = document.getElementById('targetBlockName');
    if (targetNameEl) {
      if (target) {
        const b = getBlock(target.blockId);
        targetNameEl.textContent = b ? b.name : 'Unknown';
      } else {
        targetNameEl.textContent = 'None';
      }
    }
  }

  breakTime(blockId) {
    if (blockId === BLOCK.BEDROCK.id) return Infinity;
    if (isWater(blockId) || blockId === BLOCK.AIR.id) return Infinity;
    if (this.gameMode === 'creative') return 0.05;

    let baseTime = 0.6;
    const b = getBlock(blockId);
    if (b && (b.needsFloor || b.torch || b.crossQuads) && !b.door) return 0.1; // small things pop off
    if (b && b.hardness) baseTime = b.hardness * 0.4;

    // Check currently held item tool speed
    const equipped = this.inventory.getSelectedItem();
    if (equipped) {
      const itemDef = getBlock(equipped.id);
      // Axes and shovels only help with their own material.
      if (itemDef && itemDef.isTool && itemDef.toolSpeed && (!itemDef.mines || b?.material === itemDef.mines)) {
        baseTime /= itemDef.toolSpeed;
      }
    }
    return Math.max(0.08, baseTime);
  }

  loop() {
    requestAnimationFrame(() => this.loop());
    const now = performance.now();
    perfRecord('frame', now - this.lastTime);
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this._totalTime += dt;
    this.frameCount++;

    if (now - this.fpsLastUpdate > 500) {
      this.currentFps = Math.round((this.frameCount * 1000) / (now - this.fpsLastUpdate));
      this.frameCount = 0;
      this.fpsLastUpdate = now;
    }

    // Frozen while dead: the death screen (see updateHud) owns input until
    // Respawn is clicked, so movement/physics just stop rather than letting
    // a "dead" player keep walking/falling under the death screen.
    // Before Play (the menus are up) nothing may fall, drown or attack.
    if (this.vehicles.active) {
      this.player.survival = this.gameMode === 'survival';
      this.vehicles.update(dt);
    } else if (this._playing && !this.player.isDead) {
      this.player.survival = this.gameMode === 'survival';
      this.player.applyInput(this.input, dt);
      this.player.update(dt);
    } else if (!this._playing) {
      this.player.syncCamera();
    }
    this.vehicles.updateParked(dt);
    if (this._playing) { this.guide.update(dt); this.sounds.update(dt); this.compass.update(dt); }
    this.world.update(this._totalTime);
    this.updateStreamedChunks();
    // Measured buildChunkMesh() at ~35-40ms/chunk (16x72x16 with per-vertex
    // AO). At the old budget of 4/frame that's up to ~165ms of synchronous
    // work in a single frame - 10x a 60fps frame budget - every time the
    // player crosses a chunk boundary and a fresh ring of chunks queues up
    // (13-25 chunks at once against VIEW_DISTANCE=6). 1/frame doesn't make
    // any single chunk build free, but it turns a few frames of ~150ms+
    // freezes into ~15-25 frames of one ~35ms hitch each, which is both a
    // smaller worst case per frame and reads as far smoother in practice.
    //
    // Meshing now runs in Web Workers (meshPool.js), so the per-frame number
    // is only how many FINISHED meshes get turned into THREE objects (cheap).
    // If workers are unavailable (or ?nomeshworker), the pool meshes on the
    // main thread and the old 1-per-frame budget still applies.
    this.world.processBuildQueue(this.world.meshInWorkers ? 3 : 1);
    this.grassOverlay.update(this.player.position, this._totalTime);
    const weather = this._playing && this.creation.raining && !this.arcadeMode;
    this.dayNight.rain = weather || this.rain.level > 0.15; // the clouds stay until the rain has eased
    this.dayNight.flash = this.rain.flash;
    this.dayNight.update(dt, this.player.position);
    this.rain.update(dt, this.world, this.camera.position, weather, this.dayNight.overcast);

    // Dynamic underwater fog tint
    if (this.scene.fog) {
      if (this.player.isSubmerged) {
        this.scene.fog.color.setHex(0x103a66);
        this.scene.fog.near = 2;
        this.scene.fog.far = 28;
      } else {
        // Color is left alone here - dayNight.update() above already sets
        // scene.fog.color every frame for the day/night cycle; only the
        // underwater branch needs to override it.
        // Heavy rain hides the distance.
        this.scene.fog.near = (this.fogEnabled ? FOG_NEAR : FOG_NEAR_CLEAR) * (1 - 0.75 * this.rain.level);
        this.scene.fog.far = FOG_FAR * (1 - 0.25 * this.rain.level);
      }
    }

    if (this._playing) this.mobs.update(dt, this.player, this.dayNight.daylight);

    if (this.multiplayer && this.net) {
      for (const rp of this.remotePlayers.values()) rp.update(dt);
      this._netSendTimer += dt;
      if (this._netSendTimer >= 1 / 15) {
        this._netSendTimer = 0;
        const ride = this.vehicles.active;
        this.net.sendPlayerState(this.player.position.x, this.player.position.y, this.player.position.z,
          ride ? ride.heading : this.player.yaw, this.player.pitch, ride?.type,
          this.inventory.getSelectedItem()?.id || 0, this._swingLeft > 0, ride?.paint ?? null, this.emote?.kind || 0);
      }
    }

    this.particles.update(dt);
    if (this.player.isSubmerged && Math.random() < 0.25) {
      this.particles.spawnBubbles(this.player.position, 2);
    }
    if (this._playing) this.items.update(dt, this.player.isDead ? null : this.player.position, this.inventory);
    this.furnace.update(dt);
    this.creation.update(dt);
    this.video.update(dt);
    this.fishing.update(dt);
    if (this._playing) this.worldMap.update(dt);
    if (!document.getElementById('furnaceModal')?.classList.contains('hidden')) {
      this.renderFurnaceModal();
    }
    this.player.armorReduction = this.inventory.getArmorReduction();
    this.aiAgent.update(dt);
    this._attackCooldown = Math.max(0, this._attackCooldown - dt);
    this._gunCooldown = Math.max(0, this._gunCooldown - dt);
    this.handleMining(dt);
    this.updateTargetingVisuals();
    this.updateHud();
    this.updateBody(dt);

    this.renderView();
    if (this._photo) this.takePhoto(); // straight after drawing, while the picture is still there
    this.video.capture(dt, this.renderer.domElement);
  }

  // Melee: left-click swings at whatever's dead ahead (a mob, or in
  // multiplayer another player - PvP) before falling through to block
  // interaction. This is an instant hit on a fixed cooldown (like a real
  // attack swing) rather than the hold-to-mine flow blocks use - mirrors
  // real combat feel and means you can't "mine through" a target standing
  // between you and a block.
  // Is some part of a body at `feet` visible from the camera?
  canReach(feet) {
    const get = (x, y, z) => this.world.getBlockAt(x, y, z);
    return [1.5, 0.9, 0.3].some((h) => clearSight(get, this.camera.position, { x: feet.x, y: feet.y + h, z: feet.z }));
  }

  handleMeleeAttack() {
    if (this._mouseDown.button !== 0) return false;
    const dir = this._tmpDir;
    this.camera.getWorldDirection(dir);
    const origin = this.camera.position;

    if (this.multiplayer) {
      const mobHit = this.mobs.networked ? this.raycastNetworkedMobs(origin, dir, 3.5) : null;
      const playerHit = this.raycastRemotePlayers(origin, dir, 3.5);
      // Whichever is physically closer along the ray wins - lets you aim
      // past a mob at a player behind it (or vice versa) instead of the
      // mob always taking priority just because it was checked first.
      let target = null;
      if (mobHit && (!playerHit || mobHit.dist <= playerHit.dist)) target = { kind: 'mob', ...mobHit };
      else if (playerHit) target = { kind: 'player', ...playerHit };
      if (!target || !this.canReach((target.kind === 'mob' ? target.mob : target.rp).position)) return false;

      if (this._attackCooldown <= 0) {
        this._attackCooldown = 0.45;
        const dmg = this._meleeDamage();
        const hitPos = (target.kind === 'mob' ? target.mob.position : target.rp.position).clone().add(new THREE.Vector3(0, 0.9, 0));
        if (target.kind === 'mob') this.net.sendMobAttack(target.id, dmg);
        else this.net.sendPlayerAttack(target.id, dmg);
        audio.playAttackHit();
        this.particles.burst(hitPos, 0xff3333, 8);
      }
      return true;
    }

    const hit = this.mobs.raycastLocal(origin, dir, 3.5);
    if (!hit || !this.canReach(hit.mob.position)) return false;
    if (this._attackCooldown <= 0) {
      this._attackCooldown = 0.45;
      hit.mob.takeDamage(this._meleeDamage(), this.player.position);
      audio.playAttackHit();
      this.particles.burst(hit.mob.position.clone().add(new THREE.Vector3(0, 0.9, 0)), 0xff3333, 8);
      if (hit.mob.def.id === 'villager') {
        this.villagerReputation += REPUTATION_HIT_PER_ATTACK;
      }
    }
    return true;
  }

  // Right-click a villager to open trading - same raycast-vs-sphere approach
  // as handleMeleeAttack, just filtered to villagers and with no cooldown
  // (opening a trade menu isn't an attack).
  handleVillagerInteract() {
    if (this._mouseDown.button !== 2) return false;
    if (this.multiplayer) return false; // villagers are solo-mode only (see MobManager.spawnVillager)
    const dir = this._tmpDir;
    this.camera.getWorldDirection(dir);
    const origin = this.camera.position;
    const hit = this.mobs.raycastLocal(origin, dir, 4.0, (m) => m.def.id === 'villager');
    if (!hit) return false;
    this._mouseDown = null;
    this.toggleVillagerTradeModal(hit.mob);
    return true;
  }

  // Ray-vs-sphere test against every other connected player's chest-height
  // center, mirroring MobManager.raycastLocal - good enough at melee range.
  raycastRemotePlayers(origin, dir, maxDist) {
    let best = null;
    let bestDist = Infinity;
    for (const rp of this.remotePlayers.values()) {
      const center = rp.position.clone();
      center.y += 1.0;
      const toCenter = center.clone().sub(origin);
      const proj = toCenter.dot(dir);
      if (proj < 0 || proj > maxDist) continue;
      const closest = origin.clone().addScaledVector(dir, proj);
      if (closest.distanceTo(center) < 0.6 && proj < bestDist) {
        best = { rp, id: rp.id, dist: proj };
        bestDist = proj;
      }
    }
    return best;
  }

  _meleeDamage() {
    if (this.gameMode === 'creative') return 6;
    const equipped = this.inventory.getSelectedItem();
    if (equipped) {
      const itemDef = getBlock(equipped.id);
      if (itemDef && itemDef.isWeapon && itemDef.combatDamage) return itemDef.combatDamage;
    }
    return 2; // bare-handed
  }

  raycastNetworkedMobs(origin, dir, maxDist) {
    let best = null;
    let bestDist = Infinity;
    for (const mob of this.mobs.netMobs.values()) {
      const center = mob.position.clone();
      center.y += 0.9;
      const toCenter = center.clone().sub(origin);
      const proj = toCenter.dot(dir);
      if (proj < 0 || proj > maxDist) continue;
      const closest = origin.clone().addScaledVector(dir, proj);
      if (closest.distanceTo(center) < 0.9 && proj < bestDist) {
        if (mob.mine && this._mouseDown?.button !== 2) continue; // swings and shots go past your own dog
        best = { mob, id: mob.netId };
        bestDist = proj;
      }
    }
    return best;
  }

  // Arcade guns: hitscan, not projectiles - same raycastRemotePlayers used
  // for melee PvP targeting, just with the weapon's own range instead of
  // melee's fixed 3.5 blocks. Returns true whenever a gun is equipped (so
  // handleMining never falls through to mining/melee with a gun selected),
  // regardless of whether the shot actually connects.
  handleGunFire() {
    if (this._mouseDown.button !== 0) return false;
    const equipped = this.inventory.getSelectedItem();
    const itemDef = equipped ? getBlock(equipped.id) : null;
    if (!itemDef || !itemDef.isGun) return false;
    if (!this.multiplayer || !this.arcadeMode) return true; // guns only ever do anything in the arcade

    if (this._gunCooldown > 0) return true;
    this._gunCooldown = itemDef.fireRate || 0.3;

    const dir = this._tmpDir;
    this.camera.getWorldDirection(dir);
    const origin = this.camera.position.clone();
    const range = itemDef.gunRange || 40;
    audio.playGunshot();

    const hit = this.raycastRemotePlayers(origin, dir, range);
    let tracerEnd = origin.clone().addScaledVector(dir, range);
    let hitLanded = false;

    if (hit) {
      const targetPos = hit.rp.position.clone();
      targetPos.y += 1.0;
      // Mirrors the server's own line-of-sight check (server/index.js's
      // gunHit handler) so the shooter's own hit-marker/impact particle
      // never fires for a shot the server is about to reject anyway - that
      // mismatch ("I saw sparks but they took no damage") would otherwise
      // read as the game being broken rather than "there was a wall".
      if (this._hasClearShot(origin, targetPos)) {
        this.net.sendGunHit(hit.id, itemDef.gunDamage || 8, itemDef.name);
        this.particles.burst(targetPos, 0xffaa00, 6);
        audio.playHitmarker();
        tracerEnd = targetPos;
        hitLanded = true;
      }
    }

    // Muzzle flash + tracer fire on every shot, hit or miss, and are
    // broadcast so other players see them too - previously a miss (most
    // shots, especially at range) had literally no visual at all beyond
    // the gunshot sound, which read as "shooting doesn't do anything".
    const flashPos = origin.clone().addScaledVector(dir, 0.4);
    this.particles.muzzleFlash(flashPos, 0xffe066);
    this.particles.tracer(flashPos, tracerEnd, hitLanded ? 0xff6644 : 0xfff5c0);
    this.net.sendGunFired(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, range);

    return true;
  }

  _hasClearShot(origin, target) {
    const dir = target.clone().sub(origin);
    const dist = dir.length();
    if (dist < 0.01) return true;
    dir.normalize();
    const steps = Math.ceil(dist / 0.5);
    for (let i = 1; i < steps; i++) {
      const t = (i / steps) * dist;
      const x = Math.floor(origin.x + dir.x * t);
      const y = Math.floor(origin.y + dir.y * t);
      const z = Math.floor(origin.z + dir.z * t);
      if (isSolid(this.world.getBlockAt(x, y, z))) return false;
    }
    return true;
  }

  handleMining(dt) {
    // A dead player is frozen (see loop()'s isDead gate), but that alone
    // doesn't stop this method: exitPointerLock() on death means the
    // eventual mouseup for whatever click killed them never reaches
    // _mouseDown (the mouseup listener itself early-returns once pointer
    // lock is gone), so without this guard a stale _mouseDown would keep
    // mining/attacking every frame - and since nothing else ever clears
    // it, that ghost input would persist straight through Respawn into
    // the next life.
    if (this.player.isDead) { this._mouseDown = null; return; }
    if (!this._mouseDown) return;
    // In the seat the only click that does anything is "get out".
    if (this.vehicles.active) {
      if (this._mouseDown.button === 2) this.vehicles.exit();
      this._mouseDown = null;
      this.breakOverlay.visible = false;
      return;
    }
    // A gun equipped always consumes the click - never falls through to
    // melee or mining, matching real shooter feel (you don't accidentally
    // punch/mine while holding a weapon).
    if (this.handleGunFire()) return;
    // A successful or on-cooldown mob hit consumes the click entirely - it
    // never falls through to mining/placing the block behind the mob.
    if (this.handleMeleeAttack()) return;
    // Right-clicking a villager opens trade instead of placing a block -
    // checked before getTargetBlock() (a pure block raycast) since a
    // villager standing in open air wouldn't be hit by that at all, or
    // worse, whatever block is behind them would be targeted instead.
    if (this.handleVillagerInteract()) return;
    if (this._mouseDown.button === 2 && (this.creation.tryFeed() || this.fishing.use() || this.creation.tryBucket())) { this._mouseDown = null; return; }
    const target = this.player.getTargetBlock();
    if (!target) {
      this.breakOverlay.visible = false;
      if (this._mouseDown.button === 2) {
        this._mouseDown = null;
        const held = this.inventory.getSelectedItem();
        const def = held ? getBlock(held.id) : null;
        if (def) this.creation.useHeld(def);
      }
      return;
    }

    // Right click: use the block, or use the held item on it (creation.js)
    if (this._mouseDown.button === 2) {
      this._mouseDown = null;
      this.creation.use(target);
      // Eating needs no target, using one does; either way progress resets.
      this.breakProgress = 0;
      this.breakingBlock = null;
      this.breakOverlay.visible = false;
      return;
    }

    // Left click: mine block
    if (this._mouseDown.button !== 0) return;
    if (!this.breakingBlock ||
        this.breakingBlock.x !== target.x ||
        this.breakingBlock.y !== target.y ||
        this.breakingBlock.z !== target.z) {
      this.breakingBlock = { x: target.x, y: target.y, z: target.z, id: target.blockId };
      this.breakProgress = 0;
    }

    const t = this.breakTime(this.breakingBlock.id);
    if (!isFinite(t)) {
      this.breakOverlay.visible = false;
      return;
    }

    this.breakProgress += dt;
    this.breakOverlay.visible = true;
    this.breakOverlay.position.set(
      this.breakingBlock.x + 0.5,
      this.breakingBlock.y + 0.5,
      this.breakingBlock.z + 0.5
    );

    for (const m of this.breakOverlay.children) {
      m.material.opacity = Math.min(0.65, (this.breakProgress / t) * 0.7);
    }

    if (this.breakProgress >= t) {
      const id = this.breakingBlock.id;
      const pos = new THREE.Vector3(
        this.breakingBlock.x + 0.5,
        this.breakingBlock.y + 0.5,
        this.breakingBlock.z + 0.5
      );

      const { x, y, z } = this.breakingBlock;
      const placed = this.wasPlaced(x, y, z, id); // before the edit below overwrites it
      this.world.setBlockAt(x, y, z, BLOCK.AIR.id);
      this.persistBlockEdit(x, y, z, BLOCK.AIR.id);
      this.creation.brokenEffects(id, pos);
      // Fire has no drop - punching it out just extinguishes it.
      this.creation.dropBlock(id, pos, placed);
      this.markAroundDirty(x, z);
      this.creation.afterOwnEdit(x, y, z, id);
      this.breakingBlock = null;
      this.breakProgress = 0;
      this.breakOverlay.visible = false;
    }
  }

  updateTargetingVisuals() {
    const target = this.vehicles.active ? null : this.player.getTargetBlock();
    if (!target) {
      this.outline.visible = false;
      return;
    }
    this.outline.visible = true;
    // Fit the outline to the block's shape (a slab or torch is not a full cube).
    const min = [1, 1, 1], max = [0, 0, 0];
    for (const box of selectionBoxes(target.blockId)) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], box[i]);
        max[i] = Math.max(max[i], box[i + 3]);
      }
    }
    this.outline.scale.set(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    this.outline.position.set(target.x + (min[0] + max[0]) / 2, target.y + (min[1] + max[1]) / 2, target.z + (min[2] + max[2]) / 2);
  }

  cycleView() {
    this.viewMode = (this.viewMode + 1) % 3;
    this.creation.say(['Camera: your eyes', 'Camera: behind you', 'Camera: in front of you'][this.viewMode]);
  }

  // Your arm (first person) or your whole body (third person), with what you hold.
  updateBody(dt) {
    const shirt = this._hubJoin?.skin || DEFAULT_SHIRT;
    if (this._shirt !== shirt) {
      for (const old of [this.avatar?.group, this.arm?.group]) if (old) { this.scene.remove(old); disposeModel(old); }
      this.avatar = buildAvatar(shirt);
      this.arm = buildFirstPersonArm(shirt);
      this.scene.add(this.avatar.group, this.arm.group);
      this._shirt = shirt;
    }

    const held = this.inventory.getSelectedItem()?.id || 0;
    if (this._mouseDown?.button === 0 && this.breakingBlock && !(this._swingLeft > 0)) this._swingLeft = SWING_S;
    this._swingLeft = Math.max(0, (this._swingLeft || 0) - dt);
    const swing = this._swingLeft > 0 ? 1 - this._swingLeft / SWING_S : 0;
    const speed = Math.hypot(this.player.velocity.x, this.player.velocity.z);
    const grounded = this.player.onGround && !this.player.flying;
    const onFoot = !this.vehicles.active && this._playing;
    // A wave ends by itself; a dance also ends when you walk off.
    if (this.emote) {
      this.emote.t += dt;
      if (!onFoot || this.player.isDead || speed > 1.5 || this.emote.t > (this.emote.kind === 1 ? 3 : 10)) this.emote = null;
    }
    // You see your own wave or dance from the front.
    const view = this.emote && this.viewMode === 0 ? 2 : this.viewMode;
    this._front = view === 2;
    const third = onFoot && view > 0 && !this.player.isDead;

    this.avatar.group.visible = third;
    if (third) {
      this.avatar.group.position.copy(this.player.position);
      this.avatar.group.rotation.y = this.player.yaw;
      poseAvatar(this.avatar, dt, { speed, pitch: this.player.pitch, swing, held, grounded, emote: this.emote?.kind });
    }

    const crosshair = document.getElementById('crosshair');
    if (crosshair) crosshair.style.visibility = third && this._front ? 'hidden' : '';

    const arm = this.arm.group;
    arm.visible = onFoot && !third && !this.player.isDead;
    if (!arm.visible) return;
    holdInFirstPerson(this.arm, held);
    // Drawn small and close: it looks the same, and it does not poke into walls.
    arm.position.copy(this.camera.position);
    arm.quaternion.copy(this.camera.quaternion);
    arm.scale.setScalar(0.4);
    const strike = Math.sin(swing * Math.PI);
    // The wrist flicks a tool forward; a gun only kicks up.
    this.arm.holder.rotation.x = this.arm.holder.userData.kind === 'gun' ? strike * 0.12 : -strike * 1.0;
    const bob = grounded && speed > 0.1 ? Math.sin(this._totalTime * speed * 2.2) * 0.008 : 0;
    arm.translateX(-strike * 0.06);
    arm.translateY(bob - strike * 0.02);
    arm.translateZ(-strike * 0.05);
    arm.rotateX(-strike * 0.12);
  }

  // Third person: the camera is pulled back for the picture only. Aiming and mining still start at your eyes.
  renderView() {
    if (!this.avatar.group.visible) { this.composer.render(); return; }
    const camera = this.camera;
    const eye = camera.position.clone();
    const facing = camera.quaternion.clone();
    const look = camera.getWorldDirection(new THREE.Vector3());
    const front = this._front;
    const offset = look.clone().multiplyScalar(front ? 3.5 : -4);
    if (!front) offset.y += 0.9;
    const want = offset.length();
    offset.normalize();
    // Stop short of walls and hills.
    const at = new THREE.Vector3();
    let distance = 0;
    while (distance < want) {
      at.copy(eye).addScaledVector(offset, distance + 0.35);
      if (isSolid(this.world.getBlockAt(Math.floor(at.x), Math.floor(at.y), Math.floor(at.z)))) break;
      distance += 0.1;
    }
    this.avatar.group.visible = distance > 0.7;
    camera.position.copy(eye).addScaledVector(offset, distance);
    // Behind: the crosshair stays on what you are aiming at. In front: looks at you.
    const aim = eye.clone();
    if (front) aim.y -= 0.35; else aim.addScaledVector(look, 5);
    camera.lookAt(aim);
    this.composer.render();
    camera.position.copy(eye);
    camera.quaternion.copy(facing);
    camera.updateMatrixWorld();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const game = new Game();
  game.start().catch((err) => {
    console.error('Failed to start game:', err);
    const loading = document.getElementById('loading');
    if (loading) loading.textContent = 'Failed to start: ' + err.message;
  });
});
