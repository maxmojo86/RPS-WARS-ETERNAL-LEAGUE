import { FactionId, RpsnProgrammeId } from '../../types/league';

/**
 * 100% procedural Web Audio API sound designer for stadium crowd ambience,
 * elimination impacts, whistles, victory horns, and distinct RPSN programme stings.
 * Zero external audio files.
 */
export class StadiumAudioEngine {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private crowdVolume = 0.85; // Independent operator crowd volume (0..1)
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
        this.crowdGain.gain.setTargetAtTime(0.06 * this.crowdVolume, this.ctx.currentTime, 0.25);
      }
    } else if (this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.2);
    }
  }

  public setCrowdVolume(volume0to1: number): void {
    this.crowdVolume = Math.max(0, Math.min(1, volume0to1));
    if (this.enabled && this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(0.06 * this.crowdVolume, this.ctx.currentTime, 0.15);
    }
  }

  public getCrowdVolume(): number {
    return this.crowdVolume;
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
    const targetGain = (0.035 + t * 0.085) * this.crowdVolume;
    const targetFreq = 440 + t * 520;
    this.crowdGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.3);
    this.crowdFilter.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.3);
  }

  public playElimination(killerFaction: FactionId, isWipeout: boolean): void {
    if (!this.enabled || !this.ctx || this.crowdVolume <= 0.01) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (killerFaction === 'rock') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
    } else if (killerFaction === 'paper') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(460, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.13);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.11);
    }

    const vol = (isWipeout ? 0.16 : 0.09) * this.crowdVolume;
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isWipeout ? 0.34 : 0.18));

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + (isWipeout ? 0.35 : 0.19));
  }

  public playWhistle(): void {
    this.playRefereeWhistle('kickoff');
  }

  public playRefereeWhistle(
    pattern: 'kickoff' | 'warning' | 'engagement' | 'overtime' | 'var' | 'final',
  ): void {
    if (!this.enabled || !this.ctx || this.crowdVolume <= 0.01) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const triggerBlast = (
      offset: number,
      duration: number,
      baseFreq: number,
      peakGain: number,
    ) => {
      const start = now + offset;
      const osc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const gain = ctx.createGain();
      const scaledPeak = peakGain * this.crowdVolume;

      // Pea-whistle flutter (29 Hz modulation around ~2.35 kHz)
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, start);
      osc.frequency.linearRampToValueAtTime(baseFreq + 95, start + duration * 0.35);
      osc.frequency.linearRampToValueAtTime(baseFreq - 40, start + duration);

      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(29, start);
      lfoGain.gain.setValueAtTime(72, start);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(scaledPeak, start + 0.025);
      gain.gain.setValueAtTime(scaledPeak * 0.9, start + Math.max(0.03, duration - 0.05));
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      lfo.start(start);
      osc.stop(start + duration + 0.02);
      lfo.stop(start + duration + 0.02);
    };

    switch (pattern) {
      case 'kickoff':
        triggerBlast(0, 0.36, 2240, 0.068);
        break;
      case 'warning':
        triggerBlast(0, 0.14, 2420, 0.062);
        triggerBlast(0.19, 0.16, 2480, 0.066);
        break;
      case 'engagement':
        triggerBlast(0, 0.12, 2520, 0.068);
        triggerBlast(0.16, 0.12, 2560, 0.072);
        triggerBlast(0.32, 0.24, 2440, 0.074);
        break;
      case 'overtime':
        triggerBlast(0, 0.56, 2120, 0.074);
        break;
      case 'var':
        triggerBlast(0, 0.16, 2060, 0.052);
        triggerBlast(0.22, 0.2, 2320, 0.056);
        break;
      case 'final':
        triggerBlast(0, 0.14, 2260, 0.07);
        triggerBlast(0.2, 0.14, 2280, 0.07);
        triggerBlast(0.4, 0.54, 2180, 0.08);
        break;
    }
  }

  /**
   * Original procedural Web Audio stings distinguishing all 5 RPSN programmes.
   */
  public playProgrammeSting(programme: RpsnProgrammeId): void {
    if (!this.enabled || !this.ctx || this.crowdVolume <= 0.01) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const specs: Record<
      RpsnProgrammeId,
      { wave: OscillatorType; notes: number[]; step: number; dur: number }
    > = {
      // News-desk brassy fifth motif
      sportscenter: { wave: 'triangle', notes: [523.25, 659.25, 783.99, 1046.5], step: 0.09, dur: 0.32 },
      // Stadium percussion-synth matchday fanfare
      matchday: { wave: 'sawtooth', notes: [293.66, 369.99, 440.0, 587.33], step: 0.11, dur: 0.38 },
      // Upbeat bouncy stadium organ jingle for From The Stands
      from_the_stands: { wave: 'sine', notes: [440, 554.37, 659.25, 554.37, 880], step: 0.08, dur: 0.26 },
      // Dramatic low studio debate sting for The Final Cut
      the_final_cut: { wave: 'sawtooth', notes: [220, 261.63, 196.0, 293.66], step: 0.13, dur: 0.42 },
      // Noble warm documentary arpeggio for RPSN Legends
      legends: { wave: 'triangle', notes: [329.63, 392.0, 493.88, 659.25], step: 0.16, dur: 0.55 },
    };

    const spec = specs[programme];
    const peak = 0.055 * this.crowdVolume;
    spec.notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = spec.wave;
      const start = now + idx * spec.step;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, start + spec.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + spec.dur + 0.02);
    });
  }

  public playVictoryFanfare(): void {
    if (!this.enabled || !this.ctx || this.crowdVolume <= 0.01) return;
    const now = this.ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99];
    const peak = 0.08 * this.crowdVolume;
    notes.forEach((freq, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const start = now + idx * 0.11;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(peak, start + 0.03);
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
