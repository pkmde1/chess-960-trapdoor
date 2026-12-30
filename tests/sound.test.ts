import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_SOUND_KINDS, SOUND_PACK_LABELS, SOUND_PACK_ORDER, type SoundKind, type SoundPack } from '../src/ui/sound';

const SOUNDS_DIR = path.resolve(process.cwd(), 'public', 'sounds');

interface WavMetrics {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  durationMs: number;
  byteSize: number;
  peak: number;
  rmsDb: number;
  hpRmsDb: number;
  dc: number;
  endSample: number;
}

function inspectWav(filePath: string): WavMetrics {
  const buf = fs.readFileSync(filePath);
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
  expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
  expect(buf.toString('ascii', 12, 16)).toBe('fmt ');
  const audioFmt = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bitsPerSample = buf.readUInt16LE(34);
  expect(audioFmt).toBe(1);
  expect(channels).toBe(1);
  expect(bitsPerSample).toBe(16);
  expect(buf.toString('ascii', 36, 40)).toBe('data');

  const dataBytes = buf.readUInt32LE(40);
  const numSamples = dataBytes / 2;
  const samples = new Float32Array(numSamples);
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < numSamples; i++) {
    const x = buf.readInt16LE(44 + i * 2) / 32768;
    expect(Number.isFinite(x)).toBe(true);
    samples[i] = x;
    const a = Math.abs(x);
    if (a > peak) peak = a;
    sum += x;
  }

  // Active-window RMS and >200 Hz laptop-speaker energy
  const gate = peak * 0.04;
  const rc = 1 / (2 * Math.PI * 200);
  const alpha = rc / (rc + 1 / sampleRate);
  let prevIn = 0;
  let prevOut = 0;
  let sumSq = 0;
  let hpSumSq = 0;
  let count = 0;
  for (let i = 0; i < numSamples; i++) {
    const x = samples[i];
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
  return {
    sampleRate,
    channels,
    bitsPerSample,
    durationMs: Math.round((numSamples / sampleRate) * 1000),
    byteSize: buf.length,
    peak,
    rmsDb: 20 * Math.log10(Math.max(rms, 1e-9)),
    hpRmsDb: 20 * Math.log10(Math.max(hpRms, 1e-9)),
    dc: Math.abs(sum / Math.max(1, numSamples)),
    endSample: Math.abs(samples[numSamples - 1] ?? 0),
  };
}

describe('Self-hosted WAV sound packs (Vanilla default, Funk, Acid House)', () => {
  it('sets Vanilla as default followed by Funk then Acid House', () => {
    expect(SOUND_PACK_ORDER).toEqual(['vanilla', 'funk', 'acid']);
    expect(SOUND_PACK_LABELS).toEqual({
      vanilla: 'Vanilla',
      funk: 'Funk',
      acid: 'Acid House',
    });
    expect(ALL_SOUND_KINDS).toEqual([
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
    ]);
  });

  const metricsByPack: Record<SoundPack, Record<SoundKind, WavMetrics>> = {
    vanilla: {} as Record<SoundKind, WavMetrics>,
    funk: {} as Record<SoundKind, WavMetrics>,
    acid: {} as Record<SoundKind, WavMetrics>,
  };

  for (const pack of SOUND_PACK_ORDER) {
    describe(`pack: ${pack}`, () => {
      for (const kind of ALL_SOUND_KINDS) {
        it(`ships valid calibrated 32 kHz mono PCM WAV for ${kind}`, () => {
          const p = path.join(SOUNDS_DIR, pack, `${kind}.wav`);
          expect(fs.existsSync(p)).toBe(true);
          const m = inspectWav(p);
          metricsByPack[pack][kind] = m;

          expect(m.sampleRate).toBe(32_000);
          expect(m.durationMs).toBeGreaterThanOrEqual(70);
          expect(m.durationMs).toBeLessThanOrEqual(1100);
          expect(m.byteSize).toBeLessThan(70_000);
          expect(m.peak).toBeGreaterThan(0.55);
          expect(m.peak).toBeLessThanOrEqual(0.96);
          expect(m.rmsDb).toBeGreaterThan(-15.5);
          expect(m.rmsDb).toBeLessThan(-8.0);
          expect(m.hpRmsDb).toBeGreaterThan(-20.0);
          expect(m.dc).toBeLessThan(0.01);
          expect(m.endSample).toBeLessThan(0.005);
        });
      }
    });
  }

  it('maintains clear move vs capture contrast across all three packs', () => {
    for (const pack of SOUND_PACK_ORDER) {
      const mv = inspectWav(path.join(SOUNDS_DIR, pack, 'move.wav'));
      const cap = inspectWav(path.join(SOUNDS_DIR, pack, 'capture.wav'));
      // Capture must be distinctly longer and louder than a quiet move
      expect(cap.durationMs).toBeGreaterThan(mv.durationMs + 50);
      expect(cap.rmsDb).toBeGreaterThan(mv.rmsDb + 0.8);
      expect(cap.peak).toBeGreaterThan(mv.peak);
    }
  });
});
