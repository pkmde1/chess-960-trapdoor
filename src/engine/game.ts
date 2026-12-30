import type { Color, Role, Square } from 'chessops/types';
import { makeSquare, opposite, squareFile, squareRank } from 'chessops/util';
import { STANDARD_960_ID } from './chess960';
import {
  DEFAULT_RULES,
  type DroppedPiece,
  type GameOutcome,
  type PromoRole,
  type RulesConfig,
  type TrapDoorMove,
  TrapDoorPosition,
  moveToUci,
} from './trapdoor';

const SAN_PIECE: Record<Role, string> = {
  pawn: '',
  knight: 'N',
  bishop: 'B',
  rook: 'R',
  queen: 'Q',
  king: 'K',
};

const FILES = 'abcdefgh';

export const PIECE_VALUES: Record<Role, number> = {
  pawn: 1,
  knight: 3,
  bishop: 3,
  rook: 5,
  queen: 9,
  king: 0,
};

export interface MoveRecord {
  ply: number;
  color: Color;
  fullmove: number;
  uci: string;
  san: string;
  from: Square;
  to: Square;
  fenAfter: string;
  spentMs: number;
  captured: boolean;
  capturedRole?: Role;
  isCheck: boolean;
  isCastle: boolean;
  isPromotion: boolean;
  inPlacePromotion?: PromoRole;
  droppedPieces: readonly DroppedPiece[];
}

export interface MaterialSummary {
  /** Missing opponent pieces (shown under a player's bar, sorted Q/R/B/N/P). */
  capturedByWhite: Role[];
  capturedByBlack: Role[];
  /** Positive means White is ahead in material; negative means Black is ahead. */
  balance: number;
}

export interface PgnMeta {
  whiteName?: string;
  blackName?: string;
  date?: string;
  timeControl?: string;
}

export function formatSan(
  before: TrapDoorPosition,
  move: TrapDoorMove,
  after: TrapDoorPosition,
  allLegal?: readonly TrapDoorMove[],
): string {
  const suffix = formatCheckSuffix(after);

  if (move.inPlacePromotion) {
    const promoChar = SAN_PIECE[move.inPlacePromotion];
    const sqStr = makeSquare(move.from);
    const toStr = makeSquare(move.to);
    const captured = before.board.get(move.to) !== undefined;
    // Single token (no internal space) so PGN parsers keep one ply as one SAN token
    return `${sqStr}=${promoChar},${promoChar}${captured ? 'x' : ''}${toStr}${suffix}`;
  }

  if (move.castlingSide) {
    return `${move.castlingSide === 'h' ? 'O-O' : 'O-O-O'}${suffix}`;
  }

  const moving = before.board.get(move.from);
  if (!moving) return moveToUci(move, before.rules.chess960);

  const isEp = moving.role === 'pawn' && move.to === before.epSquare;
  const captured = before.board.get(move.to) !== undefined || isEp;
  const toStr = makeSquare(move.to);

  if (moving.role === 'pawn') {
    const promoStr = move.promotion ? `=${SAN_PIECE[move.promotion]}` : '';
    if (captured) {
      return `${FILES[squareFile(move.from)]}x${toStr}${promoStr}${suffix}`;
    }
    return `${toStr}${promoStr}${suffix}`;
  }

  // Piece disambiguation
  const legal = allLegal ?? before.legalMoves();
  const peers = legal.filter(
    (m) =>
      !m.inPlacePromotion &&
      !m.castlingSide &&
      m.from !== move.from &&
      m.to === move.to &&
      before.board.get(m.from)?.role === moving.role,
  );
  let disambig = '';
  if (peers.length > 0) {
    const sameFile = peers.some((m) => squareFile(m.from) === squareFile(move.from));
    const sameRank = peers.some((m) => squareRank(m.from) === squareRank(move.from));
    if (!sameFile) {
      disambig = FILES[squareFile(move.from)];
    } else if (!sameRank) {
      disambig = String(squareRank(move.from) + 1);
    } else {
      disambig = makeSquare(move.from);
    }
  }

  return `${SAN_PIECE[moving.role]}${disambig}${captured ? 'x' : ''}${toStr}${suffix}`;
}

function formatCheckSuffix(after: TrapDoorPosition): string {
  const outcome = after.positionOutcome();
  if (outcome?.reason === 'checkmate') return '#';
  if (
    outcome?.reason === 'king_exploded' ||
    outcome?.reason === 'kings_exploded' ||
    outcome?.reason === 'king_captured'
  ) {
    return '';
  }
  if (after.inCheck()) return '+';
  return '';
}

const ROLE_SORT_ORDER: Record<Role, number> = {
  queen: 0,
  rook: 1,
  bishop: 2,
  knight: 3,
  pawn: 4,
  king: 5,
};

export function computeMaterial(
  currentPos: TrapDoorPosition,
  movesUpToPly: readonly MoveRecord[],
): MaterialSummary {
  const roles: readonly Role[] = ['queen', 'rook', 'bishop', 'knight', 'pawn'];
  const count = (pos: TrapDoorPosition, color: Color, role: Role): number =>
    pos.board[role].intersect(pos.board[color]).size();

  let whitePts = 0;
  let blackPts = 0;
  for (const role of roles) {
    whitePts += count(currentPos, 'white', role) * PIECE_VALUES[role];
    blackPts += count(currentPos, 'black', role) * PIECE_VALUES[role];
  }

  // Track genuinely captured pieces only (excluding rim-dropped pieces and avoiding promotion miscounts)
  const capturedByWhite: Role[] = [];
  const capturedByBlack: Role[] = [];
  for (const m of movesUpToPly) {
    if (m.captured && m.capturedRole && m.capturedRole !== 'king') {
      if (m.color === 'white') capturedByWhite.push(m.capturedRole);
      else capturedByBlack.push(m.capturedRole);
    }
  }
  capturedByWhite.sort((a, b) => ROLE_SORT_ORDER[a] - ROLE_SORT_ORDER[b]);
  capturedByBlack.sort((a, b) => ROLE_SORT_ORDER[a] - ROLE_SORT_ORDER[b]);

  return {
    capturedByWhite,
    capturedByBlack,
    balance: whitePts - blackPts,
  };
}

export function outcomeResultString(outcome: GameOutcome | undefined): string {
  if (!outcome) return '*';
  if (outcome.winner === 'white') return '1-0';
  if (outcome.winner === 'black') return '0-1';
  return '1/2-1/2';
}

export function outcomeLabel(outcome: GameOutcome): string {
  const winnerName = outcome.winner === 'white' ? 'White' : outcome.winner === 'black' ? 'Black' : '';
  switch (outcome.reason) {
    case 'checkmate':
      return `${winnerName} wins by checkmate`;
    case 'stalemate':
      return 'Draw by stalemate';
    case 'king_exploded':
      return `${winnerName} wins (opponent king fell)`;
    case 'kings_exploded':
      return 'Draw (both kings fell)';
    case 'king_captured':
      return `${winnerName} wins (king captured)`;
    case 'threefold':
      return 'Draw by threefold repetition';
    case 'fifty_move':
      return 'Draw by 50-move rule';
    case 'insufficient':
      return 'Draw by insufficient material';
    case 'resignation':
      return `${winnerName} wins by resignation`;
    case 'agreement':
      return 'Draw by agreement';
    case 'timeout':
      return `${winnerName} wins on time`;
  }
}

export function variantTitle(rules: RulesConfig, chess960Id: number): string {
  const parts: string[] = [];
  if (rules.chess960) parts.push(`Chess960 #${chess960Id}`);
  if (rules.trapDoor) parts.push(`Trap Door (${rules.dropMove})`);
  return parts.length > 0 ? parts.join(' + ') : 'Standard Chess';
}

export class TrapDoorGame {
  readonly rules: RulesConfig;
  readonly chess960Id: number;
  readonly startFen: string;
  private positions: TrapDoorPosition[];
  private moveLog: MoveRecord[];
  private repKeys: string[];
  private manualOutcome: GameOutcome | undefined;

  constructor(options?: {
    rules?: RulesConfig;
    chess960Id?: number;
    startFen?: string;
  }) {
    this.rules = { ...(options?.rules ?? DEFAULT_RULES) };
    this.chess960Id = this.rules.chess960 ? (options?.chess960Id ?? STANDARD_960_ID) : STANDARD_960_ID;
    const startPos = options?.startFen
      ? TrapDoorPosition.fromFen(options.startFen, this.rules)
      : TrapDoorPosition.fromStart(this.rules, this.chess960Id);
    this.startFen = startPos.toFen();
    this.positions = [startPos];
    this.moveLog = [];
    this.repKeys = [startPos.repetitionKey()];
  }

  get startPosition(): TrapDoorPosition {
    return this.positions[0];
  }

  get current(): TrapDoorPosition {
    return this.positions[this.positions.length - 1];
  }

  get ply(): number {
    return this.moveLog.length;
  }

  get moves(): readonly MoveRecord[] {
    return this.moveLog;
  }

  positionAt(ply: number): TrapDoorPosition {
    const clamped = Math.max(0, Math.min(ply, this.positions.length - 1));
    return this.positions[clamped];
  }

  get outcome(): GameOutcome | undefined {
    if (this.manualOutcome) return this.manualOutcome;
    const posOutcome = this.current.positionOutcome();
    if (posOutcome) return posOutcome;

    const latestKey = this.repKeys[this.repKeys.length - 1];
    let count = 0;
    for (const k of this.repKeys) {
      if (k === latestKey) count++;
    }
    if (count >= 3) return { reason: 'threefold' };
    if (this.current.halfmoves >= 100) return { reason: 'fifty_move' };
    return undefined;
  }

  get isOver(): boolean {
    return this.outcome !== undefined;
  }

  playUci(uci: string, spentMs = 0): MoveRecord {
    if (this.isOver) {
      throw new Error('Cannot play a move after the game has ended');
    }
    const before = this.current;
    const allLegal = before.legalMoves();
    const { move, child } = before.playUci(uci);
    const san = formatSan(before, move, child, allLegal);
    const moving = before.board.get(move.from);
    const isEp = !move.castlingSide && !move.inPlacePromotion && moving?.role === 'pawn' && move.to === before.epSquare;
    const directTarget = move.castlingSide ? undefined : before.board.get(move.to);
    const capturedRole: Role | undefined = isEp ? 'pawn' : directTarget?.role;
    const captured = capturedRole !== undefined;

    const record: MoveRecord = {
      ply: this.moveLog.length + 1,
      color: before.turn,
      fullmove: before.fullmoves,
      uci: moveToUci(move, this.rules.chess960),
      san,
      from: move.from,
      to: move.to,
      fenAfter: child.toFen(),
      spentMs: Math.max(0, Math.round(spentMs)),
      captured,
      capturedRole,
      isCheck: child.inCheck(),
      isCastle: Boolean(move.castlingSide),
      isPromotion: Boolean(move.promotion || move.inPlacePromotion),
      inPlacePromotion: move.inPlacePromotion,
      droppedPieces: child.droppedPieces,
    };

    this.positions.push(child);
    this.moveLog.push(record);
    this.repKeys.push(child.repetitionKey());
    return record;
  }

  /** Revert `plies` half-moves cleanly (safe across the move-N drop). */
  takeback(plies: number): number {
    const actual = Math.max(0, Math.min(plies, this.moveLog.length));
    if (actual === 0) return 0;
    this.positions = this.positions.slice(0, this.positions.length - actual);
    this.moveLog = this.moveLog.slice(0, this.moveLog.length - actual);
    this.repKeys = this.repKeys.slice(0, this.repKeys.length - actual);
    this.manualOutcome = undefined;
    return actual;
  }

  resign(loser: Color): void {
    if (this.isOver) return;
    this.manualOutcome = { winner: opposite(loser), reason: 'resignation' };
  }

  agreeDraw(): void {
    if (this.isOver) return;
    this.manualOutcome = { reason: 'agreement' };
  }

  flagTimeout(flaggedSide: Color): void {
    if (this.isOver) return;
    const opp = opposite(flaggedSide);
    // FIDE timeout vs insufficient material rule: draw if opponent cannot possibly mate
    if (this.current.hasInsufficientMaterial(opp)) {
      this.manualOutcome = { reason: 'insufficient' };
    } else {
      this.manualOutcome = { winner: opp, reason: 'timeout' };
    }
  }

  materialAt(ply: number = this.ply): MaterialSummary {
    const clamped = Math.max(0, Math.min(ply, this.moveLog.length));
    return computeMaterial(this.positionAt(clamped), this.moveLog.slice(0, clamped));
  }

  toPgn(meta: PgnMeta = {}): string {
    const esc = (v: string): string => v.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const outcome = this.outcome;
    const result = outcomeResultString(outcome);
    const date = meta.date ?? new Date().toISOString().slice(0, 10).replace(/-/g, '.');
    // Standard PGN omits [Variant] for Standard Chess, uses [Variant "Chess960"] for 960-only,
    // and uses the descriptive title when Trap Door is enabled.
    const pgnVariant = this.rules.trapDoor
      ? variantTitle(this.rules, this.chess960Id)
      : this.rules.chess960
        ? 'Chess960'
        : null;
    const headers: string[] = [
      `[Event "${esc(variantTitle(this.rules, this.chess960Id))}"]`,
      `[Site "Chess960 Trap Door"]`,
      `[Date "${esc(date)}"]`,
      `[White "${esc(meta.whiteName ?? 'White')}"]`,
      `[Black "${esc(meta.blackName ?? 'Black')}"]`,
      `[Result "${result}"]`,
    ];
    if (pgnVariant) {
      headers.push(`[Variant "${esc(pgnVariant)}"]`);
    }
    if (this.rules.chess960) {
      headers.push(`[Chess960Id "${this.chess960Id}"]`);
    }
    if (this.rules.trapDoor) {
      headers.push(`[DropMove "${this.rules.dropMove}"]`);
    }
    if (meta.timeControl) {
      headers.push(`[TimeControl "${esc(meta.timeControl)}"]`);
    }
    if (this.startFen !== 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') {
      headers.push(`[SetUp "1"]`);
      headers.push(`[FEN "${esc(this.startFen)}"]`);
    }
    if (outcome) {
      headers.push(`[Termination "${esc(outcomeLabel(outcome))}"]`);
    }

    const formatPgnToken = (m: MoveRecord): string => {
      if (!m.inPlacePromotion) return m.san;
      const promoChar = SAN_PIECE[m.inPlacePromotion];
      const fromStr = makeSquare(m.from);
      const toStr = makeSquare(m.to);
      const suffix = m.san.endsWith('#') ? '#' : m.san.endsWith('+') ? '+' : '';
      // Emit a single standard PGN SAN token plus a brace comment so PGN parsers preserve ply parity
      return `${promoChar}${fromStr}${m.captured ? 'x' : ''}${toStr}${suffix} {${fromStr}=${promoChar}}`;
    };

    const tokens: string[] = [];
    for (const m of this.moveLog) {
      const tok = formatPgnToken(m);
      if (m.color === 'white') {
        tokens.push(`${m.fullmove}. ${tok}`);
      } else {
        if (m.ply === 1) tokens.push(`${m.fullmove}... ${tok}`);
        else tokens.push(tok);
      }
      if (m.droppedPieces.length > 0 || (this.rules.trapDoor && m.color === 'black' && m.fullmove === this.rules.dropMove)) {
        tokens.push('{Rim drops to 6x6}');
      }
    }
    tokens.push(result);

    return `${headers.join('\n')}\n\n${tokens.join(' ')}`;
  }
}
