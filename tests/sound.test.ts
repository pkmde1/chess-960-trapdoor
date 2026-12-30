import { describe, expect, it } from 'vitest';
import {
  ALL_SOUND_KINDS,
  renderSoundCue,
  SOUND_PACK_LABELS,
  SOUND_PACK_ORDER,
  SYNTH_SAMPLE_RATE,
} from '../src/ui/soundSynth';

function measureBuffer(buf: Float32Array, sr: number) {
  let peak = 0;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  let hpSumSq = 0;
  let prevIn = 0;
  let prevOut = 0;
  const rc = 1 / (2 * Math.PI * 200);
  const alpha = rc / (rc + 1 / sr);

  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    expect(Number.isFinite(x)).toBe(true);
    const a = Math.abs(x);
    if (a > peak) peak = a;
    sum += x;
  }

  const gate = peak * 0.04;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const hp = alpha * (prevOut + x - prevIn);
    prevIn = x;
    prevOut = hp;
    if (Math.abs(x) >= gate) {
      sumSq += x * x;
      hpSumSq += hp * hp;
      count++;
    }
  }

  const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
  const hpRms = count > 0 ? Math.sqrt(hpSumSq / count) : 0;
  const dc = Math.abs(sum / Math.max(1, buf.length));
  return {
    peak,
    rmsDb: 20 * Math.log10(Math.max(rms, 1e-9)),
    hpRmsDb: 20 * Math.log10(Math.max(hpRms, 1e-9)),
    dc,
  };
}

describe('soundSynth DSP packs (Funk, Acid House, Vanilla)', () => {
  it('exposes exactly the 3 configured packs with display labels', () => {
    expect(SOUND_PACK_ORDER).toEqual(['funk', 'acid', 'vanilla']);
    expect(SOUND_PACK_LABELS).toEqual({
      funk: 'Funk',
      acid: 'Acid House',
      vanilla: 'Vanilla',
    });
    expect(ALL_SOUND_KINDS).toHaveLength(9);
  });

  for (const pack of SOUND_PACK_ORDER) {
    describe(`pack: ${pack}`, () => {
      for (const kind of ALL_SOUND_KINDS) {
        it(`renders ${kind} cleanly with balanced loudness and laptop-speaker presence`, () => {
          const buf = renderSoundCue(pack, kind, SYNTH_SAMPLE_RATE);
          expect(buf.length).toBeGreaterThanOrEqual(Math.floor(0.06 * SYNTH_SAMPLE_RATE));
          expect(buf.length).toBeLessThanOrEqual(Math.ceil(1.2 * SYNTH_SAMPLE_RATE));

          const m = measureBuffer(buf, SYNTH_SAMPLE_RATE);
          // Zero clipping past unity ceiling, audible peak
          expect(m.peak).toBeGreaterThan(0.5);
          expect(m.peak).toBeLessThanOrEqual(0.96);
          // Calibrated active RMS across all 27 cues (-14 dB to -7.5 dB)
          expect(m.rmsDb).toBeGreaterThan(-14);
          expect(m.rmsDb).toBeLessThan(-7.5);
          // Audible >200 Hz harmonic/transient energy so laptop speakers never drop quiet moves
          expect(m.hpRmsDb).toBeGreaterThan(-17.5);
          // Negligible DC offset
          expect(m.dc).toBeLessThan(0.01);
          // Click-free tail
          expect(Math.abs(buf[buf.length - 1])).toBeLessThan(0.002);
        });
      }
    });
  }

  it('produces deterministic bit-exact PCM buffers across repeated renders', () => {
    const a = renderSoundCue('funk', 'capture', SYNTH_SAMPLE_RATE);
    const b = renderSoundCue('funk', 'capture', SYNTH_SAMPLE_RATE);
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) {
      expect(a[i]).toBe(b[i]);
    }
  });

  it('renders distinct waveforms across the 3 sound packs for move and capture', () => {
    const funkMove = renderSoundCue('funk', 'move', SYNTH_SAMPLE_RATE);
    const acidMove = renderSoundCue('acid', 'move', SYNTH_SAMPLE_RATE);
    const vanillaMove = renderSoundCue('vanilla', 'move', SYNTH_SAMPLE_RATE);
    expect(funkMove.length).not.toBe(vanillaMove.length);
    expect(acidMove.length).not.toBe(vanillaMove.length);
    let diffFunkAcid = 0;
    const minLen = Math.min(funkMove.length, acidMove.length);
    for (let i = 0; i < minLen; i++) diffFunkAcid += Math.abs(funkMove[i] - acidMove[i]);
    expect(diffFunkAcid / minLen).toBeGreaterThan(0.05);
  });
});
