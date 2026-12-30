/**
 * Zero-dependency Web Audio synthesizer for chess & Trap Door sound cues.
 */

export type SoundKind =
  | 'move'
  | 'capture'
  | 'castle'
  | 'check'
  | 'promote'
  | 'drop_warning'
  | 'drop'
  | 'offer'
  | 'gameover';

const MUTE_STORAGE_KEY = 'c960td_muted';

class SoundManager {
  private ctx: AudioContext | null = null;
  private muted: boolean;

  constructor() {
    this.muted = this.loadMute();
    if (typeof window !== 'undefined') {
      const unlock = () => {
        this.unlock();
        if (this.ctx && this.ctx.state === 'running') {
          window.removeEventListener('pointerdown', unlock, true);
          window.removeEventListener('keydown', unlock, true);
        }
      };
      window.addEventListener('pointerdown', unlock, true);
      window.addEventListener('keydown', unlock, true);
    }
  }

  private unlock(): void {
    if (this.muted || typeof window === 'undefined') return;
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!this.ctx) {
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private loadMute(): boolean {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (!value) {
      this.unlock();
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MUTE_STORAGE_KEY, value ? '1' : '0');
      }
    } catch {
      // Ignore storage errors
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx) {
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
      // Do not queue sounds at t=0 while suspended (prevents audio burst on first click)
      return null;
    }
    return this.ctx.state === 'running' ? this.ctx : null;
  }

  play(kind: SoundKind): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime;

    switch (kind) {
      case 'move':
        this.woodTap(ctx, t, 195, 0.065, 0.22);
        break;
      case 'capture':
        this.woodTap(ctx, t, 260, 0.08, 0.28);
        this.woodTap(ctx, t + 0.032, 140, 0.075, 0.24);
        break;
      case 'castle':
        this.woodTap(ctx, t, 190, 0.06, 0.22);
        this.woodTap(ctx, t + 0.085, 225, 0.065, 0.24);
        break;
      case 'check':
        this.tone(ctx, t, 660, 440, 0.14, 'triangle', 0.18);
        this.woodTap(ctx, t, 220, 0.06, 0.18);
        break;
      case 'promote':
        this.tone(ctx, t, 440, 660, 0.12, 'triangle', 0.16);
        this.tone(ctx, t + 0.08, 660, 880, 0.16, 'sine', 0.16);
        break;
      case 'drop_warning':
        this.tone(ctx, t, 310, 260, 0.16, 'sawtooth', 0.09);
        break;
      case 'drop':
        // Deep downward trapdoor collapse rumble + thud
        this.tone(ctx, t, 190, 42, 0.48, 'sawtooth', 0.24);
        this.tone(ctx, t + 0.04, 120, 32, 0.52, 'triangle', 0.26);
        this.noiseBurst(ctx, t + 0.05, 0.34, 0.14);
        break;
      case 'offer':
        this.tone(ctx, t, 523.25, 523.25, 0.1, 'sine', 0.12);
        this.tone(ctx, t + 0.11, 659.25, 659.25, 0.14, 'sine', 0.12);
        break;
      case 'gameover':
        this.tone(ctx, t, 523.25, 523.25, 0.15, 'triangle', 0.16);
        this.tone(ctx, t + 0.14, 392.0, 392.0, 0.24, 'triangle', 0.16);
        break;
    }
  }

  private woodTap(ctx: AudioContext, start: number, freq: number, dur: number, gainPeak: number): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.45, start + dur);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.01);
  }

  private tone(
    ctx: AudioContext,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    type: OscillatorType,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur);
    }
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private noiseBurst(ctx: AudioContext, start: number, dur: number, gainPeak: number): void {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < frames; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(480, start);
    filter.frequency.exponentialRampToValueAtTime(90, start + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(start);
    src.stop(start + dur + 0.02);
  }
}

export const sound = new SoundManager();
