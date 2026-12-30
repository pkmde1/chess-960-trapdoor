/**
 * Deterministic Web Audio sound manager backed by pure PCM synthesis (soundSynth.ts).
 *
 * Three cohesive zero-network sound sets, loudness-matched across every cue:
 * - "funk" (default): Victor Wooten "Funky D" 70s slap bass in D
 * - "acid": High-octane Colin McRae Rally 2.0 intro vibes (138 BPM TB-303 + TR-909 + rave stabs)
 * - "vanilla": Dry weighted wooden chess pieces on a walnut board
 *
 * Outputs route through masterGain -> DynamicsCompressorNode -> destination so:
 * - toggling Mute immediately silences any in-flight sound;
 * - rapid moves and overlapping cues never clip;
 * - switching packs plays a clean non-overlapping preview with zero network latency.
 */

import {
  ALL_SOUND_KINDS,
  renderSoundCue,
  SOUND_PACK_LABELS,
  SOUND_PACK_ORDER,
  SYNTH_SAMPLE_RATE,
  type SoundKind,
  type SoundPack,
} from './soundSynth';

export { SOUND_PACK_LABELS, SOUND_PACK_ORDER, type SoundKind, type SoundPack };

const MUTE_STORAGE_KEY = 'c960td_muted';
const PACK_STORAGE_KEY = 'c960td_sound_pack';
const MASTER_VOLUME = 0.72;

class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted: boolean;
  private pack: SoundPack;
  private previewToken = 0;
  private previewSource: AudioBufferSourceNode | null = null;
  private readonly bufferCache = new Map<string, AudioBuffer>();
  private readonly prewarmedPacks = new Set<SoundPack>();

  constructor() {
    this.muted = this.loadMute();
    this.pack = this.loadPack();
    if (typeof window !== 'undefined') {
      const unlockEvents: ReadonlyArray<keyof WindowEventMap> = ['pointerdown', 'touchend', 'click', 'keydown'];
      const onGesture = () => {
        if (this.muted) return;
        if (this.ctx && this.ctx.state === 'running') {
          this.schedulePrewarm(this.pack);
          return;
        }
        void this.ensureRunningAsync().then((ctx) => {
          if (ctx) this.schedulePrewarm(this.pack);
        });
      };
      for (const ev of unlockEvents) {
        window.addEventListener(ev, onGesture, { capture: true, passive: true });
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
      master.gain.setValueAtTime(this.muted ? 0 : MASTER_VOLUME, this.ctx.currentTime);
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-6, this.ctx.currentTime);
      comp.knee.setValueAtTime(10, this.ctx.currentTime);
      comp.ratio.setValueAtTime(8, this.ctx.currentTime);
      comp.attack.setValueAtTime(0.002, this.ctx.currentTime);
      comp.release.setValueAtTime(0.12, this.ctx.currentTime);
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
      if (saved === 'funk' || saved === 'acid' || saved === 'vanilla') return saved;
      if (saved === 'classic') return 'vanilla';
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
    if (!this.muted && this.ctx && this.ctx.state === 'running') {
      this.schedulePrewarm(next);
    }
  }

  cyclePack(): SoundPack {
    const idx = SOUND_PACK_ORDER.indexOf(this.pack);
    const next = SOUND_PACK_ORDER[(idx + 1) % SOUND_PACK_ORDER.length];
    this.setPack(next);
    this.previewCurrentPack();
    return next;
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (value) this.stopPreview();
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(value ? 0 : MASTER_VOLUME, now);
    }
    if (!value) {
      void this.ensureRunningAsync().then((ctx) => {
        if (ctx && !this.muted) this.schedulePrewarm(this.pack);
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

  private getBuffer(ctx: AudioContext, pack: SoundPack, kind: SoundKind): AudioBuffer {
    const key = `${pack}:${kind}`;
    const existing = this.bufferCache.get(key);
    if (existing) return existing;

    const pcm = renderSoundCue(pack, kind, SYNTH_SAMPLE_RATE);
    const buf = ctx.createBuffer(1, pcm.length, SYNTH_SAMPLE_RATE);
    buf.getChannelData(0).set(pcm);
    this.bufferCache.set(key, buf);
    return buf;
  }

  /** Lazily warm the active pack's remaining cues across macrotasks so first move has zero synth lag. */
  private schedulePrewarm(pack: SoundPack): void {
    if (this.prewarmedPacks.has(pack) || !this.ctx) return;
    this.prewarmedPacks.add(pack);
    const ctx = this.ctx;
    let idx = 0;
    const step = () => {
      if (idx >= ALL_SOUND_KINDS.length || this.ctx !== ctx) return;
      const kind = ALL_SOUND_KINDS[idx++];
      if (!this.bufferCache.has(`${pack}:${kind}`)) {
        this.getBuffer(ctx, pack, kind);
      }
      if (idx < ALL_SOUND_KINDS.length) {
        setTimeout(step, 8);
      }
    };
    setTimeout(step, 0);
  }

  private stopPreview(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {
        // Already ended
      }
      this.previewSource = null;
    }
  }

  private previewCurrentPack(): void {
    if (this.muted) return;
    const token = ++this.previewToken;
    const targetPack = this.pack;
    const syncGraph = this.ensureContextSync();
    if (syncGraph) {
      this.playPreviewNow(syncGraph.ctx, syncGraph.out, targetPack);
      return;
    }
    void this.ensureRunningAsync().then((ctx) => {
      if (!ctx || this.muted || this.previewToken !== token || this.pack !== targetPack || !this.masterGain) {
        return;
      }
      this.playPreviewNow(ctx, this.masterGain, targetPack);
    });
  }

  private playPreviewNow(ctx: AudioContext, out: AudioNode, pack: SoundPack): void {
    this.stopPreview();
    const src = this.startBuffer(ctx, out, pack, 'capture');
    this.previewSource = src;
    src.onended = () => {
      if (this.previewSource === src) this.previewSource = null;
    };
    this.schedulePrewarm(pack);
  }

  private startBuffer(ctx: AudioContext, out: AudioNode, pack: SoundPack, kind: SoundKind): AudioBufferSourceNode {
    const buf = this.getBuffer(ctx, pack, kind);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    src.start(ctx.currentTime);
    return src;
  }

  play(kind: SoundKind): void {
    if (this.muted) return;
    const syncGraph = this.ensureContextSync();
    if (syncGraph) {
      this.startBuffer(syncGraph.ctx, syncGraph.out, this.pack, kind);
      return;
    }
    const targetPack = this.pack;
    void this.ensureRunningAsync().then((ctx) => {
      if (ctx && !this.muted && this.masterGain && this.pack === targetPack) {
        this.startBuffer(ctx, this.masterGain, targetPack, kind);
      }
    });
  }
}

export const sound = new SoundManager();
