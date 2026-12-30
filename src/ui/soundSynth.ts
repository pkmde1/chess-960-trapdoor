/**
 * Pure deterministic Float32Array DSP sound synthesizer (44.1 kHz, zero DOM dependencies).
 *
 * Three cohesive packs tuned for clarity and presence on both laptop speakers and headphones:
 * - "funk": Victor Wooten "Funky D" 70s slap/double-thumb bass in D
 *   (Karplus-Strong waveguide strings with dynamic bright-attack -> warm-sustain lowpass,
 *   short fret-clack exciter, dual-pickup comb EQ, subtle warm tube preamp).
 * - "acid": High-octane Colin McRae Rally 2.0 intro vibes at 138 BPM
 *   (4-pole 24 dB/oct diode-saturated TB-303 ladder filter, punchy TR-909 drums, Juno/Hoover rave stabs).
 * - "vanilla": Authentic dry felt-damped weighted wooden chess pieces on a solid wood board
 *   (impulse-excited low-Q wooden cavity bandpass resonators + edge-then-flat base settle,
 *   zero tonal marimba ring on moves/captures/castles).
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

export type SoundPack = 'funk' | 'acid' | 'vanilla';

export const SOUND_PACK_ORDER: readonly SoundPack[] = ['funk', 'acid', 'vanilla'];

export const SOUND_PACK_LABELS: Record<SoundPack, string> = {
  funk: 'Funk',
  acid: 'Acid House',
  vanilla: 'Vanilla',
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
  'gameover',
];

export const SYNTH_SAMPLE_RATE = 44_100;

const TWO_PI = Math.PI * 2;
const STEP_138 = 60 / 138 / 4; // 138 BPM 16th-note (~0.1087s) for CMR2 Acid House groove

/* ---------- Deterministic PRNG & Mastering Utilities ---------- */

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function softSat(x: number, drive: number): number {
  if (drive <= 0.01) return x;
  return Math.tanh(x * drive) / Math.tanh(drive);
}

/** Warm 70s bass preamp saturation: subtle even-harmonic body without harsh fuzz. */
function tubeWarm(x: number, drive: number): number {
  const asym = x + 0.08 * x * x;
  return Math.tanh(asym * drive) / Math.tanh(drive);
}

function allocBuf(durSec: number, sr: number): Float32Array {
  return new Float32Array(Math.max(1, Math.ceil(durSec * sr)));
}

function mixInto(dst: Float32Array, src: Float32Array, offsetSec: number, gain: number, sr: number): void {
  const start = Math.max(0, Math.floor(offsetSec * sr));
  const end = Math.min(dst.length, start + src.length);
  for (let i = start; i < end; i++) {
    dst[i] += src[i - start] * gain;
  }
}

/** Add tiny early room reflections (6ms-29ms) so instruments feel physically grounded. */
function addMicroRoom(buf: Float32Array, sr: number, wet: number): void {
  if (wet <= 0) return;
  const taps = [
    { ms: 6.2, g: 0.42 },
    { ms: 13.7, g: -0.3 },
    { ms: 21.4, g: 0.22 },
    { ms: 29.3, g: -0.14 },
  ];
  const dry = new Float32Array(buf);
  for (const tap of taps) {
    const d = Math.floor((tap.ms / 1000) * sr);
    const scale = wet * tap.g;
    let lp = 0;
    for (let i = d; i < buf.length; i++) {
      lp += 0.34 * (dry[i - d] - lp);
      buf[i] += lp * scale;
    }
  }
}

/** DC blocker + soft limiter + calibrated RMS/Peak normalization across all packs. */
function masterCue(buf: Float32Array, sr: number, targetPeak: number, targetRms: number): Float32Array {
  // 1. 1-pole high-pass at 38 Hz to strip DC offset and sub-audible rumble
  const rc = 1 / (TWO_PI * 38);
  const dt = 1 / sr;
  const alpha = rc / (rc + dt);
  let prevIn = 0;
  let prevOut = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = alpha * (prevOut + x - prevIn);
    prevIn = x;
    prevOut = y;
    buf[i] = y;
  }

  // 2. Fade last 6ms cleanly to zero for click-free endings
  const fadeSamples = Math.min(buf.length, Math.floor(0.006 * sr));
  for (let i = 0; i < fadeSamples; i++) {
    buf[buf.length - 1 - i] *= i / fadeSamples;
  }

  // 3. Measure active-window RMS (ignore silence < 4% peak) & Peak
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return buf;

  const gate = peak * 0.04;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a >= gate) {
      sumSq += a * a;
      count++;
    }
  }
  const activeRms = count > 0 ? Math.sqrt(sumSq / count) : peak * 0.3;

  const rmsGain = targetRms / Math.max(activeRms, 1e-5);
  const peakGain = (targetPeak * 1.15) / peak;
  const preGain = Math.min(rmsGain, peakGain);

  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] * preGain;
    buf[i] = Math.tanh(v * 1.06) / Math.tanh(1.06);
  }

  let finalPeak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > finalPeak) finalPeak = a;
  }
  if (finalPeak > targetPeak) {
    const s = targetPeak / finalPeak;
    for (let i = 0; i < buf.length; i++) buf[i] *= s;
  }

  return buf;
}

/* ---------- 1. FUNK DSP: Victor Wooten "Funky D" 70s Slap Bass ---------- */

interface SlapOpts {
  freq0: number;
  freq1?: number;
  slideSec?: number;
  durSec: number;
  style: 'thumb' | 'pop' | 'muted' | 'harmonic';
  brightness?: number;
  drive?: number;
  seed: number;
}

/**
 * Physical electric slap bass string (Fodera Monarch / 70s Jazz-Bass through warm clean tube amp):
 * - smooth warm harmonic string exciter + dual-pickup comb filter,
 * - short metallic fret-clack transient on impact only (8-12ms),
 * - dynamic post-attack lowpass (bright crisp slap transient -> warm round woody sustain, zero harsh fuzz),
 * - chesty 2nd-harmonic body so low-D notes punch clearly on laptop speakers.
 */
function synthSlapBass(sr: number, opts: SlapOpts): Float32Array {
  const rng = createRng(opts.seed);
  const out = allocBuf(opts.durSec, sr);
  const f0 = opts.freq0;
  const f1 = opts.freq1 ?? f0;
  const slideSamples = Math.max(1, Math.floor((opts.slideSec ?? 0.045) * sr));
  const bright = opts.brightness ?? (opts.style === 'pop' ? 0.78 : opts.style === 'muted' ? 0.28 : 0.62);
  const drive = opts.drive ?? (opts.style === 'pop' ? 1.65 : opts.style === 'harmonic' ? 1.05 : 1.48);

  const minFreq = Math.max(28, Math.min(f0, f1) * 0.85);
  const bufLen = Math.ceil(sr / minFreq) + 8;
  const line = new Float32Array(bufLen);
  const initPeriod = Math.max(4, Math.floor(sr / f0));

  if (opts.style === 'harmonic') {
    for (let i = 0; i < initPeriod; i++) {
      const ph = (i / initPeriod) * TWO_PI;
      line[i] = Math.sin(ph) * 0.88 + Math.sin(ph * 2) * 0.22 + (rng() * 2 - 1) * 0.04;
    }
  } else {
    // Warm, rich harmonic string pluck (heavier fundamental + 2nd/3rd harmonics, gentler filtered noise)
    let lp = 0;
    const excLp = opts.style === 'pop' ? 0.48 : opts.style === 'muted' ? 0.2 : 0.34;
    const noiseMix = opts.style === 'pop' ? 0.38 : opts.style === 'muted' ? 0.32 : 0.24;
    for (let i = 0; i < initPeriod; i++) {
      const ph = i / initPeriod;
      const noise = rng() * 2 - 1;
      lp += excLp * (noise - lp);
      const wave =
        Math.sin(ph * TWO_PI) * 0.66 +
        Math.sin(ph * TWO_PI * 2) * 0.44 +
        Math.sin(ph * TWO_PI * 3) * 0.22 +
        Math.sin(ph * TWO_PI * 4) * 0.1;
      line[i] = wave * 0.82 + lp * noiseMix;
    }
    // Dual-pickup comb contour (neck + bridge Jazz/Fodera spacing at ~21% string length)
    const pickOff = Math.max(2, Math.floor(initPeriod * 0.21));
    const copy = line.slice(0, initPeriod);
    for (let i = 0; i < initPeriod; i++) {
      line[i] = copy[i] - copy[(i + pickOff) % initPeriod] * 0.28;
    }
  }

  let writeIdx = initPeriod % bufLen;
  let prevSample = 0;
  let prev2Sample = 0;

  const decayPerCycle =
    opts.style === 'muted' ? 0.85 : opts.style === 'pop' ? 0.992 : opts.style === 'harmonic' ? 0.996 : 0.988;

  // Short crisp stainless-steel fret-clack burst on attack ONLY (no continuous buzz!)
  let clackBp1 = 0;
  let clackBp2 = 0;
  const clackFreq = opts.style === 'pop' ? 2450 : opts.style === 'muted' ? 1350 : 1750;
  const clackF = 2 * Math.sin((Math.PI * clackFreq) / sr);
  const clackDur = Math.floor((opts.style === 'pop' ? 0.011 : 0.0085) * sr);
  const clackGain =
    opts.style === 'harmonic' ? 0.02 : opts.style === 'pop' ? 0.56 : opts.style === 'muted' ? 0.42 : 0.36;

  // Dynamic 2-pole cabinet/tone lowpass: crisp slap attack -> warm woody 70s bass sustain
  let lp1 = 0;
  let lp2 = 0;
  const cutStart = opts.style === 'pop' ? 3900 : opts.style === 'muted' ? 1550 : opts.style === 'harmonic' ? 4200 : 2800;
  const cutEnd = opts.style === 'pop' ? 1150 : opts.style === 'muted' ? 420 : opts.style === 'harmonic' ? 2200 : 880;
  const cutDecay = opts.style === 'pop' ? 0.065 : 0.048;

  let body1Phase = 0;
  let body2Phase = 0;
  let thumbPhase = 0;

  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const slideFrac = Math.min(1, i / slideSamples);
    const freq = f0 * Math.pow(f1 / f0, slideFrac);
    const period = sr / Math.max(28, freq);

    // Fractional delay read
    let readPos = writeIdx - period;
    while (readPos < 0) readPos += bufLen;
    const idx0 = Math.floor(readPos) % bufLen;
    const idx1 = (idx0 + 1) % bufLen;
    const frac = readPos - Math.floor(readPos);
    const delayed = line[idx0] * (1 - frac) + line[idx1] * frac;

    // Clean warm 3-tap Karplus-Strong string damping (no buzz distortion inside feedback loop)
    const filtered = delayed * (0.46 + 0.36 * bright) + prevSample * (0.48 - 0.32 * bright) + prev2Sample * 0.06;
    prev2Sample = prevSample;
    prevSample = delayed;

    line[writeIdx] = filtered * decayPerCycle;
    writeIdx = (writeIdx + 1) % bufLen;

    // Short physical fret-clack transient
    let clack = 0;
    if (i < clackDur) {
      const env = Math.pow(1 - i / clackDur, 2.0);
      const n = (rng() * 2 - 1) * env;
      const hp = n - clackBp2 - clackBp1 * 0.42;
      clackBp1 += clackF * hp;
      clackBp2 += clackF * clackBp1;
      clack = clackBp1 * clackGain;
    }

    // Round wooden Fodera bass body (clean fundamental + warm 2nd harmonic so laptop speakers feel rich bass)
    let body = 0;
    if (opts.style !== 'harmonic') {
      body1Phase += (TWO_PI * freq) / sr;
      body2Phase += (TWO_PI * freq * 2) / sr;
      const bEnv = Math.exp(-t * (opts.style === 'muted' ? 26 : 8.5));
      const b2Env = Math.exp(-t * (opts.style === 'muted' ? 32 : 12.5));
      body += Math.sin(body1Phase) * bEnv * (opts.style === 'thumb' ? 0.42 : 0.24);
      body += Math.sin(body2Phase) * b2Env * (opts.style === 'thumb' ? 0.56 : 0.32);

      if (opts.style === 'thumb' || opts.style === 'muted') {
        const thumpF = 185 * Math.exp(-t * 44) + 76;
        thumbPhase += (TWO_PI * thumpF) / sr;
        body += Math.sin(thumbPhase) * Math.exp(-t * 38) * 0.42;
      }
    }

    const atk = Math.min(1, i / Math.max(1, 0.0018 * sr));
    const noteTail = Math.min(1, (out.length - i) / Math.max(1, 0.024 * sr));
    const ampEnv = atk * (opts.style === 'muted' ? Math.exp(-t * 24) : Math.exp(-t * 3.8) * noteTail);

    // Filter the string sustain dynamically, then layer crisp fret-clack cleanly through warm bass preamp
    const cutHz = cutEnd + (cutStart - cutEnd) * Math.exp(-t / cutDecay);
    const a = 1 - Math.exp((-TWO_PI * cutHz) / sr);
    lp1 += a * (delayed - lp1);
    lp2 += a * (lp1 - lp2);

    const raw = (lp2 * 1.05 + body + clack) * ampEnv;
    out[i] = tubeWarm(raw, drive);
  }

  return out;
}

function renderFunkCue(kind: SoundKind, sr: number): Float32Array {
  // Key of D ("Funky D"): D2=73.42, F2=87.31, G2=98.0, A2=110.0, C3=130.81, D3=146.83,
  // F3=174.61, F#3=185.0, G3=196.0, Ab3=207.65, A3=220.0, C4=261.63, D4=293.66
  switch (kind) {
    case 'move': {
      // Fat, warm, unmistakable low-D thumb slap (clean wooden 70s bass punch, loud on laptop speakers)
      const buf = allocBuf(0.19, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.17, style: 'thumb', brightness: 0.64, drive: 1.5, seed: 101 }), 0, 1.0, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 146.83, durSec: 0.12, style: 'thumb', brightness: 0.56, drive: 1.35, seed: 102 }), 0, 0.34, sr);
      addMicroRoom(buf, sr, 0.12);
      return masterCue(buf, sr, 0.84, 0.25);
    }

    case 'capture': {
      // Signature Victor Wooten SLAP-POP: muted D2 thumb thump -> singing clean high D4 G-string POP!
      const buf = allocBuf(0.28, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.075, style: 'muted', drive: 1.55, seed: 201 }), 0, 0.82, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 298.0, freq1: 293.66, slideSec: 0.045, durSec: 0.24, style: 'pop', brightness: 0.78, drive: 1.65, seed: 202 }), 0.025, 1.0, sr);
      addMicroRoom(buf, sr, 0.16);
      return masterCue(buf, sr, 0.9, 0.28);
    }

    case 'castle': {
      // Classic "Funky D" double-thumb syncopated lick: D2 thumb -> C3 ghost -> D3 POP!
      const buf = allocBuf(0.36, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.12, style: 'thumb', drive: 1.5, seed: 301 }), 0, 0.95, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 130.81, durSec: 0.09, style: 'muted', drive: 1.45, seed: 302 }), 0.072, 0.72, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 146.83, durSec: 0.22, style: 'pop', brightness: 0.76, drive: 1.65, seed: 303 }), 0.135, 1.0, sr);
      addMicroRoom(buf, sr, 0.16);
      return masterCue(buf, sr, 0.88, 0.27);
    }

    case 'check': {
      // Soulful D-blues double-stop pop: F3 + C4 sliding smoothly up into F#3 + D4!
      const buf = allocBuf(0.35, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.15, style: 'thumb', drive: 1.55, seed: 401 }), 0, 0.8, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 174.61, freq1: 185.0, slideSec: 0.055, durSec: 0.28, style: 'pop', brightness: 0.74, drive: 1.6, seed: 402 }), 0.015, 0.82, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 261.63, freq1: 293.66, slideSec: 0.055, durSec: 0.28, style: 'pop', brightness: 0.78, drive: 1.6, seed: 403 }), 0.015, 0.82, sr);
      addMicroRoom(buf, sr, 0.18);
      return masterCue(buf, sr, 0.92, 0.29);
    }

    case 'promote': {
      // Victor Wooten rapid-fire "Funky D" ascending slap-pop flourish: D3 -> F3 -> G3 -> Ab3 -> A3 -> D4!
      const notes: Array<{ f: number; t: number; s: 'thumb' | 'pop' }> = [
        { f: 146.83, t: 0.0, s: 'thumb' },
        { f: 174.61, t: 0.055, s: 'thumb' },
        { f: 196.0, t: 0.105, s: 'pop' },
        { f: 207.65, t: 0.155, s: 'thumb' },
        { f: 220.0, t: 0.205, s: 'pop' },
        { f: 293.66, t: 0.26, s: 'pop' },
      ];
      const buf = allocBuf(0.56, sr);
      notes.forEach((n, idx) => {
        mixInto(
          buf,
          synthSlapBass(sr, {
            freq0: n.f,
            durSec: idx === notes.length - 1 ? 0.28 : 0.11,
            style: n.s,
            drive: 1.58,
            seed: 500 + idx,
          }),
          n.t,
          idx === notes.length - 1 ? 1.0 : 0.82,
          sr,
        );
      });
      addMicroRoom(buf, sr, 0.18);
      return masterCue(buf, sr, 0.9, 0.28);
    }

    case 'drop_warning': {
      // Tense chromatic palm-muted bass heartbeat (D2 -> C#2)
      const buf = allocBuf(0.36, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.13, style: 'muted', drive: 1.6, seed: 601 }), 0, 0.9, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 69.3, durSec: 0.18, style: 'thumb', brightness: 0.48, drive: 1.75, seed: 602 }), 0.14, 1.0, sr);
      addMicroRoom(buf, sr, 0.14);
      return masterCue(buf, sr, 0.85, 0.26);
    }

    case 'drop': {
      // Heavy low-D bass dive-bomb + tumbling octave slide into the abyss!
      const buf = allocBuf(0.72, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, freq1: 36.71, slideSec: 0.52, durSec: 0.68, style: 'thumb', brightness: 0.62, drive: 2.05, seed: 701 }), 0, 1.0, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 146.83, freq1: 55.0, slideSec: 0.45, durSec: 0.58, style: 'pop', brightness: 0.72, drive: 1.85, seed: 702 }), 0.02, 0.72, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 110.0, freq1: 44.0, slideSec: 0.35, durSec: 0.42, style: 'muted', drive: 1.75, seed: 703 }), 0.14, 0.55, sr);
      addMicroRoom(buf, sr, 0.24);
      return masterCue(buf, sr, 0.94, 0.31);
    }

    case 'offer': {
      // Shimmering Victor Wooten 12th/7th-fret bass natural harmonics (D4 -> A4 -> D5)
      const buf = allocBuf(0.55, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 293.66, durSec: 0.34, style: 'harmonic', drive: 1.05, seed: 801 }), 0, 0.85, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 440.0, durSec: 0.36, style: 'harmonic', drive: 1.05, seed: 802 }), 0.095, 0.85, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 587.33, durSec: 0.38, style: 'harmonic', drive: 1.05, seed: 803 }), 0.18, 0.78, sr);
      addMicroRoom(buf, sr, 0.22);
      return masterCue(buf, sr, 0.82, 0.23);
    }

    case 'gameover': {
      // Iconic "Funky D" slap turnaround: C3 -> A2 -> G2 -> F2 -> big ringing D2+A3+D4 chord!
      const buf = allocBuf(0.86, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 130.81, durSec: 0.1, style: 'pop', drive: 1.55, seed: 901 }), 0.0, 0.82, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 110.0, durSec: 0.1, style: 'thumb', drive: 1.5, seed: 902 }), 0.09, 0.82, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 98.0, durSec: 0.1, style: 'pop', drive: 1.55, seed: 903 }), 0.175, 0.84, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 87.31, durSec: 0.1, style: 'thumb', drive: 1.55, seed: 904 }), 0.26, 0.86, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 73.42, durSec: 0.52, style: 'thumb', brightness: 0.68, drive: 1.65, seed: 905 }), 0.34, 1.0, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 220.0, durSec: 0.48, style: 'pop', brightness: 0.72, drive: 1.55, seed: 906 }), 0.345, 0.62, sr);
      mixInto(buf, synthSlapBass(sr, { freq0: 293.66, durSec: 0.48, style: 'pop', brightness: 0.76, drive: 1.6, seed: 907 }), 0.35, 0.7, sr);
      addMicroRoom(buf, sr, 0.22);
      return masterCue(buf, sr, 0.92, 0.3);
    }
  }
}

/* ---------- 2. ACID HOUSE DSP: Colin McRae Rally 2.0 Intro (138 BPM TB-303 + TR-909) ---------- */

interface Acid303Opts {
  freq0: number;
  freq1?: number;
  slideSec?: number;
  durSec: number;
  cutStart: number;
  cutEnd: number;
  res: number; // 0..0.95 (maps to 4-pole ladder feedback)
  drive: number;
  wave?: 'saw' | 'square';
  envDecay?: number;
}

/**
 * True 4-pole (24 dB/oct) diode-ladder TB-303 synthesizer (2x oversampled for clean high-resonance stability).
 * Produces authentic screaming, liquid, rubbery UK acid-house squelch.
 */
function synth303(sr: number, opts: Acid303Opts): Float32Array {
  const out = allocBuf(opts.durSec, sr);
  const f0 = opts.freq0;
  const f1 = opts.freq1 ?? f0;
  const slideSamples = Math.max(1, Math.floor((opts.slideSec ?? 0.05) * sr));
  const k = Math.min(3.68, Math.max(0, opts.res * 3.88));
  const envDecay = opts.envDecay ?? 0.095;
  const osSr = sr * 2;

  let phase = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;

  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const slideFrac = Math.min(1, i / slideSamples);
    const freq = f0 * Math.pow(f1 / f0, slideFrac);
    const cutEnv = Math.exp(-t / envDecay);
    const cutHz = Math.min(sr * 0.42, opts.cutEnd + (opts.cutStart - opts.cutEnd) * cutEnv);
    const g = Math.min(0.82, Math.tan((Math.PI * cutHz) / osSr));
    const g1 = g / (1 + g);

    let y = 0;
    for (let os = 0; os < 2; os++) {
      phase += freq / osSr;
      if (phase >= 1) phase -= 1;

      let osc = opts.wave === 'square' ? (phase < 0.48 ? 1 : -1) : 2 * phase - 1;
      osc = osc * 0.85 + Math.sin(phase * TWO_PI) * 0.2;

      const fb = Math.tanh(s4 * 1.15);
      const u = Math.tanh((osc - k * fb) * 1.15);
      s1 += g1 * (u - s1);
      s2 += g1 * (Math.tanh(s1 * 1.1) - s2);
      s3 += g1 * (Math.tanh(s2 * 1.1) - s3);
      s4 += g1 * (Math.tanh(s3 * 1.1) - s4);
      y = s4;
    }

    const attack = Math.min(1, i / Math.max(1, 0.0025 * sr));
    const rel = Math.min(1, (out.length - i) / Math.max(1, 0.016 * sr));
    const amp = attack * rel * (0.28 + 0.72 * Math.exp(-t / (opts.durSec * 0.75)));
    out[i] = softSat(y * 1.48, opts.drive) * amp;
  }

  return out;
}

/** Punchy overdriven TR-909 / Big-Beat kick drum (cuts cleanly on laptop speakers via mid-punch transient). */
function synthKick909(sr: number, durSec: number, drive = 2.0): Float32Array {
  const out = allocBuf(durSec, sr);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const freq = 52 + 305 * Math.exp(-t * 50);
    phase += (TWO_PI * freq) / sr;
    const click = Math.exp(-t * 260) * Math.sin(t * TWO_PI * 1420) * 0.48;
    const body = Math.sin(phase) * Math.exp(-t * 12.0);
    out[i] = softSat((body + click) * 1.15, drive);
  }
  return out;
}

/** Cracking TR-909 / Big-Beat snare-clap hybrid. */
function synthSnare909(sr: number, seed: number): Float32Array {
  const rng = createRng(seed);
  const out = allocBuf(0.16, sr);
  let phase = 0;
  let bp1 = 0;
  let bp2 = 0;
  const f = 2 * Math.sin((Math.PI * 1950) / sr);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const toneF = 158 + 88 * Math.exp(-t * 55);
    phase += (TWO_PI * toneF) / sr;
    const tone = Math.sin(phase) * Math.exp(-t * 26) * 0.65;
    const burst = Math.exp(-t * 22) + (t > 0.011 ? Math.exp(-(t - 0.011) * 28) * 0.6 : 0);
    const n = (rng() * 2 - 1) * burst;
    const hp = n - bp2 - bp1 * 0.45;
    bp1 += f * hp;
    bp2 += f * bp1;
    out[i] = softSat(tone + bp1 * 0.74 + n * Math.exp(-t * 32) * 0.26, 1.9);
  }
  return out;
}

/** Crisp 909 hi-hat (metallic square cluster + highpass sizzle). */
function synthHat909(sr: number, durSec: number, seed: number): Float32Array {
  const rng = createRng(seed);
  const out = allocBuf(durSec, sr);
  const freqs = [312, 467, 639, 821, 1143, 1621];
  let prev = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let metal = 0;
    for (let k = 0; k < freqs.length; k++) {
      metal += Math.sin(t * TWO_PI * freqs[k]) >= 0 ? 1 : -1;
    }
    const raw = (metal / freqs.length) * 0.45 + (rng() * 2 - 1) * 0.55;
    const hp = raw - prev;
    prev = raw * 0.88;
    out[i] = hp * Math.exp(-t / (durSec * 0.32));
  }
  return out;
}

/** High-octane UK Rave / Juno-Hoover detuned chorus chord stab through a resonant filter sweep. */
function synthRaveStab(sr: number, freqs: readonly number[], durSec: number, cutStart = 4200, cutEnd = 520): Float32Array {
  const out = allocBuf(durSec, sr);
  const detunes = [-14, -5, 5, 14];
  const phases = new Float64Array(freqs.length * detunes.length);
  const voiceFreqs = new Float64Array(phases.length);
  let idx = 0;
  for (const f of freqs) {
    for (const c of detunes) {
      voiceFreqs[idx++] = f * Math.pow(2, c / 1200);
    }
  }

  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let sum = 0;
    for (let v = 0; v < voiceFreqs.length; v++) {
      phases[v] += voiceFreqs[v] / sr;
      if (phases[v] >= 1) phases[v] -= 1;
      sum += 2 * phases[v] - 1;
    }
    sum /= Math.sqrt(voiceFreqs.length);

    const cut = cutEnd + (cutStart - cutEnd) * Math.exp(-t / (durSec * 0.45));
    const g = Math.min(0.75, Math.tan((Math.PI * cut) / sr));
    const g1 = g / (1 + g);
    const u = Math.tanh((sum - 1.35 * s2) * 1.1);
    s1 += g1 * (u - s1);
    s2 += g1 * (s1 - s2);

    const attack = Math.min(1, i / Math.max(1, 0.005 * sr));
    const env = attack * Math.exp(-t / (durSec * 0.55));
    out[i] = softSat(s2 * 1.35, 2.0) * env;
  }
  return out;
}

/** Iconic PS1 / CMR2 crisp glassy high-tech menu chirp. */
function synthRallyPing(sr: number, freq: number, durSec: number): Float32Array {
  const out = allocBuf(durSec, sr);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const mod = Math.sin(TWO_PI * freq * 2.0 * t) * Math.exp(-t * 32) * 1.4;
    const env = Math.min(1, i / (0.003 * sr)) * Math.exp(-t / (durSec * 0.38));
    out[i] = Math.sin(TWO_PI * freq * t + mod) * env;
  }
  return out;
}

function renderAcidCue(kind: SoundKind, sr: number): Float32Array {
  // High-octane CMR2 Acid House in E minor at 138 BPM (E2=82.41, G2=98.0, A2=110.0, B2=123.47, D3=146.83, E3=164.81)
  switch (kind) {
    case 'move': {
      // Tight, punchy 909 kick + razor-snappy liquid 303 accent blip + crisp closed hat
      const buf = allocBuf(0.145, sr);
      mixInto(buf, synthKick909(sr, 0.11, 2.1), 0, 0.88, sr);
      mixInto(buf, synth303(sr, { freq0: 82.41, durSec: 0.125, cutStart: 2750, cutEnd: 260, res: 0.82, drive: 2.5, wave: 'saw', envDecay: 0.05 }), 0.003, 0.84, sr);
      mixInto(buf, synthHat909(sr, 0.032, 1101), 0, 0.24, sr);
      addMicroRoom(buf, sr, 0.09);
      return masterCue(buf, sr, 0.84, 0.26);
    }

    case 'capture': {
      // Screaming overdriven 303 octave acid slide (E2 -> E3) + cracking big-beat 909 snare!
      const buf = allocBuf(0.28, sr);
      mixInto(buf, synthKick909(sr, 0.12, 2.4), 0, 0.72, sr);
      mixInto(buf, synthSnare909(sr, 1201), 0.004, 0.92, sr);
      mixInto(buf, synth303(sr, { freq0: 82.41, freq1: 164.81, slideSec: 0.072, durSec: 0.24, cutStart: 3900, cutEnd: 320, res: 0.87, drive: 3.1, wave: 'saw', envDecay: 0.115 }), 0.006, 1.0, sr);
      addMicroRoom(buf, sr, 0.14);
      return masterCue(buf, sr, 0.9, 0.29);
    }

    case 'castle': {
      // 138 BPM 16th-note driving CMR2 acid stutter: E2 -> G2 -> E3 + 909 kick + open hat!
      const buf = allocBuf(0.42, sr);
      mixInto(buf, synthKick909(sr, 0.14, 2.2), 0, 0.85, sr);
      mixInto(buf, synth303(sr, { freq0: 82.41, durSec: 0.1, cutStart: 2400, cutEnd: 260, res: 0.82, drive: 2.6, wave: 'saw', envDecay: 0.055 }), 0, 0.84, sr);
      mixInto(buf, synthHat909(sr, 0.04, 1301), STEP_138 * 0.5, 0.28, sr);
      mixInto(buf, synth303(sr, { freq0: 98.0, durSec: 0.1, cutStart: 2900, cutEnd: 300, res: 0.84, drive: 2.8, wave: 'square', envDecay: 0.06 }), STEP_138, 0.84, sr);
      mixInto(buf, synthKick909(sr, 0.15, 2.4), STEP_138 * 2, 0.9, sr);
      mixInto(buf, synth303(sr, { freq0: 164.81, freq1: 123.47, slideSec: 0.08, durSec: 0.19, cutStart: 3900, cutEnd: 320, res: 0.87, drive: 3.0, wave: 'saw', envDecay: 0.095 }), STEP_138 * 2, 0.96, sr);
      mixInto(buf, synthHat909(sr, 0.11, 1302), STEP_138 * 2, 0.34, sr);
      addMicroRoom(buf, sr, 0.15);
      return masterCue(buf, sr, 0.88, 0.28);
    }

    case 'check': {
      // High-octane CMR2 UK rave minor-7th chord stab (Em7) + slamming 909 kick + screaming 303 accent!
      const buf = allocBuf(0.36, sr);
      mixInto(buf, synthKick909(sr, 0.15, 2.5), 0, 0.92, sr);
      mixInto(buf, synthRaveStab(sr, [329.63, 392.0, 493.88, 587.33], 0.3, 4600, 560), 0.005, 0.85, sr);
      mixInto(buf, synth303(sr, { freq0: 164.81, durSec: 0.26, cutStart: 3900, cutEnd: 340, res: 0.85, drive: 2.9, wave: 'saw', envDecay: 0.12 }), 0.005, 0.58, sr);
      addMicroRoom(buf, sr, 0.18);
      return masterCue(buf, sr, 0.92, 0.3);
    }

    case 'promote': {
      // 138 BPM screaming 6-step TB-303 acid arpeggio climbing straight into overdrive!
      const seq = [82.41, 98.0, 110.0, 123.47, 146.83, 164.81];
      const step = STEP_138 * 0.62;
      const buf = allocBuf(0.64, sr);
      seq.forEach((f, idx) => {
        const t = idx * step;
        const cut = 1400 + idx * 580;
        mixInto(
          buf,
          synth303(sr, {
            freq0: f,
            freq1: idx === seq.length - 1 ? f * 2 : f,
            slideSec: 0.07,
            durSec: idx === seq.length - 1 ? 0.26 : 0.095,
            cutStart: cut,
            cutEnd: 280,
            res: 0.78 + idx * 0.02,
            drive: 2.4 + idx * 0.2,
            wave: idx % 2 === 0 ? 'saw' : 'square',
            envDecay: 0.08,
          }),
          t,
          0.85,
          sr,
        );
      });
      mixInto(buf, synthRaveStab(sr, [329.63, 493.88, 659.25], 0.24, 4800, 700), seq.length * step - 0.04, 0.65, sr);
      addMicroRoom(buf, sr, 0.16);
      return masterCue(buf, sr, 0.9, 0.29);
    }

    case 'drop_warning': {
      // CMR2 rally start-line telemetry double-beep + pulsing 909 & 303 bass!
      const buf = allocBuf(0.38, sr);
      mixInto(buf, synthKick909(sr, 0.12, 2.2), 0, 0.8, sr);
      mixInto(buf, synthRallyPing(sr, 880, 0.11), 0, 0.55, sr);
      mixInto(buf, synth303(sr, { freq0: 82.41, durSec: 0.12, cutStart: 2000, cutEnd: 220, res: 0.82, drive: 2.5, wave: 'saw', envDecay: 0.07 }), 0, 0.65, sr);
      mixInto(buf, synthKick909(sr, 0.13, 2.4), 0.15, 0.85, sr);
      mixInto(buf, synthRallyPing(sr, 1174.66, 0.14), 0.15, 0.6, sr);
      mixInto(buf, synth303(sr, { freq0: 77.78, durSec: 0.16, cutStart: 2400, cutEnd: 200, res: 0.85, drive: 2.8, wave: 'saw', envDecay: 0.09 }), 0.15, 0.72, sr);
      addMicroRoom(buf, sr, 0.12);
      return masterCue(buf, sr, 0.86, 0.27);
    }

    case 'drop': {
      // Massive CMR2 Big-Beat Drop + screaming 303 acid filter dive into the abyss!
      const buf = allocBuf(0.76, sr);
      mixInto(buf, synthKick909(sr, 0.34, 2.9), 0, 0.94, sr);
      mixInto(buf, synthSnare909(sr, 1701), 0.016, 0.95, sr);
      mixInto(buf, synth303(sr, { freq0: 329.63, freq1: 41.2, slideSec: 0.54, durSec: 0.7, cutStart: 5000, cutEnd: 180, res: 0.89, drive: 3.3, wave: 'saw', envDecay: 0.34 }), 0, 1.0, sr);
      mixInto(buf, synth303(sr, { freq0: 246.94, freq1: 36.7, slideSec: 0.5, durSec: 0.64, cutStart: 3800, cutEnd: 150, res: 0.85, drive: 3.0, wave: 'square', envDecay: 0.29 }), 0.024, 0.68, sr);
      mixInto(buf, synthHat909(sr, 0.28, 1702), 0.018, 0.4, sr);
      addMicroRoom(buf, sr, 0.22);
      return masterCue(buf, sr, 0.94, 0.31);
    }

    case 'offer': {
      // Iconic PS1 / CMR2 crisp two-tone rally UI confirm chime
      const buf = allocBuf(0.36, sr);
      mixInto(buf, synthRallyPing(sr, 659.25, 0.15), 0, 0.85, sr);
      mixInto(buf, synthRallyPing(sr, 987.77, 0.22), 0.095, 0.9, sr);
      addMicroRoom(buf, sr, 0.16);
      return masterCue(buf, sr, 0.8, 0.23);
    }

    case 'gameover': {
      // High-octane CMR2 Finish-Line Rave Breakdown (138 BPM big-beat kick-snare + soaring rave stab + 303!)
      const buf = allocBuf(0.92, sr);
      mixInto(buf, synthKick909(sr, 0.15, 2.5), 0, 0.9, sr);
      mixInto(buf, synthRaveStab(sr, [329.63, 392.0, 493.88, 659.25], 0.2, 4200, 520), 0, 0.78, sr);
      mixInto(buf, synthSnare909(sr, 1901), STEP_138 * 1.5, 0.84, sr);
      mixInto(buf, synth303(sr, { freq0: 98.0, freq1: 110.0, slideSec: 0.09, durSec: 0.16, cutStart: 3200, cutEnd: 320, res: 0.85, drive: 2.9, wave: 'saw', envDecay: 0.09 }), STEP_138 * 1.5, 0.78, sr);
      const fin = STEP_138 * 3;
      mixInto(buf, synthKick909(sr, 0.26, 2.7), fin, 1.0, sr);
      mixInto(buf, synthHat909(sr, 0.18, 1902), fin, 0.35, sr);
      mixInto(buf, synthRaveStab(sr, [220.0, 261.63, 329.63, 493.88], 0.52, 4600, 460), fin, 0.9, sr);
      mixInto(buf, synth303(sr, { freq0: 164.81, freq1: 82.41, slideSec: 0.26, durSec: 0.48, cutStart: 3600, cutEnd: 200, res: 0.84, drive: 2.8, wave: 'saw', envDecay: 0.22 }), fin, 0.72, sr);
      addMicroRoom(buf, sr, 0.22);
      return masterCue(buf, sr, 0.92, 0.3);
    }
  }
}

/* ---------- 3. VANILLA DSP: Authentic Dry Wooden Chess Pieces ---------- */

interface BiquadBP {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function makeBandpass(sr: number, freq: number, q: number): BiquadBP {
  const w0 = (TWO_PI * Math.min(sr * 0.45, Math.max(40, freq))) / sr;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  const alpha = sinW / (2 * Math.max(0.4, q));
  const a0 = 1 + alpha;
  return {
    b0: (sinW / 2) / a0,
    b1: 0,
    b2: (-sinW / 2) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
  };
}

function stepBiquad(f: BiquadBP, x: number): number {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = x;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}

interface WoodKnockOpts {
  /** Spectral tilt: 1.0 = normal walnut/boxwood piece, >1 = sharper clack, <1 = heavier board slam. */
  pitchScale?: number;
  /** Physical mass / decay scaling (1.0 = weighted Staunton piece). */
  weight?: number;
  /** High-frequency wood-edge contact crispness (0..1.2). */
  sharpness?: number;
  /** Include realistic 4.5ms edge-then-flat circular base micro-settle? */
  doubleContact?: boolean;
  seed: number;
}

/**
 * Dry, unpitched, noise-excited wooden chess piece foley (zero tonal marimba ring!):
 * - excites 4 tightly-damped low-Q wooden cavity & piece bandpass resonators (Q = 1.8..3.4)
 *   with a realistic 2-phase felt/wood impact impulse (edge tilt at t=0, flat base settle 4.5ms later),
 * - layered with a heavily-damped sub-170Hz wooden tabletop thud that vanishes in ~12ms.
 */
function synthWoodKnock(sr: number, opts: WoodKnockOpts): Float32Array {
  const rng = createRng(opts.seed);
  const p = opts.pitchScale ?? 1.0;
  const w = opts.weight ?? 1.0;
  const sharp = opts.sharpness ?? 0.72;
  const durSec = Math.min(0.14, 0.055 * Math.max(0.85, w));
  const out = allocBuf(durSec, sr);

  // Low-Q broadband wood formants — produce dry, natural "thock/clack" with ZERO pitched musical note!
  const bpTable = makeBandpass(sr, 245 * p, 2.1); // solid walnut board/table cavity thud
  const bpCore = makeBandpass(sr, 520 * p, 2.6);  // dense wooden chess piece body ("thock" core)
  const bpKnock = makeBandpass(sr, 1120 * p, 2.8); // hardwood mid-knock
  const bpEdge = makeBandpass(sr, 2450 * p, 1.9);  // crisp boxwood contact edge

  // Secondary micro-settle contact (weighted circular piece base tilts slightly then seats flat)
  const settleOffset = opts.doubleContact === false ? -1 : Math.floor((0.0044 + rng() * 0.0012) * sr);
  const exc1Len = Math.floor(0.0032 * sr);
  const exc2Len = Math.floor(0.0055 * sr);

  // Heavily-damped felt-base thump (unpitched single half-cycle impulse drop)
  let thudPhase = 0;

  for (let i = 0; i < out.length; i++) {
    const t = i / sr;

    // Build dry broadband impact excitation (primary contact + flat base settle)
    let exc = 0;
    if (i < exc1Len) {
      const env = Math.sin((i / exc1Len) * Math.PI);
      // Sharp wood impulse + micro-roughness noise
      exc += (0.55 + (rng() * 2 - 1) * 0.95) * env * (opts.doubleContact === false ? 1.0 : 0.65);
    }
    if (settleOffset > 0 && i >= settleOffset && i < settleOffset + exc2Len) {
      const j = i - settleOffset;
      const env = Math.sin((j / exc2Len) * Math.PI);
      exc += (0.65 + (rng() * 2 - 1) * 0.85) * env * 1.0;
    }

    const rTable = stepBiquad(bpTable, exc) * (1.15 * w);
    const rCore = stepBiquad(bpCore, exc) * 1.05;
    const rKnock = stepBiquad(bpKnock, exc) * (0.62 + 0.38 * sharp);
    const rEdge = stepBiquad(bpEdge, exc) * (0.28 + 0.58 * sharp);

    // Quick natural tabletop/felt weight thump (decays in ~10ms, zero tonal tail)
    const tBase = settleOffset > 0 ? Math.max(0, (i - settleOffset) / sr) : t;
    let thud = 0;
    if (settleOffset <= 0 || i >= settleOffset) {
      const fThud = (158 * p) * Math.exp(-tBase * 85) + 64 * p;
      thudPhase += (TWO_PI * fThud) / sr;
      thud = Math.sin(thudPhase) * Math.exp(-tBase / (0.0095 * w)) * (0.48 * w);
    }

    // Tight natural wood damping envelope prevents any ringing tail
    const damp = Math.exp(-t / (0.0155 * Math.pow(w, 0.85)));
    const atk = Math.min(1, i / Math.max(1, 0.0008 * sr));
    out[i] = softSat((rTable + rCore + rKnock + rEdge + thud) * damp * atk, 1.15);
  }

  addMicroRoom(out, sr, 0.06);
  return out;
}

/** Crisp hard boxwood-on-boxwood piece collision clack (used on captures & check rim-knock). */
function synthWoodClack(sr: number, pitchScale: number, seed: number): Float32Array {
  const rng = createRng(seed);
  const out = allocBuf(0.04, sr);
  const bp1 = makeBandpass(sr, 1380 * pitchScale, 3.2);
  const bp2 = makeBandpass(sr, 2850 * pitchScale, 2.4);
  const bp3 = makeBandpass(sr, 680 * pitchScale, 2.6);
  const impLen = Math.floor(0.0022 * sr);

  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let exc = 0;
    if (i < impLen) {
      const env = Math.sin((i / impLen) * Math.PI);
      exc = (0.65 + (rng() * 2 - 1) * 0.9) * env;
    }
    const y =
      stepBiquad(bp1, exc) * 1.15 +
      stepBiquad(bp2, exc) * 0.85 +
      stepBiquad(bp3, exc) * 0.55;
    out[i] = softSat(y * Math.exp(-t / 0.0085), 1.2);
  }
  return out;
}

/** Subtle damped warm wooden acoustic note (short, dry, tasteful — only for offer/promote/gameover accents). */
function synthSoftWoodTone(sr: number, freq: number, durSec: number, seed: number): Float32Array {
  const rng = createRng(seed);
  const out = allocBuf(durSec, sr);
  const impLen = Math.floor(0.003 * sr);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const f1 = Math.sin(TWO_PI * freq * t) * Math.exp(-t / (durSec * 0.28));
    const f2 = Math.sin(TWO_PI * freq * 2.0 * t) * Math.exp(-t / 0.025) * 0.16;
    let tap = 0;
    if (i < impLen) {
      tap = (rng() * 2 - 1) * Math.sin((i / impLen) * Math.PI) * 0.18;
    }
    const atk = Math.min(1, i / (0.002 * sr));
    out[i] = (f1 + f2 + tap) * atk;
  }
  return out;
}

function renderVanillaCue(kind: SoundKind, sr: number): Float32Array {
  switch (kind) {
    case 'move': {
      // Dry, crisp, weighted wooden chess piece "thock" (zero pitched marimba bloop)
      const buf = allocBuf(0.075, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 1.0, weight: 1.02, sharpness: 0.72, doubleContact: true, seed: 2101 }), 0, 1.0, sr);
      return masterCue(buf, sr, 0.86, 0.24);
    }

    case 'capture': {
      // Authentic crisp wooden capture: boxwood-on-boxwood piece sweep clack + heavier weighted landing thock!
      const buf = allocBuf(0.11, sr);
      mixInto(buf, synthWoodClack(sr, 1.08, 2201), 0, 0.92, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.92, weight: 1.18, sharpness: 0.85, doubleContact: true, seed: 2202 }), 0.017, 1.0, sr);
      return masterCue(buf, sr, 0.92, 0.27);
    }

    case 'castle': {
      // Clean King + Rook weighted wooden double-thock
      const buf = allocBuf(0.21, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.94, weight: 1.12, sharpness: 0.68, doubleContact: true, seed: 2301 }), 0, 0.96, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 1.08, weight: 0.94, sharpness: 0.78, doubleContact: true, seed: 2302 }), 0.092, 1.0, sr);
      return masterCue(buf, sr, 0.88, 0.25);
    }

    case 'check': {
      // Authoritative heavy wood slam + crisp wooden board-rim double-clack (100% dry acoustic wood!)
      const buf = allocBuf(0.17, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.98, weight: 1.24, sharpness: 0.92, doubleContact: false, seed: 2401 }), 0, 1.0, sr);
      mixInto(buf, synthWoodClack(sr, 1.24, 2402), 0.008, 0.78, sr);
      mixInto(buf, synthWoodClack(sr, 0.96, 2403), 0.056, 0.84, sr);
      addMicroRoom(buf, sr, 0.09);
      return masterCue(buf, sr, 0.92, 0.27);
    }

    case 'promote': {
      // Firm wooden piece placement + clean ascending acoustic accent
      const buf = allocBuf(0.32, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 1.04, weight: 1.08, sharpness: 0.8, doubleContact: true, seed: 2501 }), 0, 0.95, sr);
      mixInto(buf, synthSoftWoodTone(sr, 523.25, 0.14, 2502), 0.022, 0.45, sr);
      mixInto(buf, synthSoftWoodTone(sr, 659.25, 0.17, 2503), 0.09, 0.52, sr);
      mixInto(buf, synthSoftWoodTone(sr, 783.99, 0.22, 2504), 0.155, 0.56, sr);
      addMicroRoom(buf, sr, 0.1);
      return masterCue(buf, sr, 0.88, 0.25);
    }

    case 'drop_warning': {
      // Crisp wooden knuckle double-knock on the board ("tok-tok")
      const buf = allocBuf(0.24, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.84, weight: 0.95, sharpness: 0.65, doubleContact: false, seed: 2601 }), 0, 0.88, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.76, weight: 1.1, sharpness: 0.74, doubleContact: false, seed: 2602 }), 0.115, 1.0, sr);
      return masterCue(buf, sr, 0.86, 0.24);
    }

    case 'drop': {
      // Wooden trapdoor release: crisp latch click + heavy hollow walnut slam + tumbling pieces clattering!
      const buf = allocBuf(0.64, sr);
      mixInto(buf, synthWoodClack(sr, 1.35, 2700), 0, 0.65, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.52, weight: 2.1, sharpness: 0.62, doubleContact: false, seed: 2701 }), 0.012, 1.0, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.66, weight: 1.65, sharpness: 0.75, doubleContact: false, seed: 2702 }), 0.048, 0.82, sr);
      const clatters = [
        { t: 0.105, p: 1.28, g: 0.72 },
        { t: 0.168, p: 1.06, g: 0.64 },
        { t: 0.24, p: 1.38, g: 0.54 },
        { t: 0.315, p: 0.96, g: 0.45 },
        { t: 0.405, p: 1.2, g: 0.32 },
        { t: 0.5, p: 0.92, g: 0.2 },
      ];
      clatters.forEach((c, idx) => {
        mixInto(buf, synthWoodClack(sr, c.p, 2710 + idx), c.t, c.g, sr);
        mixInto(buf, synthWoodKnock(sr, { pitchScale: c.p * 0.9, weight: 0.72, sharpness: 0.88, doubleContact: false, seed: 2730 + idx }), c.t + 0.005, c.g * 0.62, sr);
      });
      addMicroRoom(buf, sr, 0.18);
      return masterCue(buf, sr, 0.92, 0.28);
    }

    case 'offer': {
      // Subtle understated acoustic notification chime
      const buf = allocBuf(0.32, sr);
      mixInto(buf, synthSoftWoodTone(sr, 523.25, 0.15, 2801), 0, 0.78, sr);
      mixInto(buf, synthSoftWoodTone(sr, 659.25, 0.21, 2802), 0.095, 0.84, sr);
      addMicroRoom(buf, sr, 0.12);
      return masterCue(buf, sr, 0.8, 0.22);
    }

    case 'gameover': {
      // Solid wooden placement knock + clean understated acoustic two-note resolve
      const buf = allocBuf(0.48, sr);
      mixInto(buf, synthWoodKnock(sr, { pitchScale: 0.94, weight: 1.16, sharpness: 0.76, doubleContact: true, seed: 2901 }), 0, 0.95, sr);
      mixInto(buf, synthSoftWoodTone(sr, 523.25, 0.18, 2902), 0.025, 0.62, sr);
      mixInto(buf, synthSoftWoodTone(sr, 392.0, 0.34, 2903), 0.135, 0.72, sr);
      addMicroRoom(buf, sr, 0.14);
      return masterCue(buf, sr, 0.88, 0.25);
    }
  }
}

export function renderSoundCue(pack: SoundPack, kind: SoundKind, sampleRate = SYNTH_SAMPLE_RATE): Float32Array {
  if (pack === 'acid') return renderAcidCue(kind, sampleRate);
  if (pack === 'vanilla') return renderVanillaCue(kind, sampleRate);
  return renderFunkCue(kind, sampleRate);
}
