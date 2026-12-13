import { FactionId } from '../../types/league';

/**
 * 100% procedural Web Audio API sound designer for stadium crowd ambience,
 * elimination impacts, whistles, and victory horns. Zero external audio files.
 */
export class StadiumAudioEngine {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private crowdGain: GainNode | null = null;
  private crowdFilter: BiquadFilterNode | null = null;
  private initialized = false;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.ensureInitialized();
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.crowdGain && this.ctx) {
        this.crowdGain.gain.setTargetAtTime(0.06, this.ctx.currentTime, 0.25);
      }
    } else if (this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.2);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private ensureInitialized(): void {
    if (this.initialized || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Procedural filtered pink-ish noise buffer for stadium crowd murmur
      const bufferSize = ctx.sampleRate * 3;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let b0 = 0,
        b1 = 0,
        b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.02) * 0.45;
      }

      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      noise.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 540;
      filter.Q.value = 0.7;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noise.start();

      this.crowdFilter = filter;
      this.crowdGain = gain;
      this.initialized = true;
    } catch {
      // Ignore if AudioContext cannot start
    }
  }

  public updateCrowdHype(hype0to100: number): void {
    if (!this.enabled || !this.ctx || !this.crowdGain || !this.crowdFilter) return;
    const t = Math.max(0, Math.min(1, hype0to100 / 100));
    const targetGain = 0.035 + t * 0.085;
    const targetFreq = 440 + t * 520;
    this.crowdGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.3);
    this.crowdFilter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.3);
  }

  public playElimination(killerFaction: FactionId, isWipeout: boolean): void {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (killerFaction === 'rock') {
      // Heavy granite impact thud
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
    } else if (killerFaction === 'paper') {
      // Crisp aerodynamic whoosh-snap
      osc.type = 'sine';
      osc.frequency.setValueAtTime(460, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.13);
    } else {
      // Metallic shear ping
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.11);
    }

    gain.gain.setValueAtTime(isWipeout ? 0.16 : 0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isWipeout ? 0.34 : 0.18));

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + (isWipeout ? 0.35 : 0.19));
  }

  public playWhistle(): void {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.setValueAtTime(2260, now + 0.08);
    osc.frequency.setValueAtTime(2100, now + 0.18);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.065, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.38);
  }

  public playVictoryFanfare(): void {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99];
    notes.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const start = now + idx * 0.11;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.08, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(start);
      osc.stop(start + 0.46);
    });
  }

  public dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
