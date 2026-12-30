/**
 * Hybrid Web Audio sound manager:
 * - "soul" (default): warm 70s soul-funk Web Audio instruments (muted P-bass, Fender Rhodes/Wurlitzer
 *   chords, mellow horn swell, smooth tape-stop drop — zero harsh sawtooth)
 * - "acid": Colin McRae Rally 2.0 inspired UK acid house (liquid TB-303 resonant slides, TR-909 kicks,
 *   rave minor-7th stabs, crisp menu chimes)
 * - "piano": lazy-loaded Lichess Piano MP3 sample pack (AGPL-3.0-or-later, Enigmahack), volume-matched
 * - "classic": minimal wooden tap + soft tone synth
 *
 * All outputs route through masterGain -> DynamicsCompressorNode -> destination so:
 * - toggling Mute immediately silences any in-flight sound;
 * - chords and overlapping cues never clip;
 * - sample and synth packs sit at matched perceived loudness.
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

export type SoundPack = 'soul' | 'acid' | 'piano' | 'classic';

export const SOUND_PACK_ORDER: readonly SoundPack[] = ['soul', 'acid', 'piano', 'classic'];

export const SOUND_PACK_LABELS: Record<SoundPack, string> = {
  soul: '70s Soul',
  acid: 'Acid House',
  piano: 'Piano (Lichess)',
  classic: 'Classic',
};

const MUTE_STORAGE_KEY = 'c960td_muted';
const PACK_STORAGE_KEY = 'c960td_sound_pack';
const FAILED_FETCH_COOLDOWN_MS = 60_000;

const PIANO_FILES: Record<Exclude<SoundKind, 'castle'>, string> = {
  move: './sounds/piano/Move.mp3',
  capture: './sounds/piano/Capture.mp3',
  check: './sounds/piano/Check.mp3',
  promote: './sounds/piano/GenericNotify.mp3',
  drop_warning: './sounds/piano/LowTime.mp3',
  drop: './sounds/piano/Explosion.mp3',
  offer: './sounds/piano/GenericNotify.mp3',
  gameover: './sounds/piano/Victory.mp3',
};

class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted: boolean;
  private pack: SoundPack;
  private previewToken = 0;
  private readonly sampleCache = new Map<string, AudioBuffer>();
  private readonly sampleLoading = new Map<string, Promise<AudioBuffer | null>>();
  private readonly sampleFailedAt = new Map<string, number>();

  constructor() {
    this.muted = this.loadMute();
    this.pack = this.loadPack();
    if (typeof window !== 'undefined') {
      const unlockEvents: ReadonlyArray<keyof WindowEventMap> = ['pointerdown', 'touchend', 'click', 'keydown'];
      const onGesture = () => {
        if (this.muted) return;
        void this.ensureRunningAsync().then((ctx) => {
          if (!ctx) return;
          for (const ev of unlockEvents) {
            window.removeEventListener(ev, onGesture, true);
          }
          if (this.pack === 'piano') {
            this.preloadPiano(ctx);
          }
        });
      };
      for (const ev of unlockEvents) {
        window.addEventListener(ev, onGesture, true);
      }
    }
  }

  private getOrCreateGraph(): { ctx: AudioContext; out: GainNode } | null {
    if (typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx) {
      this.ctx = new Ctor();
      const master = this.ctx.createGain();
      master.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-12, this.ctx.currentTime);
      comp.knee.setValueAtTime(14, this.ctx.currentTime);
      comp.ratio.setValueAtTime(6, this.ctx.currentTime);
      comp.attack.setValueAtTime(0.004, this.ctx.currentTime);
      comp.release.setValueAtTime(0.14, this.ctx.currentTime);
      master.connect(comp);
      comp.connect(this.ctx.destination);
      this.masterGain = master;
    }
    return this.masterGain ? { ctx: this.ctx, out: this.masterGain } : null;
  }

  private async ensureRunningAsync(): Promise<AudioContext | null> {
    if (this.muted) return null;
    const graph = this.getOrCreateGraph();
    if (!graph) return null;
    const { ctx } = graph;
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch {
        return null;
      }
    }
    return ctx.state === 'running' ? ctx : null;
  }

  private ensureContextSync(): { ctx: AudioContext; out: GainNode } | null {
    if (this.muted) return null;
    const graph = this.getOrCreateGraph();
    if (!graph) return null;
    const { ctx } = graph;
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
      return null;
    }
    return graph;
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
      if (saved === 'soul' || saved === 'acid' || saved === 'piano' || saved === 'classic') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'soul';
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
    if (next === 'piano' && !this.muted) {
      void this.ensureRunningAsync().then((ctx) => {
        if (ctx && this.pack === 'piano') this.preloadPiano(ctx);
      });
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
    const token = ++this.previewToken;
    const targetPack = this.pack;
    void this.ensureRunningAsync().then(async (ctx) => {
      if (!ctx || this.muted || this.previewToken !== token || this.pack !== targetPack || !this.masterGain) {
        return;
      }
      if (targetPack === 'piano') {
        const buf = await this.loadSample(ctx, PIANO_FILES.capture);
        if (this.muted || this.previewToken !== token || this.pack !== 'piano' || !this.masterGain) return;
        if (buf) this.playBuffer(ctx, this.masterGain, buf, ctx.currentTime, 0.36, 1);
        else this.playSoul(ctx, this.masterGain, 'capture');
        return;
      }
      if (targetPack === 'classic') {
        this.playClassic(ctx, this.masterGain, 'capture');
      } else if (targetPack === 'acid') {
        this.playAcid(ctx, this.masterGain, 'capture');
      } else {
        this.playSoul(ctx, this.masterGain, 'capture');
      }
    });
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(value ? 0 : 1, now);
    }
    if (!value) {
      void this.ensureRunningAsync().then((ctx) => {
        if (ctx && !this.muted && this.pack === 'piano') {
          this.preloadPiano(ctx);
        }
      });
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

  private preloadPiano(ctx: AudioContext): void {
    for (const url of new Set(Object.values(PIANO_FILES))) {
      void this.loadSample(ctx, url);
    }
  }

  private loadSample(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    const cached = this.sampleCache.get(url);
    if (cached) return Promise.resolve(cached);
    const failedAt = this.sampleFailedAt.get(url);
    if (failedAt !== undefined && Date.now() - failedAt < FAILED_FETCH_COOLDOWN_MS) {
      return Promise.resolve(null);
    }
    const pending = this.sampleLoading.get(url);
    if (pending) return pending;

    const job = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          this.sampleFailedAt.set(url, Date.now());
          return null;
        }
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.sampleFailedAt.delete(url);
        this.sampleCache.set(url, decoded);
        return decoded;
      } catch {
        this.sampleFailedAt.set(url, Date.now());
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
    out: AudioNode,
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
    gain.connect(out);
    src.start(start);
  }

  play(kind: SoundKind): void {
    if (this.muted) return;
    const syncGraph = this.ensureContextSync();
    if (syncGraph) {
      this.dispatchPlay(syncGraph.ctx, syncGraph.out, kind);
      return;
    }
    void this.ensureRunningAsync().then((ctx) => {
      if (ctx && !this.muted && this.masterGain) {
        this.dispatchPlay(ctx, this.masterGain, kind);
      }
    });
  }

  private dispatchPlay(ctx: AudioContext, out: AudioNode, kind: SoundKind): void {
    if (this.pack === 'piano') {
      if (this.playPiano(ctx, out, kind)) return;
      this.playSoul(ctx, out, kind);
      return;
    }
    if (this.pack === 'classic') {
      this.playClassic(ctx, out, kind);
      return;
    }
    if (this.pack === 'acid') {
      this.playAcid(ctx, out, kind);
      return;
    }
    this.playSoul(ctx, out, kind);
  }

  /* ---------- Acid House (CMR2 / TB-303 / TR-909 Synth Pack) ---------- */

  private playAcid(ctx: AudioContext, out: AudioNode, kind: SoundKind): void {
    const t = ctx.currentTime;

    switch (kind) {
      case 'move':
        // Tight TR-909 kick-rim + tiny liquid 303 cursor blip
        this.kick909(ctx, out, t, 145, 52, 0.065, 0.22);
        this.acid303(ctx, out, t + 0.004, 164.81, 130.81, 0.055, 880, 260, 5.2, 0.09);
        break;

      case 'capture':
        // Classic liquid TB-303 resonant bass squelch over tight 909 kick + hi-hat snap
        this.kick909(ctx, out, t, 135, 48, 0.08, 0.22);
        this.acid303(ctx, out, t + 0.006, 110.0, 82.41, 0.145, 1650, 240, 7.2, 0.17);
        this.hihat909(ctx, out, t, 0.032, 0.055);
        break;

      case 'castle':
        // Two-step 303 octave acid slide + crisp 909 closed/open hat shuffle
        this.acid303(ctx, out, t, 82.41, 82.41, 0.085, 950, 320, 6.0, 0.15);
        this.hihat909(ctx, out, t, 0.025, 0.05);
        this.acid303(ctx, out, t + 0.09, 164.81, 123.47, 0.13, 1850, 340, 6.8, 0.17);
        this.hihat909(ctx, out, t + 0.09, 0.055, 0.065);
        break;

      case 'check':
        // UK acid house minor-7th rave chord stab (Em7) + 909 kick
        this.kick909(ctx, out, t, 150, 50, 0.085, 0.22);
        this.houseChord(ctx, out, t, [329.63, 392.0, 493.88, 587.33], 0.2, 1850, 380, 4.4, 0.15);
        break;

      case 'promote': {
        // Rising 5-step TB-303 acid arpeggio progressively opening the filter cutoff
        const seq = [164.81, 196.0, 220.0, 246.94, 329.63];
        seq.forEach((f, i) => {
          const cut = 780 + i * 380;
          this.acid303(ctx, out, t + i * 0.052, f, f * 1.03, 0.095, cut, 300, 6.5, 0.14);
        });
        break;
      }

      case 'drop_warning':
        // Rally-countdown 909 + 303 bass double-pulse
        this.kick909(ctx, out, t, 125, 48, 0.09, 0.2);
        this.acid303(ctx, out, t, 82.41, 82.41, 0.1, 1150, 260, 6.2, 0.14);
        this.acid303(ctx, out, t + 0.13, 77.78, 73.42, 0.13, 1300, 240, 6.8, 0.16);
        break;

      case 'drop':
        // Massive 909 sub-drop + liquid 303 resonant pitch dive + breakbeat noise sweep
        this.kick909(ctx, out, t, 125, 28, 0.56, 0.3);
        this.acid303(ctx, out, t, 220.0, 36.0, 0.5, 1950, 120, 7.0, 0.16);
        this.acid303(ctx, out, t + 0.02, 164.81, 29.0, 0.48, 1500, 110, 6.2, 0.14);
        this.softBrush(ctx, out, t + 0.03, 0.36, 950, 110, 0.14);
        break;

      case 'offer':
        // Crisp late-90s CMR2 rally menu two-tone confirm chime
        this.tone(ctx, out, t, 659.25, 659.25, 0.085, 'sine', 0.12);
        this.tone(ctx, out, t + 0.09, 987.77, 987.77, 0.14, 'sine', 0.12);
        break;

      case 'gameover':
        // UK acid house turnaround stab (Em9 -> Am9) + 909 downbeat + 303 resolve
        this.kick909(ctx, out, t, 140, 46, 0.11, 0.22);
        this.houseChord(ctx, out, t, [329.63, 392.0, 493.88, 659.25], 0.14, 1500, 380, 3.8, 0.12);
        this.kick909(ctx, out, t + 0.15, 125, 42, 0.24, 0.24);
        this.acid303(ctx, out, t + 0.15, 110.0, 82.41, 0.38, 1450, 220, 5.5, 0.15);
        this.houseChord(ctx, out, t + 0.15, [220.0, 261.63, 329.63, 493.88], 0.44, 1400, 320, 3.2, 0.14);
        break;
    }
  }

  /** Tight TR-909 punchy kick/click drum. */
  private kick909(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, f1), start + dur);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.015);
  }

  /** Liquid TB-303 squelch voice (square + triangle blend through resonant lowpass envelope). */
  private acid303(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    cutoffStart: number,
    cutoffEnd: number,
    q: number,
    gainPeak: number,
  ): void {
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    const mixB = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    // Square + triangle blend gives classic hollow 303 liquid squelch without harsh high-end sawtooth buzz
    oscA.type = 'square';
    oscA.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) oscA.frequency.exponentialRampToValueAtTime(Math.max(24, f1), start + dur);

    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) oscB.frequency.exponentialRampToValueAtTime(Math.max(24, f1), start + dur);
    mixB.gain.setValueAtTime(0.7, start);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffStart, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(80, cutoffEnd), start + dur);
    filter.Q.setValueAtTime(q, start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    oscA.connect(filter);
    oscB.connect(mixB);
    mixB.connect(filter);
    filter.connect(gain);
    gain.connect(out);

    oscA.start(start);
    oscB.start(start);
    oscA.stop(start + dur + 0.02);
    oscB.stop(start + dur + 0.02);
  }

  /** Resonant UK house minor-7th chord stab. */
  private houseChord(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    freqs: readonly number[],
    dur: number,
    cutoffStart: number,
    cutoffEnd: number,
    q: number,
    totalGain: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffStart, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(120, cutoffEnd), start + dur);
    filter.Q.setValueAtTime(q, start);

    const perVoice = totalGain / Math.sqrt(Math.max(1, freqs.length));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(perVoice, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(out);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'triangle' : 'square';
      osc.frequency.setValueAtTime(f, start);
      osc.detune.setValueAtTime(idx % 2 === 0 ? -4 : 4, start);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    });
  }

  /** Crisp TR-909 high-passed metallic hi-hat tick. */
  private hihat909(ctx: AudioContext, out: AudioNode, start: number, dur: number, gainPeak: number): void {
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
    filter.frequency.setValueAtTime(5200, start);
    filter.Q.setValueAtTime(1.8, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(start);
    src.stop(start + dur + 0.015);
  }

  private playPiano(ctx: AudioContext, out: AudioNode, kind: SoundKind): boolean {
    const t = ctx.currentTime;
    if (kind === 'castle') {
      const moveUrl = PIANO_FILES.move;
      const buf = this.sampleCache.get(moveUrl);
      if (!buf) {
        void this.loadSample(ctx, moveUrl);
        return false;
      }
      this.playBuffer(ctx, out, buf, t, 0.36, 0.94);
      this.playBuffer(ctx, out, buf, t + 0.095, 0.36, 1.12);
      return true;
    }

    const url = PIANO_FILES[kind];
    const buf = this.sampleCache.get(url);
    if (!buf) {
      void this.loadSample(ctx, url);
      return false;
    }
    const vol = kind === 'drop' || kind === 'gameover' ? 0.32 : 0.36;
    const rate = kind === 'promote' ? 1.18 : 1;
    this.playBuffer(ctx, out, buf, t, vol, rate);
    return true;
  }

  /* ---------- 70s Soul / Warm Funk (Default Zero-Asset Pack) ---------- */

  private playSoul(ctx: AudioContext, out: AudioNode, kind: SoundKind): void {
    const t = ctx.currentTime;

    switch (kind) {
      case 'move':
        // Round palm-muted Fender P-bass pluck + soft woody tap
        this.pBass(ctx, out, t, 118, 68, 0.095, 0.24);
        this.softBrush(ctx, out, t, 0.024, 920, 420, 0.055);
        break;

      case 'capture':
        // Warm 70s Fender Rhodes / Wurlitzer double-stop over a muted P-bass bump (zero harsh buzz)
        this.pBass(ctx, out, t, 98, 55, 0.12, 0.22);
        this.rhodesChord(ctx, out, t + 0.008, [220.0, 277.18, 329.63, 392.0], 0.18, 0.13, 1250);
        this.softBrush(ctx, out, t, 0.028, 1280, 520, 0.05);
        break;

      case 'castle':
        // Silky 70s P-bass octave bounce ("boom-BOP") with warm Rhodes chord ghost
        this.pBass(ctx, out, t, 98.0, 82.4, 0.075, 0.2);
        this.pBass(ctx, out, t + 0.095, 196.0, 146.8, 0.13, 0.23);
        this.rhodesChord(ctx, out, t + 0.095, [293.66, 392.0, 493.88], 0.15, 0.09, 1300);
        break;

      case 'check':
        // Warm 70s Curtis-Mayfield style soulful Dm9 Rhodes + mellow horn swell
        this.pBass(ctx, out, t, 146.83, 73.42, 0.14, 0.19);
        this.warmHornChord(ctx, out, t, [293.66, 349.23, 440.0, 523.25, 659.25], 0.24, 0.14);
        break;

      case 'promote': {
        // Ascending soulful Rhodes / vibraphone Cmaj9 glide
        const notes = [523.25, 587.33, 659.25, 783.99, 987.77];
        notes.forEach((f, i) => {
          this.rhodesNote(ctx, out, t + i * 0.052, f, 0.26, 0.1);
        });
        break;
      }

      case 'drop_warning':
        // Deep muted P-bass heartbeat (E2 -> Eb2)
        this.pBass(ctx, out, t, 82.41, 78.0, 0.14, 0.22);
        this.pBass(ctx, out, t + 0.145, 77.78, 69.0, 0.18, 0.24);
        break;

      case 'drop':
        // Deep warm 70s sub-drop + smooth Rhodes analog tape-stop + dusty low thud
        this.pBass(ctx, out, t, 108, 30, 0.56, 0.3);
        this.tapeStopChord(ctx, out, t, [220.0, 261.63, 329.63, 392.0], 0.5, 0.13);
        this.softBrush(ctx, out, t + 0.03, 0.36, 420, 85, 0.14);
        break;

      case 'offer':
        // Warm Rhodes electric-piano major-9th chime
        this.rhodesNote(ctx, out, t, 523.25, 0.24, 0.1);
        this.rhodesNote(ctx, out, t + 0.095, 659.25, 0.28, 0.1);
        this.rhodesNote(ctx, out, t + 0.18, 783.99, 0.34, 0.085);
        break;

      case 'gameover':
        // Warm 70s soul turnaround: G13 pickup -> resolved Cmaj9 Rhodes + bass
        this.pBass(ctx, out, t, 98.0, 92.5, 0.13, 0.17);
        this.rhodesChord(ctx, out, t, [196.0, 246.94, 349.23, 440.0, 659.25], 0.15, 0.1, 1150);
        this.pBass(ctx, out, t + 0.15, 130.81, 65.41, 0.44, 0.22);
        this.rhodesChord(ctx, out, t + 0.15, [261.63, 329.63, 392.0, 493.88, 587.33], 0.52, 0.14, 1350);
        break;
    }
  }

  /** Warm Fender Precision bass pluck: sine fundamental + soft filtered triangle body. */
  private pBass(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    gainPeak: number,
  ): void {
    const sub = ctx.createOscillator();
    const body = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    sub.type = 'sine';
    sub.frequency.setValueAtTime(f0, start);
    sub.frequency.exponentialRampToValueAtTime(Math.max(26, f1), start + dur);

    body.type = 'triangle';
    body.frequency.setValueAtTime(f0, start);
    body.frequency.exponentialRampToValueAtTime(Math.max(26, f1), start + dur);

    const bodyMix = ctx.createGain();
    bodyMix.gain.setValueAtTime(0.45, start);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(720, f0 * 4.5), start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(110, f1 * 2.2), start + dur);
    filter.Q.setValueAtTime(1.1, start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    sub.connect(filter);
    body.connect(bodyMix);
    bodyMix.connect(filter);
    filter.connect(gain);
    gain.connect(out);

    sub.start(start);
    body.start(start);
    sub.stop(start + dur + 0.02);
    body.stop(start + dur + 0.02);
  }

  /** Warm Fender Rhodes electric-piano chord through a gentle lowpass envelope. */
  private rhodesChord(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    freqs: readonly number[],
    dur: number,
    totalGain: number,
    cutoffStart: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoffStart, start);
    filter.frequency.exponentialRampToValueAtTime(420, start + dur);
    filter.Q.setValueAtTime(1.2, start);

    const perVoice = totalGain / Math.sqrt(Math.max(1, freqs.length));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(perVoice, start + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(out);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, start);
      osc.detune.setValueAtTime(idx % 2 === 0 ? -3 : 3, start);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);

      // Gentle bell tine transient on attack only
      const tine = ctx.createOscillator();
      const tineGain = ctx.createGain();
      tine.type = 'triangle';
      tine.frequency.setValueAtTime(f * 2, start);
      tineGain.gain.setValueAtTime(0.001, start);
      tineGain.gain.linearRampToValueAtTime(0.28, start + 0.005);
      tineGain.gain.exponentialRampToValueAtTime(0.001, start + Math.min(0.065, dur * 0.4));
      tine.connect(tineGain);
      tineGain.connect(filter);
      tine.start(start);
      tine.stop(start + Math.min(0.08, dur * 0.45) + 0.01);
    });
  }

  /** Mellow 70s muted soul horn chord (triangle + sine, warm lowpass bloom — no harsh sawtooth). */
  private warmHornChord(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    freqs: readonly number[],
    dur: number,
    totalGain: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, start);
    filter.frequency.exponentialRampToValueAtTime(1250, start + 0.045);
    filter.frequency.exponentialRampToValueAtTime(520, start + dur);
    filter.Q.setValueAtTime(1.4, start);

    const perVoice = totalGain / Math.sqrt(Math.max(1, freqs.length));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(perVoice, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(out);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, start);
      osc.detune.setValueAtTime(idx % 2 === 0 ? -4 : 4, start);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    });
  }

  /** Smooth analog tape-stop pitch glide for the Trap Door collapse. */
  private tapeStopChord(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    freqs: readonly number[],
    dur: number,
    totalGain: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(780, start);
    filter.frequency.exponentialRampToValueAtTime(130, start + dur);
    filter.Q.setValueAtTime(1.5, start);

    const perVoice = totalGain / Math.sqrt(Math.max(1, freqs.length));
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(perVoice, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    filter.connect(gain);
    gain.connect(out);

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(28, f * 0.2), start + dur);
      osc.connect(filter);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  }

  private rhodesNote(
    ctx: AudioContext,
    out: AudioNode,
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
    tine.frequency.setValueAtTime(freq * 2, start);

    bodyGain.gain.setValueAtTime(0.001, start);
    bodyGain.gain.linearRampToValueAtTime(gainPeak, start + 0.009);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    tineGain.gain.setValueAtTime(0.001, start);
    tineGain.gain.linearRampToValueAtTime(gainPeak * 0.22, start + 0.005);
    tineGain.gain.exponentialRampToValueAtTime(0.001, start + Math.min(0.075, dur * 0.32));

    body.connect(bodyGain);
    tine.connect(tineGain);
    bodyGain.connect(out);
    tineGain.connect(out);

    body.start(start);
    tine.start(start);
    body.stop(start + dur + 0.02);
    tine.stop(start + Math.min(0.09, dur * 0.4) + 0.01);
  }

  /** Soft dusty brushed percussion transient (warm lowpass, zero bright hiss). */
  private softBrush(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    dur: number,
    f0: number,
    f1: number,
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
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(f0, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, f1), start + dur);
    filter.Q.setValueAtTime(1.0, start);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(start);
    src.stop(start + dur + 0.015);
  }

  /* ---------- Classic (Original Minimal Synth Pack) ---------- */

  private playClassic(ctx: AudioContext, out: AudioNode, kind: SoundKind): void {
    const t = ctx.currentTime;

    switch (kind) {
      case 'move':
        this.woodTap(ctx, out, t, 195, 0.065, 0.24);
        break;
      case 'capture':
        this.woodTap(ctx, out, t, 260, 0.08, 0.26);
        this.woodTap(ctx, out, t + 0.032, 140, 0.075, 0.22);
        break;
      case 'castle':
        this.woodTap(ctx, out, t, 190, 0.06, 0.24);
        this.woodTap(ctx, out, t + 0.085, 225, 0.065, 0.24);
        break;
      case 'check':
        this.tone(ctx, out, t, 660, 440, 0.14, 'triangle', 0.17);
        this.woodTap(ctx, out, t, 220, 0.06, 0.17);
        break;
      case 'promote':
        this.tone(ctx, out, t, 440, 660, 0.12, 'triangle', 0.16);
        this.tone(ctx, out, t + 0.08, 660, 880, 0.16, 'sine', 0.16);
        break;
      case 'drop_warning':
        this.tone(ctx, out, t, 310, 260, 0.16, 'triangle', 0.1);
        break;
      case 'drop':
        this.tone(ctx, out, t, 190, 42, 0.48, 'triangle', 0.24);
        this.tone(ctx, out, t + 0.04, 120, 32, 0.52, 'sine', 0.26);
        this.softBrush(ctx, out, t + 0.05, 0.34, 420, 85, 0.12);
        break;
      case 'offer':
        this.tone(ctx, out, t, 523.25, 523.25, 0.1, 'sine', 0.12);
        this.tone(ctx, out, t + 0.11, 659.25, 659.25, 0.14, 'sine', 0.12);
        break;
      case 'gameover':
        this.tone(ctx, out, t, 523.25, 523.25, 0.15, 'triangle', 0.16);
        this.tone(ctx, out, t + 0.14, 392.0, 392.0, 0.24, 'triangle', 0.16);
        break;
    }
  }

  private woodTap(
    ctx: AudioContext,
    out: AudioNode,
    start: number,
    freq: number,
    dur: number,
    gainPeak: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.45, start + dur);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(gainPeak, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.01);
  }

  private tone(
    ctx: AudioContext,
    out: AudioNode,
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
    gain.connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }
}

export const sound = new SoundManager();
