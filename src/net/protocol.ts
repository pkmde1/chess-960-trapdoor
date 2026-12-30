import type { Color } from 'chessops/types';
import { STANDARD_960_ID } from '../engine/chess960';
import type { GameOutcome, RulesConfig, TerminationReason } from '../engine/trapdoor';

export const DROP_MOVE_MIN = 3;
export const DROP_MOVE_MAX = 30;
export const MAX_NAME_LENGTH = 24;
const MAX_CLOCK_MS = 3 * 3600 * 1000;
const MAX_MOVES_IN_SYNC = 1000;

export interface TimeControl {
  initialMs: number;
  incrementMs: number;
}

export interface RoomInvite {
  roomId: string;
  rules: RulesConfig;
  chess960Id: number;
  timeControl: TimeControl | null;
  hostColor: Color;
}

export interface SerializedMove {
  ply: number;
  uci: string;
  spentMs: number;
  whiteMsAfter: number;
  blackMsAfter: number;
}

export interface SyncSnapshot {
  gameNumber: number;
  stateRev: number;
  rules: RulesConfig;
  chess960Id: number;
  timeControl: TimeControl | null;
  whiteId: string | null;
  blackId: string | null;
  whiteName: string;
  blackName: string;
  moves: SerializedMove[];
  whiteMs: number;
  blackMs: number;
  manualOutcome?: GameOutcome;
}

export type RematchMode = 'same' | 'new';

export type WireMessage =
  | {
      type: 'hello';
      name: string;
      explicitName?: boolean;
      isHost?: boolean;
      preferredColor?: Color;
      gameNumber: number;
      stateRev: number;
    }
  | {
      type: 'sync_req';
      gameNumber: number;
      stateRev: number;
    }
  | {
      type: 'sync_state';
      snapshot: SyncSnapshot;
    }
  | {
      type: 'move';
      gameNumber: number;
      stateRev: number;
      ply: number;
      uci: string;
      spentMs: number;
      whiteMs: number;
      blackMs: number;
    }
  | {
      type: 'resign';
      gameNumber: number;
      stateRev: number;
    }
  | {
      type: 'timeout';
      gameNumber: number;
      stateRev: number;
      flagged: Color;
    }
  | {
      type: 'draw_offer';
      gameNumber: number;
      ply: number;
    }
  | {
      type: 'draw_response';
      gameNumber: number;
      ply: number;
      accept: boolean;
      stateRev: number;
    }
  | {
      type: 'takeback_offer';
      gameNumber: number;
      ply: number;
      toPly: number;
    }
  | {
      type: 'takeback_response';
      gameNumber: number;
      ply: number;
      accept: boolean;
      toPly: number;
      stateRev: number;
    }
  | {
      type: 'rematch_offer';
      gameNumber: number;
      mode: RematchMode;
      proposedSeed: number;
    }
  | {
      type: 'rematch_response';
      gameNumber: number;
      accept: boolean;
      mode: RematchMode;
      seed: number;
    };

export function sanitizeDisplayName(val: unknown): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

export function generateRoomId(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    for (const b of bytes) out += alphabet[b % alphabet.length];
    return out;
  }
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

export function formatTimeControl(tc: TimeControl | null): string {
  if (!tc) return 'Untimed';
  const mins = tc.initialMs / 60000;
  const minStr = Number.isInteger(mins) ? String(mins) : mins.toFixed(1);
  const incSec = Math.round(tc.incrementMs / 1000);
  return `${minStr}+${incSec}`;
}

export function formatTimeControlPgn(tc: TimeControl | null): string {
  if (!tc) return '-';
  return `${Math.round(tc.initialMs / 1000)}+${Math.round(tc.incrementMs / 1000)}`;
}

export function parseTimeControlParam(raw: string | null): TimeControl | null {
  if (!raw || raw === 'none' || raw === '-') return null;
  const m = raw.match(/^(\d+)\+(\d+)$/);
  if (!m) return null;
  const initialSec = Number(m[1]);
  const incSec = Number(m[2]);
  if (!Number.isFinite(initialSec) || initialSec <= 0 || !Number.isFinite(incSec) || incSec < 0) return null;
  return {
    initialMs: Math.min(initialSec, 3600 * 3) * 1000,
    incrementMs: Math.min(incSec, 600) * 1000,
  };
}

export function encodeRoomHash(invite: RoomInvite): string {
  const params = new URLSearchParams();
  params.set('room', invite.roomId);
  params.set('c960', invite.rules.chess960 ? '1' : '0');
  if (invite.rules.chess960) {
    params.set('seed', String(invite.chess960Id));
  }
  params.set('td', invite.rules.trapDoor ? '1' : '0');
  if (invite.rules.trapDoor) {
    params.set('drop', String(invite.rules.dropMove));
  }
  params.set('tc', invite.timeControl ? formatTimeControlPgn(invite.timeControl) : 'none');
  params.set('host', invite.hostColor === 'white' ? 'w' : 'b');
  return `#${params.toString()}`;
}

export function parseRoomHash(hash: string): RoomInvite | null {
  const clean = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!clean) return null;
  const params = new URLSearchParams(clean);
  const roomId = params.get('room')?.trim();
  if (!roomId || !/^[a-zA-Z0-9_-]{4,32}$/.test(roomId)) return null;

  const chess960 = params.get('c960') !== '0';
  const seedStr = params.get('seed');
  const rawSeed = seedStr !== null && seedStr.trim() !== '' ? Number(seedStr) : NaN;
  const chess960Id =
    chess960 && Number.isInteger(rawSeed) && rawSeed >= 0 && rawSeed <= 959 ? rawSeed : STANDARD_960_ID;

  const trapDoor = params.get('td') !== '0';
  const dropStr = params.get('drop');
  const rawDrop = dropStr !== null && dropStr.trim() !== '' ? Number(dropStr) : NaN;
  const dropMove =
    Number.isInteger(rawDrop) && rawDrop >= DROP_MOVE_MIN && rawDrop <= DROP_MOVE_MAX ? rawDrop : 12;

  const timeControl = parseTimeControlParam(params.get('tc'));
  const hostColor: Color = params.get('host') === 'b' ? 'black' : 'white';

  return {
    roomId,
    rules: { chess960, trapDoor, dropMove },
    chess960Id,
    timeControl,
    hostColor,
  };
}

// ---- Strict runtime wire validation ----------------------------------------

const VALID_MANUAL_REASONS = new Set<TerminationReason>(['resignation', 'agreement', 'timeout', 'insufficient']);

function isColor(v: unknown): v is Color {
  return v === 'white' || v === 'black';
}

function isRematchMode(v: unknown): v is RematchMode {
  return v === 'same' || v === 'new';
}

function isNonNegInt(v: unknown, max = 1_000_000): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
}

function isPosInt(v: unknown, max = 1_000_000): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;
}

function isValidClockMs(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_CLOCK_MS * 2;
}

function isValidId(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 3 && v.length <= 128;
}

function isValidSeed(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 959;
}

function parseSnapshot(raw: unknown): SyncSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.stateRev, 1_000_000)) return null;
  if (!isValidSeed(o.chess960Id)) return null;

  if (!o.rules || typeof o.rules !== 'object') return null;
  const r = o.rules as Record<string, unknown>;
  if (
    typeof r.chess960 !== 'boolean' ||
    typeof r.trapDoor !== 'boolean' ||
    !isNonNegInt(r.dropMove, DROP_MOVE_MAX) ||
    r.dropMove < DROP_MOVE_MIN
  ) {
    return null;
  }

  let timeControl: TimeControl | null = null;
  if (o.timeControl !== null && o.timeControl !== undefined) {
    if (typeof o.timeControl !== 'object') return null;
    const tc = o.timeControl as Record<string, unknown>;
    if (!isValidClockMs(tc.initialMs) || tc.initialMs <= 0 || !isValidClockMs(tc.incrementMs)) return null;
    timeControl = { initialMs: tc.initialMs, incrementMs: tc.incrementMs };
  }

  const whiteId = o.whiteId === null ? null : isValidId(o.whiteId) ? o.whiteId : undefined;
  const blackId = o.blackId === null ? null : isValidId(o.blackId) ? o.blackId : undefined;
  if (whiteId === undefined || blackId === undefined) return null;
  if (whiteId !== null && whiteId === blackId) return null;

  if (!isValidClockMs(o.whiteMs) || !isValidClockMs(o.blackMs)) return null;
  if (!Array.isArray(o.moves) || o.moves.length > MAX_MOVES_IN_SYNC) return null;

  const moves: SerializedMove[] = [];
  for (let i = 0; i < o.moves.length; i++) {
    const m = o.moves[i] as Record<string, unknown> | null;
    if (
      !m ||
      typeof m !== 'object' ||
      m.ply !== i + 1 ||
      typeof m.uci !== 'string' ||
      m.uci.length < 4 ||
      m.uci.length > 9 ||
      !isValidClockMs(m.spentMs) ||
      !isValidClockMs(m.whiteMsAfter) ||
      !isValidClockMs(m.blackMsAfter)
    ) {
      return null;
    }
    moves.push({
      ply: m.ply,
      uci: m.uci,
      spentMs: m.spentMs,
      whiteMsAfter: m.whiteMsAfter,
      blackMsAfter: m.blackMsAfter,
    });
  }

  let manualOutcome: GameOutcome | undefined;
  if (o.manualOutcome !== undefined) {
    if (!o.manualOutcome || typeof o.manualOutcome !== 'object') return null;
    const mo = o.manualOutcome as Record<string, unknown>;
    if (typeof mo.reason !== 'string' || !VALID_MANUAL_REASONS.has(mo.reason as TerminationReason)) return null;
    const reason = mo.reason as TerminationReason;
    if (reason === 'resignation' || reason === 'timeout') {
      if (!isColor(mo.winner)) return null;
      manualOutcome = { winner: mo.winner, reason };
    } else {
      if (mo.winner !== undefined) return null;
      manualOutcome = { reason };
    }
  }

  return {
    gameNumber: o.gameNumber,
    stateRev: o.stateRev,
    rules: { chess960: r.chess960, trapDoor: r.trapDoor, dropMove: r.dropMove },
    chess960Id: o.chess960Id,
    timeControl,
    whiteId,
    blackId,
    whiteName: sanitizeDisplayName(o.whiteName) || 'White',
    blackName: sanitizeDisplayName(o.blackName) || 'Black',
    moves,
    whiteMs: o.whiteMs,
    blackMs: o.blackMs,
    manualOutcome,
  };
}

/** Validate and normalize any untrusted wire payload before it touches RoomController. */
export function parseWireMessage(raw: unknown): WireMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;

  switch (o.type) {
    case 'hello':
      if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.stateRev)) return null;
      if (o.preferredColor !== undefined && !isColor(o.preferredColor)) return null;
      if (o.isHost !== undefined && typeof o.isHost !== 'boolean') return null;
      if (o.explicitName !== undefined && typeof o.explicitName !== 'boolean') return null;
      return {
        type: 'hello',
        name: sanitizeDisplayName(o.name),
        explicitName: o.explicitName,
        isHost: o.isHost,
        preferredColor: o.preferredColor,
        gameNumber: o.gameNumber,
        stateRev: o.stateRev,
      };

    case 'sync_req':
      if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.stateRev)) return null;
      return { type: 'sync_req', gameNumber: o.gameNumber, stateRev: o.stateRev };

    case 'sync_state': {
      const snapshot = parseSnapshot(o.snapshot);
      return snapshot ? { type: 'sync_state', snapshot } : null;
    }

    case 'move':
      if (
        !isPosInt(o.gameNumber, 10_000) ||
        !isNonNegInt(o.stateRev) ||
        !isPosInt(o.ply, MAX_MOVES_IN_SYNC) ||
        typeof o.uci !== 'string' ||
        o.uci.length < 4 ||
        o.uci.length > 9 ||
        !isValidClockMs(o.spentMs) ||
        !isValidClockMs(o.whiteMs) ||
        !isValidClockMs(o.blackMs)
      ) {
        return null;
      }
      return {
        type: 'move',
        gameNumber: o.gameNumber,
        stateRev: o.stateRev,
        ply: o.ply,
        uci: o.uci,
        spentMs: o.spentMs,
        whiteMs: o.whiteMs,
        blackMs: o.blackMs,
      };

    case 'resign':
      if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.stateRev)) return null;
      return { type: 'resign', gameNumber: o.gameNumber, stateRev: o.stateRev };

    case 'timeout':
      if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.stateRev) || !isColor(o.flagged)) return null;
      return { type: 'timeout', gameNumber: o.gameNumber, stateRev: o.stateRev, flagged: o.flagged };

    case 'draw_offer':
      if (!isPosInt(o.gameNumber, 10_000) || !isNonNegInt(o.ply, MAX_MOVES_IN_SYNC)) return null;
      return { type: 'draw_offer', gameNumber: o.gameNumber, ply: o.ply };

    case 'draw_response':
      if (
        !isPosInt(o.gameNumber, 10_000) ||
        !isNonNegInt(o.ply, MAX_MOVES_IN_SYNC) ||
        typeof o.accept !== 'boolean' ||
        !isNonNegInt(o.stateRev)
      ) {
        return null;
      }
      return {
        type: 'draw_response',
        gameNumber: o.gameNumber,
        ply: o.ply,
        accept: o.accept,
        stateRev: o.stateRev,
      };

    case 'takeback_offer':
      if (
        !isPosInt(o.gameNumber, 10_000) ||
        !isNonNegInt(o.ply, MAX_MOVES_IN_SYNC) ||
        !isNonNegInt(o.toPly, MAX_MOVES_IN_SYNC) ||
        o.toPly >= o.ply
      ) {
        return null;
      }
      return { type: 'takeback_offer', gameNumber: o.gameNumber, ply: o.ply, toPly: o.toPly };

    case 'takeback_response':
      if (
        !isPosInt(o.gameNumber, 10_000) ||
        !isNonNegInt(o.ply, MAX_MOVES_IN_SYNC) ||
        typeof o.accept !== 'boolean' ||
        !isNonNegInt(o.toPly, MAX_MOVES_IN_SYNC) ||
        !isNonNegInt(o.stateRev)
      ) {
        return null;
      }
      return {
        type: 'takeback_response',
        gameNumber: o.gameNumber,
        ply: o.ply,
        accept: o.accept,
        toPly: o.toPly,
        stateRev: o.stateRev,
      };

    case 'rematch_offer':
      if (!isPosInt(o.gameNumber, 10_000) || !isRematchMode(o.mode) || !isValidSeed(o.proposedSeed)) return null;
      return {
        type: 'rematch_offer',
        gameNumber: o.gameNumber,
        mode: o.mode,
        proposedSeed: o.proposedSeed,
      };

    case 'rematch_response':
      if (
        !isPosInt(o.gameNumber, 10_000) ||
        typeof o.accept !== 'boolean' ||
        !isRematchMode(o.mode) ||
        !isValidSeed(o.seed)
      ) {
        return null;
      }
      return {
        type: 'rematch_response',
        gameNumber: o.gameNumber,
        accept: o.accept,
        mode: o.mode,
        seed: o.seed,
      };

    default:
      return null;
  }
}

export function isWireMessage(val: unknown): val is WireMessage {
  return parseWireMessage(val) !== null;
}
