/**
 * Hybrid Web Audio sound manager:
 * - "funk" (default): zero-asset funky Web Audio synth (slap bass, wah-clav, brass stabs, vinyl-brake drop)
 * - "sfx": lazy-loaded Lichess SFX MP3 sample pack (AGPL-3.0-or-later, Enigmahack)
 * - "classic": minimal wooden tap + tone Web Audio synth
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

export type SoundPack = 'funk' | 'sfx' | 'classic';

export const SOUND_PACK_ORDER: readonly SoundPack[] = ['funk', 'sfx', 'classic'];

export const SOUND_PACK_LABELS: Record<SoundPack, string> = {
  funk: 'Funk',
  sfx: 'SFX (Lichess)',
  classic: 'Classic',
};

const MUTE_STORAGE_KEY = 'c960td_muted';
const PACK_STORAGE_KEY = 'c960td_sound_pack';

const SFX_FILES: Record<Exclude<SoundKind, 'castle'>, string> = {
  move: './sounds/sfx/Move.mp3',
  capture: './sounds/sfx/Capture.mp3',
  check: './sounds/sfx/Check.mp3',
  promote: './sounds/sfx/GenericNotify.mp3',
  drop_warning: './sounds/sfx/LowTime.mp3',
  drop: './sounds/sfx/Explosion.mp3',
  offer: './sounds/sfx/GenericNotify.mp3',
  gameover: './sounds/sfx/Victory.mp3',
};

class SoundManager {
  private ctx: AudioContext | null = null;
  private muted: boolean;
  private pack: SoundPack;
  private readonly sampleCache = new Map<string, AudioBuffer>();
  private readonly sampleLoading = new Map<string, Promise<AudioBuffer | null>>();

  constructor() {
    this.muted = this.loadMute();
    this.pack = this.loadPack();
    if (typeof window !== 'undefined') {
      const unlock = () => {
        this.unlock();
        if (this.ctx && this.ctx.state === 'running') {
          window.removeEventListener('pointerdown', unlock, true);
          window.removeEventListener('keydown', unlock, true);
          if (this.pack === 'sfx') {
            this.preloadSfx();
          }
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

  private loadPack(): SoundPack {
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(PACK_STORAGE_KEY) : null;
      if (saved === 'funk' || saved === 'sfx' || saved === 'classic') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'funk';
  }

  isMuted(): boolean {
    return this.muted;
  }

  getPack(): SoundPack {
    return this.pack;
  }

  getPackLabel(): string {
    return SOUND_PACK_LABELS[this.pack];
  }

  setPack(next: SoundPack): void {
    this.pack = next;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(PACK_STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage errors
    }
    if (next === 'sfx') {
      this.preloadSfx();
    }
  }

  cyclePack(): SoundPack {
    const idx = SOUND_PACK_ORDER.indexOf(this.pack);
    const next = SOUND_PACK_ORDER[(idx + 1) % SOUND_PACK_ORDER.length];
    this.setPack(next);
    this.previewCurrentPack();
    return next;
  }

  private previewCurrentPack(): void {
    if (this.muted) return;
    this.unlock();
    if (this.pack === 'sfx') {
      const ctx = this.ensureContext();
      if (!ctx) return;
      void this.loadSample(ctx, SFX_FILES.capture).then((buf) => {
        if (this.pack !== 'sfx' || this.muted) return;
        if (buf) this.playBuffer(ctx, buf, ctx.currentTime, 0.78, 1);
        else this.playFunk(ctx, 'capture');
      });
      return;
    }
    this.play('capture');
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (!value) {
      this.unlock();
      if (this.pack === 'sfx') {
        this.preloadSfx();
      }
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

  private preloadSfx(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    for (const url of new Set(Object.values(SFX_FILES))) {
      void this.loadSample(ctx, url);
    }
  }

  private loadSample(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    const cached = this.sampleCache.get(url);
    if (cached) return Promise.resolve(cached);
    const pending = this.sampleLoading.get(url);
    if (pending) return pending;

    const job = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.sampleCache.set(url, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.sampleLoading.delete(url);
      }
    })();

    this.sampleLoading.set(url, job);
    return job;
  }

  private playBuffer(
    ctx: AudioContext,
    buf: AudioBuffer,
    start: number,
    gainVal: number,
    playbackRate: number,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.setValueAtTime(playbackRate, start);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainVal, start);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(start);
  }

  play(kind: SoundKind): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (this.pack === 'sfx') {
      if (this.playSfx(ctx, kind)) return;
      // Graceful fallback while sample decodes or offline
      this.playFunk(ctx, kind);
      return;
    }

    if (this.pack === 'classic') {
      this.playClassic(ctx, kind);
      return;
    }

    this.playFunk(ctx, kind);
  }

  private playSfx(ctx: AudioContext, kind: SoundKind): boolean {
    const t = ctx.currentTime;
    if (kind === 'castle') {
      const moveUrl = SFX_FILES.move;
      const buf = this.sampleCache.get(moveUrl);
      if (!buf) {
        void this.loadSample(ctx, moveUrl);
        return false;
      }
      this.playBuffer(ctx, buf, t, 0.76, 0.96);
      this.playBuffer(ctx, buf, t + 0.088, 0.76, 1.15);
      return true;
    }

    const url = SFX_FILES[kind];
    const buf = this.sampleCache.get(url);
    if (!buf) {
      void this.loadSample(ctx, url);
      return false;
    }
    const vol = kind === 'drop' || kind === 'gameover' ? 0.72 : 0.78;
    const rate = kind === 'promote' ? 1.22 : 1;
    this.playBuffer(ctx, buf, t, vol, rate);
    return true;
  }

  /* ---------- Funk (Default Zero-Asset Synth Pack) ---------- */

  private playFunk(ctx: AudioContext, kind: SoundKind): void {
    const t = ctx.currentTime;

    switch (kind) {
      case 'move':
        // Punchy slap-bass thump + crisp percussive rim click
        this.slapThump(ctx, t, 175, 72, 0.075, 0.25);
        this.bandNoise(ctx, t, 0.022, 1650, 680, 3.2, 0.09);
        break;

      case 'capture':
        // Funk wah-clavinet chop + slap punch
        this.slapThump(ctx, t, 145, 62, 0.09, 0.24);
        this.wahClav(ctx, t, [164.81, 246.94, 329.63], 0.11, 2800, 460, 0.12);
        this.bandNoise(ctx, t, 0.032, 2400, 900, 2.4, 0.11);
        break;

      case 'castle':
        // Syncopated bass double-pop ("ba-DUM!")
        this.slapThump(ctx, t, 130, 78, 0.055, 0.19);
        this.slapThump(ctx, t + 0.082, 220, 102, 0.095, 0.26);
        this.wahClav(ctx, t + 0.082, [220, 329.63], 0.085, 2200, 620, 0.09);
        break;

      case 'check':
        // Tight brassy minor-7th funk horn stab (Dm7)
        this.brassStab(ctx, t, [293.66, 349.23, 440.0, 523.25], 0.18, 0.11);
        this.slapThump(ctx, t, 190, 88, 0.06, 0.18);
        break;

      case 'promote': {
        // Snappy ascending C-minor pentatonic funk synth run
        const notes = [523.25, 622.25, 783.99, 932.33, 1046.5];
        notes.forEach((f, i) => {
          this.wahClav(ctx, t + i * 0.045, [f], 0.09, 3200, 950, 0.11);
        });
        break;
      }

      case 'drop_warning':
        // Syncopated low muted funk bass tension pulse (G2 -> Gb2)
        this.slapThump(ctx, t, 110, 98, 0.11, 0.2);
        this.slapThump(ctx, t + 0.115, 102, 88, 0.14, 0.22);
        break;

      case 'drop':
        // 808 sub-drop + turntable vinyl-brake pitch fall + resonant rubble
        this.slapThump(ctx, t, 125, 28, 0.56, 0.32);
        this.vinylBrake(ctx, t, [220, 277.18, 329.63], 0.48, 0.11);
        this.bandNoise(ctx, t + 0.03, 0.38, 760, 95, 2.2, 0.18);
        break;

      case 'offer':
        // Warm Rhodes electric-piano major-9th chime
        this.rhodesNote(ctx, t, 523.25, 0.22, 0.11);
        this.rhodesNote(ctx, t + 0.085, 659.25, 0.26, 0.11);
        this.rhodesNote(ctx, t + 0.16, 783.99, 0.3, 0.09);
        break;

      case 'gameover':
        // Funk turnaround cadence: short G9 stab -> warm resolved Cmaj9
        this.brassStab(ctx, t, [196.0, 246.94, 349.23, 440.0], 0.11, 0.09);
        this.rhodesNote(ctx, t + 0.13, 261.63, 0.42, 0.12);
        this.rhodesNote(ctx, t + 0.13, 329.63, 0.42, 0.10);
        this.rhodesNote(ctx, t + 0.13, 392.0, 0.42, 0.09);
        this.rhodesNote(ctx, t + 0.13, 587.33, 0.42, 0.08);
        break;
    }
  }

  private slapThump(
    ctx: AudioContext,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f0, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, f1), start + dur);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(f0 * 4.2, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(90, f1 * 2.1), start + dur);
    filter.Q.setValueAtTime(2.6, start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.015);
  }

  private wahClav(
    ctx: AudioContext,
    start: number,
    freqs: readonly number[],
    dur: number,
    cutoffStart: number,
    cutoffEnd: number,
    gainPerVoice: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(cutoffStart, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(120, cutoffEnd), start + dur);
    filter.Q.setValueAtTime(4.8, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPerVoice * Math.min(2.2, freqs.length), start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(ctx.destination);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, start);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.015);
    }
  }

  private brassStab(
    ctx: AudioContext,
    start: number,
    freqs: readonly number[],
    dur: number,
    gainPeak: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(340, start);
    filter.frequency.exponentialRampToValueAtTime(2700, start + 0.028);
    filter.frequency.exponentialRampToValueAtTime(620, start + dur);
    filter.Q.setValueAtTime(2.2, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(ctx.destination);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, start);
      osc.detune.setValueAtTime((idx % 2 === 0 ? -5 : 5), start);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    });
  }

  private vinylBrake(
    ctx: AudioContext,
    start: number,
    freqs: readonly number[],
    dur: number,
    gainPeak: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600, start);
    filter.frequency.exponentialRampToValueAtTime(110, start + dur);
    filter.Q.setValueAtTime(3.0, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(ctx.destination);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(26, f * 0.16), start + dur);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  }

  private rhodesNote(
    ctx: AudioContext,
    start: number,
    freq: number,
    dur: number,
    gainPeak: number,
  ): void {
    const body = ctx.createOscillator();
    const tine = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    const tineGain = ctx.createGain();

    body.type = 'sine';
    body.frequency.setValueAtTime(freq, start);
    tine.type = 'triangle';
    tine.frequency.setValueAtTime(freq * 3, start);

    bodyGain.gain.setValueAtTime(0.001, start);
    bodyGain.gain.linearRampToValueAtTime(gainPeak, start + 0.008);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    tineGain.gain.setValueAtTime(0.001, start);
    tineGain.gain.linearRampToValueAtTime(gainPeak * 0.25, start + 0.004);
    tineGain.gain.exponentialRampToValueAtTime(0.001, start + Math.min(0.08, dur * 0.35));

    body.connect(bodyGain);
    tine.connect(tineGain);
    bodyGain.connect(ctx.destination);
    tineGain.connect(ctx.destination);

    body.start(start);
    tine.start(start);
    body.stop(start + dur + 0.02);
    tine.stop(start + Math.min(0.09, dur * 0.4) + 0.01);
  }

  private bandNoise(
    ctx: AudioContext,
    start: number,
    dur: number,
    f0: number,
    f1: number,
    q: number,
    gainPeak: number,
  ): void {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < frames; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(f0, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, f1), start + dur);
    filter.Q.setValueAtTime(q, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(start);
    src.stop(start + dur + 0.015);
  }

  /* ---------- Classic (Original Minimal Synth Pack) ---------- */

  private playClassic(ctx: AudioContext, kind: SoundKind): void {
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
