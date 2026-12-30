/**
 * Self-hosted Web Audio sound manager for chess-960-trapdoor.
 *
 * Three curated, loudness-matched sound packs (32 kHz 16-bit mono PCM WAV for universal
 * Chrome / Firefox / Edge / Safari / iOS playback with zero external CDNs):
 * - "vanilla" (default): Clean wooden chess pieces (CC0 VCSL woodblock/claves/marimba/cavity)
 *   with clear separation between calm moves and sharp two-phase captures.
 * - "funk": 70s pocket funk matched to Victor Wooten Trio's "Funky D" (FluidR3_GM MIT/CC-BY-3.0
 *   real Slap Bass 1/2, Tenor Sax, Brass Section, Clavinet + CC0 Virtuosity Drums bone-dry close-mic
 *   jazz/funk kit + CC0 Karoryfer muted ghost-slaps).
 * - "acid": 134 BPM UK acid techno matched to Jonathan Colling's "Colin McRae Rally 2.0 Theme"
 *   (D7 chugging analog synth via MIT Open303 TeeBeeFilter + post-filter overdrive & mid-scoop +
 *   Unlicense uzu-drumkit house kicks, open/closed hats, shaker, rim, and sliced Amen breakbeat).
 *
 * Outputs route through masterGain -> DynamicsCompressorNode -> destination so:
 * - toggling Mute immediately silences any in-flight sound;
 * - rapid moves never clip;
 * - cycling packs plays a clean non-overlapping preview.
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
  | 'victory'
  | 'defeat';

export type SoundPack = 'vanilla' | 'funk' | 'acid';

export const SOUND_PACK_ORDER: readonly SoundPack[] = ['vanilla', 'funk', 'acid'];

export const SOUND_PACK_LABELS: Record<SoundPack, string> = {
  vanilla: 'Vanilla',
  funk: 'Funk',
  acid: 'Acid House',
};

export const ALL_SOUND_KINDS: readonly SoundKind[] = [
  'move',
  'capture',
  'castle',
  'check',
  'promote',
  'drop_warning',
  'drop',
  'offer',
  'victory',
  'defeat',
];

const MUTE_STORAGE_KEY = 'c960td_muted';
const PACK_STORAGE_KEY = 'c960td_sound_pack_v2';
const MASTER_VOLUME = 0.78;
const FAILED_FETCH_COOLDOWN_MS = 30_000;

const SOUND_ASSET_REV = '2';

function cueUrl(pack: SoundPack, kind: SoundKind): string {
  return `./sounds/${pack}/${kind}.wav?v=${SOUND_ASSET_REV}`;
}

class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted: boolean;
  private pack: SoundPack;
  private previewToken = 0;
  private previewSource: AudioBufferSourceNode | null = null;
  private readonly bufferCache = new Map<string, AudioBuffer>();
  private readonly bufferLoading = new Map<string, Promise<AudioBuffer | null>>();
  private readonly failedAt = new Map<string, number>();

  constructor() {
    this.muted = this.loadMute();
    this.pack = this.loadPack();
    if (typeof window !== 'undefined') {
      const unlockEvents: ReadonlyArray<keyof WindowEventMap> = ['pointerdown', 'touchend', 'click', 'keydown'];
      const onGesture = () => {
        if (this.muted) return;
        if (this.ctx && this.ctx.state === 'running') {
          this.preloadPack(this.ctx, this.pack);
          return;
        }
        void this.ensureRunningAsync().then((ctx) => {
          if (ctx) this.preloadPack(ctx, this.pack);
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
      comp.threshold.setValueAtTime(-5, this.ctx.currentTime);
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
      if (saved === 'vanilla' || saved === 'funk' || saved === 'acid') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'vanilla';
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
      this.preloadPack(this.ctx, next);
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
        if (ctx && !this.muted) this.preloadPack(ctx, this.pack);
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

  private preloadPack(ctx: AudioContext, pack: SoundPack): void {
    // Load high-frequency cues first so move/capture are ready immediately
    for (const kind of ALL_SOUND_KINDS) {
      void this.loadCue(ctx, pack, kind);
    }
  }

  private loadCue(ctx: AudioContext, pack: SoundPack, kind: SoundKind): Promise<AudioBuffer | null> {
    const key = `${pack}:${kind}`;
    const cached = this.bufferCache.get(key);
    if (cached) return Promise.resolve(cached);

    const lastFail = this.failedAt.get(key);
    if (lastFail !== undefined && Date.now() - lastFail < FAILED_FETCH_COOLDOWN_MS) {
      return Promise.resolve(null);
    }

    const pending = this.bufferLoading.get(key);
    if (pending) return pending;

    const job = (async () => {
      try {
        const res = await fetch(cueUrl(pack, kind));
        if (!res.ok) {
          this.failedAt.set(key, Date.now());
          return null;
        }
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr);
        this.failedAt.delete(key);
        this.bufferCache.set(key, decoded);
        return decoded;
      } catch {
        this.failedAt.set(key, Date.now());
        return null;
      } finally {
        this.bufferLoading.delete(key);
      }
    })();

    this.bufferLoading.set(key, job);
    return job;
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

  private startBuffer(ctx: AudioContext, out: AudioNode, buf: AudioBuffer): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    src.start(ctx.currentTime);
    return src;
  }

  private previewCurrentPack(): void {
    if (this.muted) return;
    const token = ++this.previewToken;
    const targetPack = this.pack;
    void this.ensureRunningAsync().then(async (ctx) => {
      if (!ctx || this.muted || this.previewToken !== token || this.pack !== targetPack || !this.masterGain) {
        return;
      }
      this.preloadPack(ctx, targetPack);
      const buf = await this.loadCue(ctx, targetPack, 'capture');
      if (!buf || this.muted || this.previewToken !== token || this.pack !== targetPack || !this.masterGain) {
        return;
      }
      this.stopPreview();
      const src = this.startBuffer(ctx, this.masterGain, buf);
      this.previewSource = src;
      src.onended = () => {
        if (this.previewSource === src) this.previewSource = null;
      };
    });
  }

  play(kind: SoundKind): void {
    if (this.muted) return;
    const targetPack = this.pack;
    const key = `${targetPack}:${kind}`;

    // Fast synchronous zero-latency path when context is running and buffer is cached
    const syncGraph = this.ensureContextSync();
    if (syncGraph) {
      const cached = this.bufferCache.get(key);
      if (cached) {
        this.startBuffer(syncGraph.ctx, syncGraph.out, cached);
        return;
      }
      void this.loadCue(syncGraph.ctx, targetPack, kind).then((buf) => {
        if (buf && !this.muted && this.masterGain && this.pack === targetPack) {
          this.startBuffer(syncGraph.ctx, this.masterGain, buf);
        }
      });
      return;
    }

    // First-gesture async unlock path
    void this.ensureRunningAsync().then(async (ctx) => {
      if (!ctx || this.muted || !this.masterGain || this.pack !== targetPack) return;
      this.preloadPack(ctx, targetPack);
      const buf = await this.loadCue(ctx, targetPack, kind);
      if (buf && !this.muted && this.masterGain && this.pack === targetPack) {
        this.startBuffer(ctx, this.masterGain, buf);
      }
    });
  }
}

export const sound = new SoundManager();
