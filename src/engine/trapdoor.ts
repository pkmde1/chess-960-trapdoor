import {
  attacks,
  between,
  bishopAttacks,
  kingAttacks,
  knightAttacks,
  pawnAttacks,
  rookAttacks,
} from 'chessops/attacks';
import { Board } from 'chessops/board';
import { Castles } from 'chessops/chess';
import { makeBoardFen, makeCastlingFen, parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { CastlingSide, Color, Piece, Role, Square, SquareName } from 'chessops/types';
import {
  kingCastlesTo,
  makeSquare,
  opposite,
  parseSquare,
  rookCastlesTo,
  squareRank,
} from 'chessops/util';
import { chess960Fen, STANDARD_960_ID } from './chess960';

export type PromoRole = 'queen' | 'rook' | 'bishop' | 'knight';
export const PROMO_ROLES: readonly PromoRole[] = ['queen', 'rook', 'bishop', 'knight'];

const ROLE_TO_CHAR: Record<Role, string> = {
  pawn: 'p',
  knight: 'n',
  bishop: 'b',
  rook: 'r',
  queen: 'q',
  king: 'k',
};

const CHAR_TO_PROMO: Record<string, PromoRole> = {
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
};

export interface RulesConfig {
  chess960: boolean;
  trapDoor: boolean;
  /** Fullmove number after whose Black move the outer ring drops (Chess.com default: 12). */
  dropMove: number;
}

export const DEFAULT_RULES: RulesConfig = {
  chess960: true,
  trapDoor: true,
  dropMove: 12,
};

export type TerminationReason =
  | 'checkmate'
  | 'stalemate'
  | 'king_exploded'
  | 'kings_exploded'
  | 'king_captured'
  | 'threefold'
  | 'fifty_move'
  | 'insufficient'
  | 'resignation'
  | 'agreement'
  | 'timeout';

export interface GameOutcome {
  winner?: Color;
  reason: TerminationReason;
}

export interface TrapDoorMove {
  from: Square;
  to: Square;
  /** Normal promotion on reaching the last rank. */
  promotion?: PromoRole;
  /**
   * Chess.com Trap Door rule #10/#15-#18:
   * A pawn standing on rank 7 (White) or rank 2 (Black) post-drop promotes in place
   * to this role and immediately moves from `from` to `to` on the same turn.
   */
  inPlacePromotion?: PromoRole;
  /** Internal marker for castling moves (from = king sq, to = rook sq in internal move). */
  castlingSide?: CastlingSide;
}

export interface DroppedPiece {
  square: Square;
  piece: Piece;
}

export interface RemainingMoves {
  white: number;
  black: number;
}

// Build exact 6x6 inner mask (b2..g7) and 28-square outer rim mask without bit-order guesswork.
function buildInnerMask(): SquareSet {
  let set = SquareSet.empty();
  for (let r = 1; r <= 6; r++) {
    for (let f = 1; f <= 6; f++) {
      set = set.with(r * 8 + f);
    }
  }
  return set;
}

export const INNER_MASK: SquareSet = buildInnerMask();
export const RIM_MASK: SquareSet = INNER_MASK.complement();

const WHITE_PRE_PROMO = SquareSet.fromRank(7);
const BLACK_PRE_PROMO = SquareSet.fromRank(0);
const WHITE_POST_PROMO = SquareSet.fromRank(6).intersect(INNER_MASK);
const BLACK_POST_PROMO = SquareSet.fromRank(1).intersect(INNER_MASK);
const WHITE_PAWN_START = SquareSet.fromRank(1);
const BLACK_PAWN_START = SquareSet.fromRank(6);

function promoMaskFor(color: Color, dropped: boolean): SquareSet {
  if (color === 'white') return dropped ? WHITE_POST_PROMO : WHITE_PRE_PROMO;
  return dropped ? BLACK_POST_PROMO : BLACK_PRE_PROMO;
}

function sanitizeEpSquare(board: Board, turn: Color, epSquare: Square | undefined): Square | undefined {
  if (epSquare === undefined) return undefined;
  const expectedRank = turn === 'white' ? 5 : 2;
  if (squareRank(epSquare) !== expectedRank) return undefined;
  if (board.occupied.has(epSquare)) return undefined;
  const behind = epSquare + (turn === 'white' ? -8 : 8);
  const origin = epSquare + (turn === 'white' ? 8 : -8);
  if (board.occupied.has(origin)) return undefined;
  const pushedPawn = board.get(behind);
  if (!pushedPawn || pushedPawn.role !== 'pawn' || pushedPawn.color !== opposite(turn)) return undefined;
  return epSquare;
}

function attacksToSquare(sq: Square, attacker: Color, board: Board, occupied: SquareSet): SquareSet {
  return board[attacker].intersect(
    rookAttacks(sq, occupied)
      .intersect(board.rooksAndQueens())
      .union(bishopAttacks(sq, occupied).intersect(board.bishopsAndQueens()))
      .union(knightAttacks(sq).intersect(board.knight))
      .union(kingAttacks(sq).intersect(board.king))
      .union(pawnAttacks(opposite(attacker), sq).intersect(board.pawn)),
  );
}

/**
 * Format canonical UCI for a TrapDoorMove.
 * - Normal moves: `e2e4`, `c6c7q`
 * - Standard castling (non-960): `e1g1` / `e1c1` / `e8g8` / `e8c8`
 * - Chess960 castling: king-to-rook (`e1h1`, `b1a1`, etc.)
 * - In-place promotion + move (Chess.com / TrapDoorEngine format): `b2b2qb2e2`
 */
export function moveToUci(move: TrapDoorMove, chess960: boolean): string {
  if (move.inPlacePromotion) {
    const sq = makeSquare(move.from);
    const to = makeSquare(move.to);
    return `${sq}${sq}${ROLE_TO_CHAR[move.inPlacePromotion]}${sq}${to}`;
  }
  if (move.castlingSide && !chess960) {
    const color: Color = squareRank(move.from) === 0 ? 'white' : 'black';
    const kingTo = kingCastlesTo(color, move.castlingSide);
    return `${makeSquare(move.from)}${makeSquare(kingTo)}`;
  }
  return `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ? ROLE_TO_CHAR[move.promotion] : ''}`;
}

export class TrapDoorPosition {
  readonly board: Board;
  readonly turn: Color;
  readonly castles: Castles;
  readonly epSquare: Square | undefined;
  readonly halfmoves: number;
  readonly fullmoves: number;
  readonly rules: RulesConfig;
  readonly outcome: GameOutcome | undefined;
  /** Pieces removed when the drop happened on the move that produced this position. */
  readonly droppedPieces: readonly DroppedPiece[];

  private constructor(init: {
    board: Board;
    turn: Color;
    castles: Castles;
    epSquare: Square | undefined;
    halfmoves: number;
    fullmoves: number;
    rules: RulesConfig;
    outcome: GameOutcome | undefined;
    droppedPieces?: readonly DroppedPiece[];
  }) {
    this.board = init.board;
    this.turn = init.turn;
    this.castles = init.castles;
    this.epSquare = init.epSquare;
    this.halfmoves = init.halfmoves;
    this.fullmoves = init.fullmoves;
    this.rules = init.rules;
    this.outcome = init.outcome;
    this.droppedPieces = init.droppedPieces ?? [];
  }

  static fromStart(rules: RulesConfig = DEFAULT_RULES, chess960Id = STANDARD_960_ID): TrapDoorPosition {
    const id = rules.chess960 ? chess960Id : STANDARD_960_ID;
    const fen = chess960Fen(id, rules.chess960);
    return TrapDoorPosition.fromFen(fen, rules);
  }

  static fromFen(rawFen: string, rules: RulesConfig = DEFAULT_RULES): TrapDoorPosition {
    // Strip optional Chess.com variant suffix ("- - prm/p8$qrbn snk/12")
    const parts = rawFen.trim().split(/\s+/);
    const sixFieldFen = parts.slice(0, 6).join(' ');
    const parsed = parseFen(sixFieldFen);
    if (parsed.isErr) {
      throw new Error(`Invalid FEN "${rawFen}": ${parsed.error.message}`);
    }
    const setup = parsed.value;
    const dropped = rules.trapDoor && setup.fullmoves > rules.dropMove;
    const board = setup.board.clone();
    let castles = Castles.fromSetup(setup);
    let epSquare = sanitizeEpSquare(board, setup.turn, setup.epSquare);
    let outcome: GameOutcome | undefined;

    if (dropped) {
      if (board.occupied.intersects(RIM_MASK)) {
        throw new Error(`FEN fullmove ${setup.fullmoves} > dropMove ${rules.dropMove}, but rim pieces exist`);
      }
      castles = Castles.empty();
      if (epSquare !== undefined && !INNER_MASK.has(epSquare)) {
        epSquare = undefined;
      }
      const wKing = board.kingOf('white');
      const bKing = board.kingOf('black');
      if (wKing === undefined && bKing === undefined) {
        outcome = { reason: 'kings_exploded' };
      } else if (wKing === undefined) {
        outcome = { winner: 'black', reason: 'king_exploded' };
      } else if (bKing === undefined) {
        outcome = { winner: 'white', reason: 'king_exploded' };
      }
    }

    return new TrapDoorPosition({
      board,
      turn: setup.turn,
      castles,
      epSquare,
      halfmoves: setup.halfmoves,
      fullmoves: setup.fullmoves,
      rules: { ...rules },
      outcome,
    });
  }

  get dropped(): boolean {
    return this.rules.trapDoor && this.fullmoves > this.rules.dropMove;
  }

  get activeMask(): SquareSet {
    return this.dropped ? INNER_MASK : SquareSet.full();
  }

  /** Total plies left until the rim drops (0 if already dropped or Trap Door disabled). */
  get countdownPlies(): number {
    if (!this.rules.trapDoor || this.dropped) return 0;
    return (this.rules.dropMove - this.fullmoves) * 2 + (this.turn === 'white' ? 2 : 1);
  }

  /** Per-player remaining moves before the rim drops, or null when Trap Door is OFF. */
  get remainingMoves(): RemainingMoves | null {
    if (!this.rules.trapDoor) return null;
    if (this.dropped) return { white: 0, black: 0 };
    const delta = this.rules.dropMove - this.fullmoves;
    if (this.turn === 'white') {
      return { white: delta + 1, black: delta + 1 };
    }
    return { white: delta, black: delta + 1 };
  }

  isAttacked(sq: Square, by: Color): boolean {
    return attacksToSquare(sq, by, this.board, this.board.occupied).nonEmpty();
  }

  inCheck(color: Color = this.turn): boolean {
    const k = this.board.kingOf(color);
    return k !== undefined && this.isAttacked(k, opposite(color));
  }

  private cloneWithInPlacePromo(sq: Square, role: PromoRole): TrapDoorPosition {
    const board = this.board.clone();
    board.set(sq, { color: this.turn, role });
    return new TrapDoorPosition({
      board,
      turn: this.turn,
      castles: this.castles.clone(),
      epSquare: this.epSquare,
      halfmoves: 0,
      fullmoves: this.fullmoves,
      rules: this.rules,
      outcome: this.outcome,
    });
  }

  private pseudoMoves(onlyFrom?: Square): TrapDoorMove[] {
    const us = this.turn;
    const them = opposite(us);
    const mask = this.activeMask;
    const own = this.board[us];
    const opp = this.board[them];
    const occ = this.board.occupied;
    const free = mask.diff(own);
    const out: TrapDoorMove[] = [];

    const fromFilter = (set: SquareSet): SquareSet =>
      onlyFrom !== undefined ? (set.has(onlyFrom) ? SquareSet.fromSquare(onlyFrom) : SquareSet.empty()) : set;

    // Pawns
    const pMask = promoMaskFor(us, this.dropped);
    const up = us === 'white' ? 8 : -8;
    const startRank = us === 'white' ? WHITE_PAWN_START : BLACK_PAWN_START;
    const epSet = this.epSquare !== undefined ? SquareSet.fromSquare(this.epSquare) : SquareSet.empty();
    for (const from of fromFilter(this.board.pawn.intersect(own))) {
      const targets: Square[] = [];
      const one = from + up;
      if (one >= 0 && one < 64 && mask.has(one) && !occ.has(one)) {
        targets.push(one);
        const two = one + up;
        if (startRank.has(from) && two >= 0 && two < 64 && mask.has(two) && !occ.has(two)) {
          targets.push(two);
        }
      }
      const captures = pawnAttacks(us, from).intersect(mask).intersect(opp.union(epSet));
      for (const t of captures) targets.push(t);

      for (const to of targets) {
        if (pMask.has(to)) {
          for (const promotion of PROMO_ROLES) {
            out.push({ from, to, promotion });
          }
        } else {
          out.push({ from, to });
        }
      }
    }

    // Knights, Bishops, Rooks, Queens, King
    const pieceRoles: ReadonlyArray<Exclude<Role, 'pawn'>> = ['knight', 'bishop', 'rook', 'queen', 'king'];
    for (const role of pieceRoles) {
      for (const from of fromFilter(this.board[role].intersect(own))) {
        const dests = attacks({ color: us, role }, from, occ).intersect(free);
        for (const to of dests) {
          out.push({ from, to });
        }
      }
    }

    // Castling (works for both Standard and FIDE Chess960; impossible post-drop)
    if (!this.dropped && this.castles.castlingRights.nonEmpty()) {
      const king = this.board.kingOf(us);
      if (king !== undefined && (onlyFrom === undefined || onlyFrom === king) && !this.isAttacked(king, them)) {
        const sides: readonly CastlingSide[] = ['h', 'a'];
        for (const side of sides) {
          const rook = this.castles.rook[us][side];
          if (rook === undefined) continue;
          if (!this.board.rook.intersect(own).has(rook)) continue;

          const kingTo = kingCastlesTo(us, side);
          const rookTo = rookCastlesTo(us, side);
          const kingPath = between(king, kingTo).with(kingTo);
          const rookPath = between(rook, rookTo).with(rookTo);
          const blockers = occ.without(king).without(rook);
          if (kingPath.union(rookPath).intersects(blockers)) continue;

          // King cannot pass through or land on an attacked square (check with king+rook temporarily shifted handles rank pins too)
          let pathSafe = true;
          for (const sq of kingPath) {
            if (this.isAttacked(sq, them)) {
              pathSafe = false;
              break;
            }
          }
          if (!pathSafe) continue;

          out.push({ from: king, to: rook, castlingSide: side });
        }
      }
    }

    return out;
  }

  private applyUnchecked(move: TrapDoorMove): TrapDoorPosition {
    if (move.inPlacePromotion) {
      const promoted = this.cloneWithInPlacePromo(move.from, move.inPlacePromotion);
      return promoted.applyUnchecked({ from: move.from, to: move.to });
    }

    const us = this.turn;
    const them = opposite(us);
    const board = this.board.clone();
    const castles = this.castles.clone();
    const moving = board.get(move.from);
    if (!moving || moving.color !== us) {
      throw new Error(`No ${us} piece at ${makeSquare(move.from)}`);
    }

    let capturedPiece: Piece | undefined;
    let epSquare: Square | undefined;

    if (move.castlingSide) {
      const rookSq = move.to;
      const kingTo = kingCastlesTo(us, move.castlingSide);
      const rookTo = rookCastlesTo(us, move.castlingSide);
      board.take(move.from);
      board.take(rookSq);
      board.set(kingTo, { color: us, role: 'king' });
      board.set(rookTo, { color: us, role: 'rook' });
      castles.discardColor(us);
    } else {
      board.take(move.from);
      capturedPiece = board.take(move.to);
      if (moving.role === 'pawn' && move.to === this.epSquare) {
        const capSq = move.to + (us === 'white' ? -8 : 8);
        capturedPiece = board.take(capSq);
      }
      board.set(move.to, { color: us, role: move.promotion ?? moving.role });

      if (moving.role === 'king') {
        castles.discardColor(us);
      } else if (moving.role === 'rook') {
        castles.discardRook(move.from);
      }
      if (capturedPiece?.role === 'rook') {
        castles.discardRook(move.to);
      }

      if (moving.role === 'pawn' && Math.abs(move.to - move.from) === 16) {
        epSquare = (move.from + move.to) >> 1;
      }
    }

    const halfmoves = moving.role === 'pawn' || capturedPiece ? 0 : this.halfmoves + 1;
    let outcome: GameOutcome | undefined;
    if (capturedPiece?.role === 'king' && this.board.kingOf(them) !== undefined) {
      outcome = { winner: us, reason: 'king_captured' };
    }

    return new TrapDoorPosition({
      board,
      turn: them,
      castles,
      epSquare,
      halfmoves,
      fullmoves: this.fullmoves,
      rules: this.rules,
      outcome,
    });
  }

  private finalizeTurn(mover: Color): TrapDoorPosition {
    if (mover === 'white') return this;

    const nextFullmoves = this.fullmoves + 1;
    const shouldDrop = this.rules.trapDoor && this.fullmoves === this.rules.dropMove;
    if (!shouldDrop) {
      return new TrapDoorPosition({
        board: this.board,
        turn: this.turn,
        castles: this.castles,
        epSquare: this.epSquare,
        halfmoves: this.halfmoves,
        fullmoves: nextFullmoves,
        rules: this.rules,
        outcome: this.outcome,
      });
    }

    // Apply rim drop after Black's move N
    const board = this.board.clone();
    const droppedPieces: DroppedPiece[] = [];
    for (const sq of board.occupied.intersect(RIM_MASK)) {
      const piece = board.take(sq);
      if (piece) droppedPieces.push({ square: sq, piece });
    }
    const epSquare = this.epSquare !== undefined && INNER_MASK.has(this.epSquare) ? this.epSquare : undefined;

    const wKing = board.kingOf('white');
    const bKing = board.kingOf('black');
    let outcome = this.outcome;
    // Rule #3-#5: King explosion is checked BEFORE checkmate (if king already captured earlier, preserve it)
    if (wKing === undefined || bKing === undefined) {
      if (wKing === undefined && bKing === undefined) {
        outcome = { reason: 'kings_exploded' };
      } else if (wKing === undefined) {
        outcome = { winner: 'black', reason: 'king_exploded' };
      } else {
        outcome = { winner: 'white', reason: 'king_exploded' };
      }
    }

    return new TrapDoorPosition({
      board,
      turn: this.turn,
      castles: Castles.empty(),
      epSquare,
      halfmoves: this.halfmoves,
      fullmoves: nextFullmoves,
      rules: this.rules,
      outcome,
      droppedPieces,
    });
  }

  /** All legal (move, resultingPosition) pairs from this position. */
  legalChildren(): Array<{ move: TrapDoorMove; child: TrapDoorPosition }> {
    if (this.outcome) return [];
    const us = this.turn;
    const out: Array<{ move: TrapDoorMove; child: TrapDoorPosition }> = [];

    // 1. Standard moves (no in-place promotion)
    for (const m of this.pseudoMoves()) {
      const after = this.applyUnchecked(m);
      if (after.inCheck(us)) continue;
      out.push({ move: m, child: after.finalizeTurn(us) });
    }

    // 2. Post-drop in-place promotion + immediate move of the promoted piece (Rules #10, #15-#18)
    if (this.dropped) {
      const strandedPawns = this.board.pawn.intersect(this.board[us]).intersect(promoMaskFor(us, true));
      for (const sq of strandedPawns) {
        for (const role of PROMO_ROLES) {
          const promotedPos = this.cloneWithInPlacePromo(sq, role);
          for (const step of promotedPos.pseudoMoves(sq)) {
            const after = promotedPos.applyUnchecked(step);
            if (after.inCheck(us)) continue;
            const compound: TrapDoorMove = {
              from: sq,
              to: step.to,
              inPlacePromotion: role,
            };
            out.push({ move: compound, child: after.finalizeTurn(us) });
          }
        }
      }
    }

    return out;
  }

  legalMoves(): TrapDoorMove[] {
    return this.legalChildren().map((x) => x.move);
  }

  /** Legal destinations map for Chessground (excluding in-place promos unless inPlacePick is active). */
  chessgroundDests(): Map<SquareName, SquareName[]> {
    const dests = new Map<SquareName, SquareName[]>();
    for (const m of this.legalMoves()) {
      if (m.inPlacePromotion) continue;
      const from = makeSquare(m.from);
      let list = dests.get(from);
      if (!list) {
        list = [];
        dests.set(from, list);
      }
      if (m.castlingSide) {
        const rookSq = makeSquare(m.to);
        if (!list.includes(rookSq)) list.push(rookSq);
        if (!this.rules.chess960) {
          const kingTo = makeSquare(kingCastlesTo(this.turn, m.castlingSide));
          if (!list.includes(kingTo)) list.push(kingTo);
        }
      } else {
        const to = makeSquare(m.to);
        if (!list.includes(to)) list.push(to);
      }
    }
    return dests;
  }

  /** Squares with stranded pawns that have at least one legal in-place promotion move. */
  inPlacePromotableSquares(): Square[] {
    if (!this.dropped || this.outcome) return [];
    const seen = new Set<Square>();
    for (const m of this.legalMoves()) {
      if (m.inPlacePromotion) seen.add(m.from);
    }
    return [...seen];
  }

  /** Available in-place promotion roles for a stranded pawn square, mapped to their legal target squares. */
  inPlacePromotionOptions(sq: Square): Map<PromoRole, Square[]> {
    const map = new Map<PromoRole, Square[]>();
    for (const m of this.legalMoves()) {
      if (m.inPlacePromotion && m.from === sq) {
        let targets = map.get(m.inPlacePromotion);
        if (!targets) {
          targets = [];
          map.set(m.inPlacePromotion, targets);
        }
        targets.push(m.to);
      }
    }
    return map;
  }

  /** Parse and play a UCI move string (accepts standard e1g1, 960 king-to-rook e1h1, and 9-char b2b2qb2e2). */
  playUci(uci: string): { move: TrapDoorMove; child: TrapDoorPosition } {
    const norm = uci.trim().toLowerCase();
    const children = this.legalChildren();

    // Direct canonical match first
    for (const entry of children) {
      if (moveToUci(entry.move, this.rules.chess960) === norm) return entry;
    }

    // Fallback: accept standard king-2-sq castling UCI only in non-960 mode (never null-move g1g1/c1c1)
    if (norm.length === 4 || norm.length === 5) {
      const from = parseSquare(norm.slice(0, 2));
      const to = parseSquare(norm.slice(2, 4));
      const promo = norm.length === 5 ? CHAR_TO_PROMO[norm[4]] : undefined;
      if (norm.length === 5 && promo === undefined) {
        throw new Error(`Illegal UCI move "${uci}" in ${this.toFen()}`);
      }
      if (from !== undefined && to !== undefined) {
        for (const entry of children) {
          const m = entry.move;
          if (m.inPlacePromotion) continue;
          if (m.from === from && m.to === to && m.promotion === promo) return entry;
          if (m.castlingSide && !this.rules.chess960 && m.from === from && from !== to) {
            const kingTo = kingCastlesTo(this.turn, m.castlingSide);
            if (to === kingTo && promo === undefined) return entry;
          }
        }
      }
    }

    throw new Error(`Illegal UCI move "${uci}" in ${this.toFen()}`);
  }

  /** Position-only outcome (explosion, king capture, checkmate, stalemate, insufficient material). */
  positionOutcome(): GameOutcome | undefined {
    if (this.outcome) return this.outcome;
    if (this.legalChildren().length > 0) {
      if (this.isInsufficientMaterial()) return { reason: 'insufficient' };
      return undefined;
    }
    if (this.inCheck()) {
      return { winner: opposite(this.turn), reason: 'checkmate' };
    }
    return { reason: 'stalemate' };
  }

  /**
   * Whether `color` alone lacks mating material (mirrors chessops/chess.ts).
   * Always returns false pre-drop in Trap Door mode because the opponent king can still explode on the rim.
   */
  hasInsufficientMaterial(color: Color): boolean {
    if (this.rules.trapDoor && !this.dropped) {
      return false;
    }
    const mine = this.board[color];
    if (mine.intersects(this.board.pawn.union(this.board.rook).union(this.board.queen))) {
      return false;
    }
    if (mine.intersects(this.board.knight)) {
      // Lone K+N cannot force checkmate only if opponent has nothing else to help block; FIDE timeout rule:
      // K+N vs K is insufficient, K+N vs K+minor can theoretically helpmate -> treat K+N vs bare K as insufficient.
      return mine.size() <= 2 && this.board[opposite(color)].diff(this.board.king).isEmpty();
    }
    if (mine.intersects(this.board.bishop)) {
      const bishops = mine.intersect(this.board.bishop);
      const light = SquareSet.lightSquares();
      const sameColorBishops = bishops.intersects(light) !== bishops.intersects(light.complement());
      if (!sameColorBishops) return false;
      // Same-colored bishops only: insufficient only if opponent has no pawn/rook/queen/knight
      // and any opponent bishops share the exact same square color.
      const opp = this.board[opposite(color)];
      const oppBishops = opp.intersect(this.board.bishop);
      if (opp.diff(this.board.king).diff(oppBishops).nonEmpty()) return false;
      if (oppBishops.nonEmpty()) {
        const allBishops = bishops.union(oppBishops);
        return allBishops.intersects(light) !== allBishops.intersects(light.complement());
      }
      return true;
    }
    // Lone king
    return true;
  }

  isInsufficientMaterial(): boolean {
    return this.hasInsufficientMaterial('white') && this.hasInsufficientMaterial('black');
  }

  /**
   * Repetition identity: ignores pre-drop countdown (Rule #14) while separating 8x8 vs 6x6 board states.
   * Includes e.p. square only when an e.p. capture is actually legal.
   */
  repetitionKey(): string {
    let ep = '-';
    if (this.epSquare !== undefined) {
      for (const { move } of this.legalChildren()) {
        if (!move.inPlacePromotion && move.to === this.epSquare && this.board.pawn.has(move.from)) {
          ep = makeSquare(this.epSquare);
          break;
        }
      }
    }
    const castlingStr = makeCastlingFen(this.board, this.castles.castlingRights);
    const phase = this.dropped ? '6' : '8';
    return `${makeBoardFen(this.board)} ${this.turn === 'white' ? 'w' : 'b'} ${castlingStr} ${ep} ${phase}`;
  }

  toFen(): string {
    const boardFen = makeBoardFen(this.board);
    const turnChar = this.turn === 'white' ? 'w' : 'b';
    const castlingFen = makeCastlingFen(this.board, this.castles.castlingRights);
    const epFen = this.epSquare !== undefined ? makeSquare(this.epSquare) : '-';
    return `${boardFen} ${turnChar} ${castlingFen} ${epFen} ${this.halfmoves} ${this.fullmoves}`;
  }
}
