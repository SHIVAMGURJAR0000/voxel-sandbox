import * as THREE from 'three';
import { BLOCK, getBlock, getBlockColor } from './blocks.js';
import { audio } from './audio.js';

export class AIAgent {
  constructor(scene, world, particles) {
    this.scene = scene;
    this.world = world;
    this.particles = particles;

    this.active = false;
    this.currentTaskName = '';
    this.taskQueue = []; // array of { type: 'place'|'break', x, y, z, blockId }
    this.totalSteps = 0;
    this.completedSteps = 0;

    this.targetLocation = { x: 0, y: 0, z: 0 };
    this.stepTimer = 0;
    this.stepInterval = 0.07; // 70ms per voxel action for crisp, satisfying human building!

    // Build 3D AI Companion Character Mesh
    this.companion = this._buildCompanionMesh();
    this.scene.add(this.companion);
    this.companion.visible = false;

    this.onStartCallback = null;
    this.onProgressCallback = null;
    this.onCompleteCallback = null;
  }

  _buildCompanionMesh() {
    const group = new THREE.Group();

    // Futuristic Cyan / Gold AI Companion Model
    const bodyMat = new THREE.MeshLambertMaterial({ color: 0x1188aa });
    const headMat = new THREE.MeshLambertMaterial({ color: 0x22aacc });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x00ffff });
    const armMat = new THREE.MeshLambertMaterial({ color: 0x006688 });

    // Body
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.3), bodyMat);
    body.position.y = 0.65;
    group.add(body);

    // Head
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), headMat);
    head.position.y = 1.25;
    group.add(head);

    // Glowing Visor / Eyes
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.05), eyeMat);
    visor.position.set(0, 1.28, 0.21);
    group.add(visor);

    // Arms
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5, 0.12), armMat);
    armL.position.set(-0.33, 0.65, 0);
    group.add(armL);

    const armR = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5, 0.12), armMat);
    armR.position.set(0.33, 0.65, 0);
    group.add(armR);

    // Floating AI Ring / Halo
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x00ffff, wireframe: true });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.38, 12), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 1.55;
    group.add(ring);

    group.userData = { armR, armL, head, ring };
    return group;
  }

  // Real LLM AI Integration Engine (Gemini API or Built-in Voxel Architect)
  async processCommandAsync(promptText, playerPos, apiKey = '') {
    const prompt = (promptText || '').trim();
    if (!prompt) return false;

    // Calculate target ground position 4 blocks in front of player
    const targetX = Math.floor(playerPos.x) + 4;
    const targetZ = Math.floor(playerPos.z) + 4;
    const groundY = this.world.getHeightAt(targetX, targetZ);
    const targetY = Math.max(1, groundY);

    this.targetLocation = { x: targetX, y: targetY, z: targetZ };
    this.taskQueue = [];
    this.completedSteps = 0;

    // Check if user provided a real Gemini LLM API Key
    const keyToUse = apiKey || localStorage.getItem('voxel_gemini_api_key') || '';

    if (keyToUse) {
      if (this.onProgressCallback) {
        this.onProgressCallback('🤖 Querying Gemini Master Architect...', 0, 0, 1);
      }
      try {
        const llmSuccess = await this._queryGeminiLLM(prompt, keyToUse, targetX, targetY, targetZ);
        if (llmSuccess && this.taskQueue.length > 0) {
          this.currentTaskName = `Gemini AI: "${prompt}"`;
          this.totalSteps = this.taskQueue.length;
          this.active = true;
          this.companion.visible = true;
          this.companion.position.set(targetX, targetY + 1, targetZ);
          audio.playPickup();

          if (this.onStartCallback) {
            this.onStartCallback(this.currentTaskName, targetX, targetY, targetZ, this.totalSteps);
          }
          return true;
        }
      } catch (err) {
        console.warn('Gemini LLM Query failed, falling back to Master Voxel Architect:', err);
      }
    }

    // Master Voxel Architect Engine (Instant zero-latency natural language synthesis with perfect edges & human details)
    return this._processBuiltInCommand(prompt, targetX, targetY, targetZ, promptText);
  }

  async _queryGeminiLLM(userPrompt, apiKey, bx, by, bz) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`;

    const systemPrompt = `You are a Master 3D Voxel Architect AI for Gridstead, a block-building game. Create human-grade, beautiful 3D structures with foundations, roof eaves, glass windows, entrance doors, and interior amenities.

Available Block IDs:
1: GRASS, 2: DIRT, 3: STONE, 4: SAND, 5: WATER, 6: WOOD (Oak Logs), 7: LEAVES, 8: SNOW, 10: GLASS, 11: BRICK, 12: PLANKS, 13: COBBLE, 14: CACTUS, 15: RED_FLOWER, 16: YELLOW_FLOWER, 21: COAL_ORE, 22: IRON_ORE, 23: GOLD_ORE, 24: DIAMOND_ORE, 25: CRAFTING_TABLE.

User Request: "${userPrompt}"

Respond ONLY with a valid JSON array of voxel objects. Format:
[
  {"type": "place", "x": 0, "y": 0, "z": 0, "blockId": 13},
  {"type": "place", "x": 0, "y": 1, "z": 0, "blockId": 12}
]
Use relative coordinates (x, y, z) where y >= 0. Include foundations (y=0) and roof overhangs. Keep total actions between 30 and 300 blocks. Output NO markdown, NO text explanation, ONLY raw JSON array.`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: systemPrompt }] }]
      })
    });

    if (!response.ok) {
      throw new Error(`API response error: ${response.statusText}`);
    }

    const data = await response.json();
    const textOut = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    
    const jsonMatch = textOut.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return false;

    const rawActions = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(rawActions)) return false;

    for (const act of rawActions) {
      if (typeof act.x === 'number' && typeof act.y === 'number' && typeof act.z === 'number') {
        const type = act.type === 'break' ? 'break' : 'place';
        const blockId = typeof act.blockId === 'number' ? act.blockId : BLOCK.PLANKS.id;
        this.taskQueue.push({
          type: type,
          x: bx + act.x,
          y: by + Math.max(0, act.y),
          z: bz + act.z,
          blockId: blockId
        });
      }
    }
    return this.taskQueue.length > 0;
  }

  // Pre-clearing helper: Flattens terrain and clears air space for clean human-grade builds
  _flattenSite(bx, by, bz, width, depth, heightMax = 6) {
    for (let x = -1; x <= width; x++) {
      for (let z = -1; z <= depth; z++) {
        // Clear air space
        for (let y = 1; y <= heightMax; y++) {
          this.taskQueue.push({ type: 'break', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.AIR.id });
        }
        // Fill foundation floor
        this.taskQueue.push({ type: 'place', x: bx + x, y: by, z: bz + z, blockId: BLOCK.DIRT.id });
      }
    }
  }

  _processBuiltInCommand(prompt, bx, by, bz, originalPrompt) {
    const pLower = prompt.toLowerCase();

    if (pLower.includes('pyramid') || pLower.includes('tomb') || pLower.includes('monument')) {
      this._generatePyramidTask(bx, by, bz);
      this.currentTaskName = 'Building Golden Pyramid';
    } else if (pLower.includes('big') || pLower.includes('mansion') || pLower.includes('large') || pLower.includes('villa')) {
      this._generateBigHouseTask(bx, by, bz);
      this.currentTaskName = 'Building Grand Mansion';
    } else if (pLower.includes('house') || pLower.includes('home') || pLower.includes('cabin') || pLower.includes('shelter') || pLower.includes('building')) {
      this._generateHouseTask(bx, by, bz);
      this.currentTaskName = 'Building Cozy House';
    } else if (pLower.includes('farm') || pLower.includes('crop') || pLower.includes('garden')) {
      this._generateFarmTask(bx, by, bz);
      this.currentTaskName = 'Creating Farm';
    } else if (pLower.includes('dig') || pLower.includes('hole') || pLower.includes('pit') || pLower.includes('quarry') || pLower.includes('mine')) {
      this._generateDigTask(bx, by, bz);
      this.currentTaskName = 'Digging Quarry Pit';
    } else if (pLower.includes('tower') || pLower.includes('castle') || pLower.includes('pillar')) {
      this._generateTowerTask(bx, by, bz);
      this.currentTaskName = 'Building Tower';
    } else if (pLower.includes('tree') || pLower.includes('forest') || pLower.includes('plant')) {
      this._generateForestTask(bx, by, bz);
      this.currentTaskName = 'Planting Forest';
    } else if (pLower.includes('bridge')) {
      this._generateBridgeTask(bx, by, bz);
      this.currentTaskName = 'Building Bridge';
    } else if (pLower.includes('clear') || pLower.includes('flatten')) {
      this._generateClearTask(bx, by, bz);
      this.currentTaskName = 'Clearing Land';
    } else {
      this._generateHouseTask(bx, by, bz);
      this.currentTaskName = `AI Agent: "${originalPrompt}"`;
    }

    this.totalSteps = this.taskQueue.length;
    if (this.totalSteps === 0) return false;

    this.active = true;
    this.companion.visible = true;
    this.companion.position.set(bx, by + 1, bz);

    audio.playPickup();

    if (this.onStartCallback) {
      this.onStartCallback(this.currentTaskName, bx, by, bz, this.totalSteps);
    }
    return true;
  }

  processCommand(promptText, playerPos, apiKey = '') {
    this.processCommandAsync(promptText, playerPos, apiKey);
    return true;
  }

  cancelTask() {
    this.active = false;
    this.taskQueue = [];
    this.companion.visible = false;
  }

  _generatePyramidTask(bx, by, bz) {
    const SIZE = 9;
    const layers = 5;
    this._flattenSite(bx, by, bz, SIZE, SIZE, 6);

    for (let layer = 0; layer < layers; layer++) {
      const min = layer;
      const max = SIZE - 1 - layer;
      const y = by + layer;

      for (let x = min; x <= max; x++) {
        for (let z = min; z <= max; z++) {
          const isApex = (layer === layers - 1);
          const isEntranceTunnel = (layer === 0 && x === Math.floor(SIZE / 2) && z >= Math.floor(SIZE / 2));
          const isChamber = (layer < 2 && Math.abs(x - Math.floor(SIZE / 2)) <= 1 && Math.abs(z - Math.floor(SIZE / 2)) <= 1);

          if (isEntranceTunnel || isChamber) {
            if (isChamber && layer === 0) {
              this.taskQueue.push({ type: 'place', x: bx + x, y, z: bz + z, blockId: (x === Math.floor(SIZE / 2) && z === Math.floor(SIZE / 2)) ? BLOCK.DIAMOND.id : BLOCK.GOLD.id });
            } else {
              this.taskQueue.push({ type: 'break', x: bx + x, y, z: bz + z, blockId: BLOCK.AIR.id });
            }
          } else if (isApex) {
            this.taskQueue.push({ type: 'place', x: bx + x, y, z: bz + z, blockId: BLOCK.GOLD.id });
          } else {
            this.taskQueue.push({ type: 'place', x: bx + x, y, z: bz + z, blockId: BLOCK.SAND.id });
          }
        }
      }
    }
  }

  _generateBigHouseTask(bx, by, bz) {
    const W = 10, D = 10, H = 8;
    this._flattenSite(bx, by, bz, W, D, H + 4);

    // Cobblestone Solid Foundation
    for (let x = 0; x < W; x++) {
      for (let z = 0; z < D; z++) {
        this.taskQueue.push({ type: 'place', x: bx + x, y: by, z: bz + z, blockId: BLOCK.COBBLE.id });
      }
    }

    // Front Walkway Entry Path
    for (let z = D; z <= D + 2; z++) {
      this.taskQueue.push({ type: 'place', x: bx + 4, y: by, z: bz + z, blockId: BLOCK.COBBLE.id });
      this.taskQueue.push({ type: 'place', x: bx + 5, y: by, z: bz + z, blockId: BLOCK.COBBLE.id });
    }

    // 2-Story Walls (Log framing, Planks, Paned Windows, Grand Entrance)
    for (let y = 1; y <= H; y++) {
      for (let x = 0; x < W; x++) {
        for (let z = 0; z < D; z++) {
          const isCorner = (x === 0 || x === W - 1) && (z === 0 || z === D - 1);
          const isEdge = (x === 0 || x === W - 1 || z === 0 || z === D - 1);
          const isGrandDoor = ((x === 4 || x === 5) && z === D - 1 && (y === 1 || y === 2));
          const isWindow = ((y === 2 || y === 3 || y === 6 || y === 7) && !isCorner && isEdge && !isGrandDoor && (x % 2 === 0 || z % 2 === 0));

          if (isGrandDoor) {
            this.taskQueue.push({ type: 'break', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.AIR.id });
          } else if (isWindow) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.GLASS.id });
          } else if (isCorner) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.WOOD.id });
          } else if (isEdge) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.PLANKS.id });
          }
        }
      }
    }

    // 2nd Story Floor
    for (let x = 1; x < W - 1; x++) {
      for (let z = 1; z < D - 1; z++) {
        if (x !== 1 || z !== 1) {
          this.taskQueue.push({ type: 'place', x: bx + x, y: by + 4, z: bz + z, blockId: BLOCK.PLANKS.id });
        }
      }
    }

    // Roof with Overhang Eaves (Extending 1 block past perimeter!)
    for (let layer = 0; layer <= 4; layer++) {
      const rx0 = -1 + layer;
      const rx1 = W + layer - layer * 2;
      const rz0 = -1 + layer;
      const rz1 = D + layer - layer * 2;
      for (let x = rx0; x <= rx1; x++) {
        for (let z = rz0; z <= rz1; z++) {
          this.taskQueue.push({ type: 'place', x: bx + x, y: by + H + 1 + layer, z: bz + z, blockId: BLOCK.BRICK.id });
        }
      }
    }

    // Interior Furnishings & Illumination
    this.taskQueue.push({ type: 'place', x: bx + 1, y: by + 1, z: bz + 1, blockId: BLOCK.CRAFTING_TABLE.id });
    this.taskQueue.push({ type: 'place', x: bx + 2, y: by + 1, z: bz + 1, blockId: BLOCK.DIAMOND_PICKAXE.id });
    this.taskQueue.push({ type: 'place', x: bx + 3, y: by + 1, z: bz + 1, blockId: BLOCK.COBBLE.id });
  }

  _generateHouseTask(bx, by, bz) {
    const W = 6, D = 6, H = 4;
    this._flattenSite(bx, by, bz, W, D, H + 3);

    // Foundation Floor
    for (let x = 0; x < W; x++) {
      for (let z = 0; z < D; z++) {
        this.taskQueue.push({ type: 'place', x: bx + x, y: by, z: bz + z, blockId: BLOCK.PLANKS.id });
      }
    }

    // Front Walkway Entry Path
    for (let z = D; z <= D + 2; z++) {
      this.taskQueue.push({ type: 'place', x: bx + 3, y: by, z: bz + z, blockId: BLOCK.COBBLE.id });
    }

    // Wall Framing & Glass Windows
    for (let y = 1; y <= H; y++) {
      for (let x = 0; x < W; x++) {
        for (let z = 0; z < D; z++) {
          const isCorner = (x === 0 || x === W - 1) && (z === 0 || z === D - 1);
          const isEdge = (x === 0 || x === W - 1 || z === 0 || z === D - 1);
          const isDoor = (x === Math.floor(W / 2) && z === D - 1 && (y === 1 || y === 2));
          const isWindow = (y === 2 && !isCorner && isEdge && !isDoor);

          if (isDoor) {
            this.taskQueue.push({ type: 'break', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.AIR.id });
          } else if (isWindow) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.GLASS.id });
          } else if (isCorner) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.WOOD.id });
          } else if (isEdge) {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId: BLOCK.PLANKS.id });
          }
        }
      }
    }

    // Brick Roof with Overhang Eaves (Extending 1 block past walls!)
    for (let layer = 0; layer <= 2; layer++) {
      const rx0 = -1 + layer;
      const rx1 = W - layer;
      const rz0 = -1 + layer;
      const rz1 = D - layer;
      for (let x = rx0; x <= rx1; x++) {
        for (let z = rz0; z <= rz1; z++) {
          this.taskQueue.push({ type: 'place', x: bx + x, y: by + H + 1 + layer, z: bz + z, blockId: BLOCK.BRICK.id });
        }
      }
    }

    // Interior Furniture
    this.taskQueue.push({ type: 'place', x: bx + 1, y: by + 1, z: bz + 1, blockId: BLOCK.CRAFTING_TABLE.id });
  }

  _generateFarmTask(bx, by, bz) {
    const SIZE = 7;
    this._flattenSite(bx, by, bz, SIZE, SIZE, 4);

    const waterCol = Math.floor(SIZE / 2);

    for (let x = 0; x < SIZE; x++) {
      for (let z = 0; z < SIZE; z++) {
        const isFence = (x === 0 || x === SIZE - 1 || z === 0 || z === SIZE - 1);
        const isWaterChannel = (z === waterCol && !isFence);

        if (isFence) {
          if (x === Math.floor(SIZE / 2) && z === SIZE - 1) {
            this.taskQueue.push({ type: 'break', x: bx + x, y: by + 1, z: bz + z, blockId: BLOCK.AIR.id });
          } else {
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + 1, z: bz + z, blockId: BLOCK.WOOD.id });
          }
        } else if (isWaterChannel) {
          this.taskQueue.push({ type: 'place', x: bx + x, y: by, z: bz + z, blockId: BLOCK.WATER.id });
        } else {
          this.taskQueue.push({ type: 'place', x: bx + x, y: by, z: bz + z, blockId: BLOCK.DIRT.id });
          const flowerType = (x + z) % 2 === 0 ? BLOCK.RED_FLOWER.id : BLOCK.YELLOW_FLOWER.id;
          this.taskQueue.push({ type: 'place', x: bx + x, y: by + 1, z: bz + z, blockId: flowerType });
        }
      }
    }
  }

  _generateDigTask(bx, by, bz) {
    const W = 5, D = 5, DEPTH = 5;
    for (let dy = 0; dy < DEPTH; dy++) {
      for (let x = 0; x < W; x++) {
        for (let z = 0; z < D; z++) {
          this.taskQueue.push({ type: 'break', x: bx + x, y: by - dy, z: bz + z, blockId: BLOCK.AIR.id });
        }
      }
    }
  }

  _generateTowerTask(bx, by, bz) {
    const W = 4, D = 4, H = 8;
    this._flattenSite(bx, by, bz, W, D, H + 2);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let z = 0; z < D; z++) {
          const isEdge = (x === 0 || x === W - 1 || z === 0 || z === D - 1);
          if (isEdge) {
            const blockId = (x === 0 && z === 0) ? BLOCK.COBBLE.id : BLOCK.STONE.id;
            this.taskQueue.push({ type: 'place', x: bx + x, y: by + y, z: bz + z, blockId });
          }
        }
      }
    }
    for (let x = 0; x < W; x += 2) {
      this.taskQueue.push({ type: 'place', x: bx + x, y: by + H, z: bz, blockId: BLOCK.COBBLE.id });
      this.taskQueue.push({ type: 'place', x: bx + x, y: by + H, z: bz + D - 1, blockId: BLOCK.COBBLE.id });
    }
  }

  _generateForestTask(bx, by, bz) {
    const offsets = [
      [0, 0], [4, 2], [-4, 3], [2, -4], [-3, -3]
    ];
    for (const [ox, oz] of offsets) {
      const tx = bx + ox, tz = bz + oz;
      const trunkH = 4;
      for (let y = 1; y <= trunkH; y++) {
        this.taskQueue.push({ type: 'place', x: tx, y: by + y, z: tz, blockId: BLOCK.WOOD.id });
      }
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = 0; dy <= 1; dy++) {
            if (dx === 0 && dz === 0 && dy === 0) continue;
            this.taskQueue.push({ type: 'place', x: tx + dx, y: by + trunkH + dy, z: tz + dz, blockId: BLOCK.LEAVES.id });
          }
        }
      }
    }
  }

  _generateBridgeTask(bx, by, bz) {
    const LENGTH = 10, WIDTH = 3;
    for (let l = 0; l < LENGTH; l++) {
      for (let w = 0; w < WIDTH; w++) {
        this.taskQueue.push({ type: 'place', x: bx + w - 1, y: by, z: bz + l, blockId: BLOCK.PLANKS.id });
        if (w === 0 || w === WIDTH - 1) {
          this.taskQueue.push({ type: 'place', x: bx + w - 1, y: by + 1, z: bz + l, blockId: BLOCK.WOOD.id });
        }
      }
    }
  }

  _generateClearTask(bx, by, bz) {
    const SIZE = 8, HEIGHT = 5;
    for (let y = 1; y <= HEIGHT; y++) {
      for (let x = -SIZE / 2; x <= SIZE / 2; x++) {
        for (let z = -SIZE / 2; z <= SIZE / 2; z++) {
          this.taskQueue.push({ type: 'break', x: Math.floor(bx + x), y: Math.floor(by + y), z: Math.floor(bz + z), blockId: BLOCK.AIR.id });
        }
      }
    }
  }

  update(dt) {
    if (!this.active || this.taskQueue.length === 0) return;

    this.stepTimer += dt;
    if (this.stepTimer >= this.stepInterval) {
      this.stepTimer = 0;

      const action = this.taskQueue.shift();
      this.completedSteps++;

      if (action) {
        this.companion.position.lerp(new THREE.Vector3(action.x + 0.5, action.y, action.z + 0.5), 0.35);

        const { armR, ring } = this.companion.userData;
        if (armR) armR.rotation.x = Math.sin(this.completedSteps * 0.8) * 0.8;
        if (ring) ring.rotation.z += 0.15;

        if (action.type === 'place') {
          this.world.setBlockAt(action.x, action.y, action.z, action.blockId);
          if (this.completedSteps % 4 === 0) {
            audio.playBlockPlace(getBlock(action.blockId)?.name || 'Wood');
          }
        } else if (action.type === 'break') {
          const oldBlock = this.world.getBlockAt(action.x, action.y, action.z);
          if (oldBlock !== BLOCK.AIR.id) {
            this.world.setBlockAt(action.x, action.y, action.z, BLOCK.AIR.id);
            if (this.completedSteps % 4 === 0) {
              audio.playBlockBreak(getBlock(oldBlock)?.name || 'Stone');
              this.particles.burst(
                new THREE.Vector3(action.x + 0.5, action.y + 0.5, action.z + 0.5),
                getBlockColor(oldBlock, 'top'),
                6
              );
            }
          }
        }
      }

      if (this.onProgressCallback) {
        const pct = Math.min(100, Math.round((this.completedSteps / this.totalSteps) * 100));
        this.onProgressCallback(this.currentTaskName, pct, this.completedSteps, this.totalSteps);
      }

      if (this.taskQueue.length === 0) {
        this.active = false;
        audio.playPickup();
        if (this.onCompleteCallback) {
          this.onCompleteCallback(this.currentTaskName, this.targetLocation);
        }
      }
    }
  }
}
