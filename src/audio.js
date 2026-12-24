// Procedural Web Audio API Synthesizer for retro block-game sounds & music.
// Zero external audio files required!

class AudioEngine {
  constructor() {
    this.ctx = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.masterGain = null;

    this.sfxVolume = 0.7;
    this.musicVolume = 0.4;
    this.muted = false;

    this.musicInterval = null;
  }

  init() {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.0;
    this.masterGain.connect(this.ctx.destination);

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.sfxVolume;
    this.sfxGain.connect(this.masterGain);

    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = this.musicVolume;
    this.musicGain.connect(this.masterGain);

    this.startAmbientMusic();
  }

  ensureContext() {
    if (!this.ctx) this.init();
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  setSfxVolume(v) {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    if (this.sfxGain) this.sfxGain.gain.value = this.sfxVolume;
  }

  setMusicVolume(v) {
    this.musicVolume = Math.max(0, Math.min(1, v));
    if (this.musicGain) this.musicGain.gain.value = this.musicVolume;
  }

  createNoiseBuffer(duration = 0.2) {
    if (!this.ctx) return null;
    const bufferSize = this.ctx.sampleRate * duration;
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  playBlockBreak(blockName = 'Stone') {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.18);

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    const name = (blockName || '').toLowerCase();
    if (name.includes('wood') || name.includes('planks') || name.includes('log')) {
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(400, now);
      filter.Q.setValueAtTime(1.5, now);
    } else if (name.includes('dirt') || name.includes('grass') || name.includes('sand')) {
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(600, now);
    } else if (name.includes('glass') || name.includes('diamond')) {
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(2500, now);
    } else {
      // Stone / Ore / Cobble / Brick
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1200, now);
      filter.Q.setValueAtTime(1.0, now);
    }

    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    noise.start(now);
    noise.stop(now + 0.18);
  }

  playBlockPlace(blockName = 'Stone') {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(80, now + 0.08);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.08);
  }

  playFootstep(surface = 'grass') {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.06);

    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    if (surface === 'wood') {
      filter.type = 'bandpass';
      filter.frequency.value = 500;
    } else if (surface === 'sand') {
      filter.type = 'lowpass';
      filter.frequency.value = 400;
    } else if (surface === 'stone') {
      filter.type = 'highpass';
      filter.frequency.value = 1000;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = 700;
    }

    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    noise.start(now);
    noise.stop(now + 0.06);
  }

  playJump() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.12);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.12);
  }

  playLand() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(100, now);
    osc.frequency.exponentialRampToValueAtTime(40, now + 0.15);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.15);
  }

  playSplash() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.25);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1200, now);
    filter.frequency.exponentialRampToValueAtTime(300, now + 0.25);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    noise.start(now);
    noise.stop(now + 0.25);
  }

  playHurt() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.linearRampToValueAtTime(110, now + 0.2);

    gain.gain.setValueAtTime(0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.2);
  }

  playEat() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const delay = i * 0.08;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(300 + Math.random() * 100, now + delay);
      gain.gain.setValueAtTime(0.2, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.06);

      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(now + delay);
      osc.stop(now + delay + 0.06);
    }
  }

  playPickup() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);

    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.08);
  }

  playAttackHit() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.09);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.09);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.4, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    noise.start(now);
    noise.stop(now + 0.1);
  }

  playGunshot() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.12);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(300, now + 0.1);
    filter.Q.setValueAtTime(0.8, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.5, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);

    noise.start(now);
    noise.stop(now + 0.12);
  }

  playHitmarker() {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(1400, now);
    osc.frequency.exponentialRampToValueAtTime(1800, now + 0.04);

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.06);
  }

  playMobSound(type = 'pig') {
    this.ensureContext();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (type === 'pig') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(300, now);
      osc.frequency.linearRampToValueAtTime(450, now + 0.1);
      osc.frequency.linearRampToValueAtTime(250, now + 0.25);
    } else if (type === 'cow') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.linearRampToValueAtTime(120, now + 0.4);
    } else if (type === 'sheep') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.linearRampToValueAtTime(260, now + 0.3);
    } else if (type === 'dog') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(180, now + 0.16);
    } else {
      // chicken / emberfox
      osc.type = 'square';
      osc.frequency.setValueAtTime(600, now);
      osc.frequency.linearRampToValueAtTime(800, now + 0.1);
    }

    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

    osc.connect(gain);
    gain.connect(this.sfxGain);

    osc.start(now);
    osc.stop(now + 0.35);
  }

  // C418-style gentle ambient synthesizer track
  startAmbientMusic() {
    if (this.musicInterval) return;
    const chords = [
      [261.63, 329.63, 392.00], // C major
      [220.00, 261.63, 329.63], // A minor
      [174.61, 220.00, 261.63], // F major
      [196.00, 246.94, 293.66], // G major
    ];

    let chordIndex = 0;

    const playChordNote = () => {
      if (!this.ctx || this.musicVolume <= 0.01) return;
      const now = this.ctx.currentTime;
      const chord = chords[chordIndex];
      chordIndex = (chordIndex + 1) % chords.length;

      // Play 2-3 notes softly
      chord.forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();

        osc.type = 'sine';
        osc.frequency.value = freq;

        const startTime = now + idx * 0.4;
        const duration = 4.0;

        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(0.03, startTime + 1.2);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

        osc.connect(gain);
        gain.connect(this.musicGain);

        osc.start(startTime);
        osc.stop(startTime + duration);
      });
    };

    // Trigger ambient phrase every 18 seconds
    this.musicInterval = setInterval(playChordNote, 18000);
  }

  /** A running noise. Call again within half a second to keep it going. */
  // Rain is looped noise in two layers: the hiss of the drops and the low
  // wash of water. Under a roof the hiss goes and the wash grows.
  rain(level, muffled = false) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    if (!this.rainSound) {
      if (!level) return;
      const source = this.ctx.createBufferSource();
      source.buffer = this.createNoiseBuffer(3);
      source.loop = true;
      const layer = (type, frequency) => {
        const filter = this.ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = frequency;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        source.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxGain);
        return { filter, gain };
      };
      this.rainSound = { hiss: layer('highpass', 2500), wash: layer('lowpass', 800) };
      source.start();
    }
    const now = this.ctx.currentTime;
    const { hiss, wash } = this.rainSound;
    // Each frame renews the sound for half a second, so it dies away by itself
    // when the game stops running (another tab, a minimised window).
    const hold = (g, to) => {
      if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(now);
      else { g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); }
      g.setTargetAtTime(to, now, 0.4);
      g.setTargetAtTime(0, now + 0.5, 0.2);
    };
    hold(hiss.gain.gain, level * (muffled ? 0.004 : 0.035));
    hold(wash.gain.gain, level * (muffled ? 0.17 : 0.1));
    wash.filter.frequency.setTargetAtTime(muffled ? 350 : 800, now, 0.3);
  }

  // One drop hitting the roof over your head.
  playDrip() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(0.04);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 700 + Math.random() * 1600;
    filter.Q.value = 4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.05 + Math.random() * 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(now);
    noise.stop(now + 0.04);
  }

  // A crack and then a long rumble, later and duller the farther off it struck.
  playThunder(far, muffled = false) {
    this.ensureContext();
    if (!this.ctx) return;
    const at = this.ctx.currentTime + far / 90;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.createNoiseBuffer(3.6);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(muffled ? 300 : Math.max(400, 2200 - far * 18), at);
    filter.frequency.exponentialRampToValueAtTime(60, at + 3);
    const loud = (muffled ? 0.45 : 0.9) * (1 - far / 170);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, at);
    gain.gain.linearRampToValueAtTime(loud, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(loud * 0.25, at + 0.35);
    gain.gain.linearRampToValueAtTime(loud * 0.65, at + 0.75);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 3.5);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    noise.start(at);
    noise.stop(at + 3.6);
  }

  // A camera shutter: two short clicks.
  playShutter() {
    this.ensureContext();
    if (!this.ctx) return;
    for (const at of [0, 0.09]) {
      const now = this.ctx.currentTime + at;
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.createNoiseBuffer(0.04);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      noise.connect(gain);
      gain.connect(this.sfxGain);
      noise.start(now);
      noise.stop(now + 0.04);
    }
  }

  hum(name, { type, freq, cutoff, level, chop }) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.hums ||= new Map();
    let h = this.hums.get(name);
    if (!h) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator(), lfo = ctx.createOscillator();
      const filter = ctx.createBiquadFilter(), pulse = ctx.createGain(), depth = ctx.createGain(), gain = ctx.createGain();
      filter.type = 'lowpass';
      gain.gain.value = 0;
      lfo.connect(depth);
      depth.connect(pulse.gain); // the chop: rotor blades, engine strokes
      osc.connect(filter); filter.connect(pulse); pulse.connect(gain); gain.connect(this.sfxGain);
      osc.start(); lfo.start();
      h = { osc, lfo, filter, pulse, depth, gain };
      this.hums.set(name, h);
    }
    const now = this.ctx.currentTime;
    h.osc.type = type;
    h.osc.frequency.setTargetAtTime(freq, now, 0.1);
    h.filter.frequency.setTargetAtTime(cutoff, now, 0.1);
    h.lfo.frequency.setTargetAtTime(chop || 0.001, now, 0.1);
    h.pulse.gain.value = chop ? 0.55 : 1;
    h.depth.gain.value = chop ? 0.45 : 0;
    const g = h.gain.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(now);
    else { g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); }
    g.setTargetAtTime(level, now, 0.08);
    g.setTargetAtTime(0, now + 0.5, 0.1);
  }
}

export const audio = new AudioEngine();
