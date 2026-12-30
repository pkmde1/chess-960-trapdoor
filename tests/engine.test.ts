import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePgn } from 'chessops/pgn';
import { describe, expect, it } from 'vitest';
import { chess960BackRank, chess960Fen, STANDARD_960_ID } from '../src/engine/chess960';
import { TrapDoorGame, variantTitle } from '../src/engine/game';
import {
  INNER_MASK,
  RIM_MASK,
  TrapDoorPosition,
  moveToUci,
  type RulesConfig,
} from '../src/engine/trapdoor';

const STD_TD: RulesConfig = { chess960: false, trapDoor: true, dropMove: 12 };
const C960_TD: RulesConfig = { chess960: true, trapDoor: true, dropMove: 12 };
const C960_ONLY: RulesConfig = { chess960: true, trapDoor: false, dropMove: 12 };
const STD_ONLY: RulesConfig = { chess960: false, trapDoor: false, dropMove: 12 };

function playMoves(fen: string, ucis: string[], rules: RulesConfig = STD_TD): TrapDoorGame {
  const game = new TrapDoorGame({ startFen: fen, rules });
  for (const uci of ucis) {
    game.playUci(uci);
  }
  return game;
}

function isLegal(fen: string, prefix: string[], targetUci: string, rules: RulesConfig = STD_TD): boolean {
  const game = playMoves(fen, prefix, rules);
  try {
    game.playUci(targetUci);
    return true;
  } catch {
    return false;
  }
}

describe('Chess960 Scharnagl generator', () => {
  it('generates exact known Scharnagl positions and all 960 unique valid back ranks', () => {
    expect(chess960BackRank(0)).toBe('BBQNNRKR');
    expect(chess960BackRank(STANDARD_960_ID)).toBe('RNBQKBNR');
    expect(chess960BackRank(959)).toBe('RKRNNQBB');

    const seen = new Set<string>();
    for (let id = 0; id < 960; id++) {
      const rank = chess960BackRank(id);
      expect(rank).toHaveLength(8);
      seen.add(rank);
      const b1 = rank.indexOf('B');
      const b2 = rank.lastIndexOf('B');
      expect((b1 + b2) % 2).toBe(1); // opposite colored squares
      const r1 = rank.indexOf('R');
      const r2 = rank.lastIndexOf('R');
      const k = rank.indexOf('K');
      expect(r1).toBeLessThan(k);
      expect(k).toBeLessThan(r2);
    }
    expect(seen.size).toBe(960);
  });

  it('produces valid Shredder-FEN castling strings parsed by TrapDoorPosition', () => {
    expect(chess960Fen(0)).toBe('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w HFhf - 0 1');
    expect(chess960Fen(518)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    for (let id = 0; id < 960; id += 19) {
      const pos = TrapDoorPosition.fromStart(C960_TD, id);
      const count = pos.legalMoves().length;
      // 16 pawn moves + 2..4 knight moves + optional move-1 swap castling (e.g. R on c1, K on d1)
      expect(count).toBeGreaterThanOrEqual(18);
      expect(count).toBeLessThanOrEqual(21);
    }
  });
});

describe('Chess.com Trap Door Chess 18-case specification parity', () => {
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  it('masks exactly 36 inner squares and 28 rim squares', () => {
    expect(INNER_MASK.size()).toBe(36);
    expect(RIM_MASK.size()).toBe(28);
  });

  it('Rule 1-2: drops right after Black move 12 and tracks per-player remaining moves', () => {
    const start = TrapDoorPosition.fromStart(STD_TD);
    expect(start.countdownPlies).toBe(24);
    expect(start.remainingMoves).toEqual({ white: 12, black: 12 });

    const afterW1 = start.playUci('e2e4').child;
    expect(afterW1.remainingMoves).toEqual({ white: 11, black: 12 });

    const afterB1 = afterW1.playUci('e7e5').child;
    expect(afterB1.remainingMoves).toEqual({ white: 11, black: 11 });

    // Move 6 White to move: 7 moves left each
    const move6 = TrapDoorPosition.fromFen('8/6k1/8/8/8/8/1K6/8 w - - 0 6', STD_TD);
    expect(move6.remainingMoves).toEqual({ white: 7, black: 7 });

    // FEN at b ... 0 12 drops after 1 ply
    const pre = TrapDoorPosition.fromFen('8/6k1/8/8/8/8/8/K7 b - - 0 12', STD_TD);
    expect(pre.remainingMoves).toEqual({ white: 0, black: 1 });
    const post = pre.playUci('g7f6').child;
    expect(post.dropped).toBe(true);
    expect(post.remainingMoves).toEqual({ white: 0, black: 0 });
    expect(post.outcome).toEqual({ winner: 'black', reason: 'king_exploded' });
    expect(post.droppedPieces).toHaveLength(1);
  });

  it('Rule 3-4: both kings fall -> draw; one king falls -> loses even on own move', () => {
    const bothFall = playMoves('4k3/8/8/8/8/8/8/4K3 b - - 0 12', ['e8d8']);
    expect(bothFall.outcome).toEqual({ reason: 'kings_exploded' });

    const blackFalls = playMoves('4k3/8/8/8/8/8/4K3/8 b - - 0 12', ['e8d8']);
    expect(blackFalls.outcome).toEqual({ winner: 'white', reason: 'king_exploded' });
  });

  it('Rule 5: Black mates on move 12 with own king on rim -> Black loses (explosion beats mate)', () => {
    const g12 = playMoves('r1r4k/8/8/8/8/3q4/1K6/8 b - - 0 12', ['d3c2']);
    expect(g12.outcome).toEqual({ winner: 'white', reason: 'king_exploded' });

    // Same mate at move 10 is normal checkmate
    const g10 = playMoves('r1r4k/8/8/8/8/3q4/1K6/8 b - - 0 10', ['d3c2']);
    expect(g10.outcome).toEqual({ winner: 'black', reason: 'checkmate' });
  });

  it('Rule 6-7: mate judged on 6x6 (guard falls -> only check) and drop stalemate -> draw', () => {
    // Guard Rc8 falls, so Kxc2 is legal on 6x6
    expect(isLegal('r1r5/6k1/8/8/8/3q4/1K6/8 b - - 0 12', ['d3c2'], 'b2c2')).toBe(true);

    // Stalemate created by drop
    const stale = playMoves('8/6k1/8/8/2q5/8/1K6/8 b - - 0 12', ['c4d3']);
    expect(stale.outcome).toEqual({ reason: 'stalemate' });
  });

  it('Rule 8: Black move 12 cannot ignore check from a rim rook about to fall', () => {
    const F = '8/8/R2k4/8/8/8/3K4/8 b - - 0 12';
    expect(isLegal(F, [], 'd6e6')).toBe(false);
    expect(isLegal(F, [], 'd6c5')).toBe(true);
  });

  it('Rule 9: post-drop promotion on rank 7 / rank 2 is mandatory', () => {
    const F = '8/6k1/2P5/8/8/8/1K6/8 w - - 0 13';
    expect(isLegal(F, [], 'c6c7')).toBe(false);
    expect(isLegal(F, [], 'c6c7q')).toBe(true);
    expect(isLegal(F, [], 'c6c7n')).toBe(true);
  });

  it('Rule 10, 15, 16, 17, 18 exact oracle positions', () => {
    // Exact check from oracle/test_trapdoor.py
    const g1 = playMoves('8/2P1P3/3k4/8/3R4/1K1N4/6P1/8 b - - 0 12', ['d6e6']);
    const u1 = g1.current.legalMoves().map((m) => moveToUci(m, false));
    expect(u1).toContain('c7c7qc7c3');
    expect(u1).toContain('c7c7qc7e5');
    expect(u1.some((u) => u.startsWith('c7c7q') && !u.startsWith('c7c7qc7'))).toBe(false);

    // Rule 16: newly promoted queen immediately captures enemy king -> King captured
    const gKingCap = playMoves('8/6k1/8/8/8/8/1p2K3/8 b - - 0 13', ['b2b2qb2e2']);
    expect(gKingCap.outcome).toEqual({ winner: 'black', reason: 'king_captured' });

    // Rule 17: in check, only a Q or R in-place promotion blocking on c2 is legal
    const gBlock = playMoves('8/2P5/8/6r1/1k6/8/1K6/8 b - - 0 12', ['g5g2']);
    const inPlaceUcis = gBlock.current
      .legalMoves()
      .filter((m) => m.inPlacePromotion)
      .map((m) => moveToUci(m, false))
      .sort();
    expect(inPlaceUcis).toEqual(['c7c7qc7c2', 'c7c7rc7c2']);

    // Rule 17: while in check, new queen may capture checker, but cannot capture enemy king leaving own king in check
    const posChk = TrapDoorPosition.fromFen('8/3P4/8/8/6r1/3k4/6K1/8 w - - 0 14', STD_TD);
    const uChk = posChk.legalMoves().map((m) => moveToUci(m, false));
    expect(uChk).toContain('d7d7qd7g4');
    expect(uChk).not.toContain('d7d7qd7d3');

    // Rule 18: mate and stalemate judge in-place promotions
    expect(TrapDoorPosition.fromFen('8/5Pk1/8/8/8/3q4/1K6/8 w - - 0 14', STD_TD).positionOutcome()).toBeUndefined();
    expect(TrapDoorPosition.fromFen('8/2P5/8/8/1k6/8/1K4r1/8 w - - 0 14', STD_TD).positionOutcome()).toBeUndefined();
    expect(TrapDoorPosition.fromFen('8/6P1/8/8/8/2k5/1Kq5/8 w - - 0 14', STD_TD).positionOutcome()).toEqual({
      winner: 'black',
      reason: 'checkmate',
    });
  });

  it('Rule 11-12: double step after drop, en passant across drop, rim e.p. cleared', () => {
    expect(isLegal('8/3k4/8/8/8/8/2KP4/8 b - - 0 12', ['d7e6'], 'd2d4')).toBe(true);
    expect(isLegal('8/3p4/2k5/4P3/8/8/2K5/8 b - - 0 12', ['d7d5'], 'e5d6')).toBe(true);

    const rimEp = TrapDoorPosition.fromFen('8/p2k4/8/1P6/8/8/3K4/8 b - - 0 12', STD_TD).playUci('a7a5').child;
    expect(rimEp.epSquare).toBeUndefined();
  });

  it('Rule 13-14: castling before drop, threefold repetition ignores countdown, 50-move draw', () => {
    expect(isLegal(START, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5'], 'e1g1')).toBe(true);
    const rep = playMoves(START, ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']);
    expect(rep.outcome).toEqual({ reason: 'threefold' });

    const fifty = playMoves('8/6k1/4r3/8/8/8/1K2R3/8 w - - 98 20', ['b2c3', 'g7f6']);
    expect(fifty.outcome).toEqual({ reason: 'fifty_move' });
  });

  it('K vs K pre-drop does NOT draw by insufficient material (rim explosion still possible)', () => {
    const pre = TrapDoorPosition.fromFen('4k3/8/8/8/8/8/4K3/8 w - - 0 11', STD_TD);
    expect(pre.positionOutcome()).toBeUndefined();
    const post = TrapDoorPosition.fromFen('8/4k3/8/8/8/8/4K3/8 w - - 0 13', STD_TD);
    expect(post.positionOutcome()).toEqual({ reason: 'insufficient' });
  });
});

describe('Chess960 + Trap Door hybrid and mode toggles', () => {
  it('supports Chess960 castling (king onto rook, king stays put, swap, attacked squares, rank-pin)', () => {
    // Black rook on h8 (not attacking f1); White K on b1, rooks on a1 & f1
    const pos = TrapDoorPosition.fromFen('rk5r/8/8/8/8/8/8/RK3R2 w FAfa - 0 1', C960_TD);
    const ucis = pos.legalMoves().map((m) => moveToUci(m, true));
    expect(ucis).toContain('b1a1'); // O-O-O (even though a1 rook is attacked by a8 rook!)
    expect(ucis).toContain('b1f1'); // O-O (rook stays on f1, king lands on g1)

    const afterOO = pos.playUci('b1f1').child;
    expect(afterOO.board.get(6)).toMatchObject({ color: 'white', role: 'king' }); // g1
    expect(afterOO.board.get(5)).toMatchObject({ color: 'white', role: 'rook' }); // f1

    const afterOOO = pos.playUci('b1a1').child;
    expect(afterOOO.board.get(2)).toMatchObject({ color: 'white', role: 'king' }); // c1
    expect(afterOOO.board.get(3)).toMatchObject({ color: 'white', role: 'rook' }); // d1

    // King cannot pass through f1 when enemy rook on f8 attacks f1 (even while own rook sits on f1)
    const f1Attacked = TrapDoorPosition.fromFen('rk3r2/8/8/8/8/8/8/RK3R2 w FAfa - 0 1', C960_TD);
    expect(f1Attacked.legalMoves().map((m) => moveToUci(m, true))).toContain('b1a1');
    expect(f1Attacked.legalMoves().map((m) => moveToUci(m, true))).not.toContain('b1f1');

    // Rank-pin trap: White K on d1, R on b1, enemy R on a1 -> O-O-O leaves K on c1 exposed to a1
    const rankPin = TrapDoorPosition.fromFen('4k3/8/8/8/8/8/8/rR1K4 w B - 0 1', C960_TD);
    expect(rankPin.legalMoves().map((m) => moveToUci(m, true))).not.toContain('d1b1');

    // King stays put (K on g1, R on h1 -> O-O keeps K on g1, moves R to f1)
    const kStays = TrapDoorPosition.fromFen('4k3/8/8/8/8/8/8/5RK1 w H - 0 1', C960_TD);
    //Wait: R must be on h1 for H castling:
    const kStaysReal = TrapDoorPosition.fromFen('4k3/8/8/8/8/8/8/6KR w H - 0 1', C960_TD);
    expect(kStays.legalMoves().length).toBeGreaterThan(0);
    expect(kStaysReal.legalMoves().map((m) => moveToUci(m, true))).toContain('g1h1');
    const afterStay = kStaysReal.playUci('g1h1').child;
    expect(afterStay.board.get(6)).toMatchObject({ color: 'white', role: 'king' });
    expect(afterStay.board.get(5)).toMatchObject({ color: 'white', role: 'rook' });
  });

  it('matches chessops Chess960 legal moves across ALL 960 open-rank castling positions + 500 enemy-attacked back-rank positions + X-FEN round-trips', async () => {
    const { Chess } = await import('chessops/chess');
    const { parseFen } = await import('chessops/fen');
    const { makeSquare } = await import('chessops/util');

    const files = 'abcdefgh';
    const compress = (s: string) => s.replace(/1+/g, (m) => String(m.length));

    // 1. ALL 960 open-rank castling geometries (every possible K/R pair) + X-FEN round-trip
    for (let id = 0; id < 960; id++) {
      const fullRank = chess960BackRank(id);
      const rank = fullRank.replace(/[QBN]/g, '1');
      const wRank = compress(rank);
      const bRank = compress(rank.toLowerCase());
      const r1 = fullRank.indexOf('R');
      const r2 = fullRank.lastIndexOf('R');
      const cr = `${files[r2].toUpperCase()}${files[r1].toUpperCase()}${files[r2]}${files[r1]}`;
      const fen = `${bRank}/8/8/8/8/8/8/${wRank} w ${cr} - 0 1`;

      const coPos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
      const coUcis: string[] = [];
      for (const [from, dests] of coPos.allDests()) {
        for (const to of dests) {
          coUcis.push(`${makeSquare(from)}${makeSquare(to)}`);
        }
      }
      coUcis.sort();

      const tdPos = TrapDoorPosition.fromFen(fen, C960_ONLY);
      const tdUcis = tdPos.legalMoves().map((m) => moveToUci(m, true)).sort();
      expect(tdUcis, `Chess960 castling mismatch for ID #${id} (${fen})`).toEqual(coUcis);

      // X-FEN round-trip preserves exact legal moves
      const roundTripped = TrapDoorPosition.fromFen(tdPos.toFen(), C960_ONLY);
      expect(roundTripped.legalMoves().map((m) => moveToUci(m, true)).sort()).toEqual(coUcis);
    }

    // 2. 500 seeded Chess960 positions with enemy attackers (rooks/queens/bishops/knights) on ranks 1-3 & 6-8
    let seed = 9602026;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const enemyPieces = ['r', 'q', 'b', 'n'];
    let checkedAttacked = 0;
    let attempts = 0;
    while (checkedAttacked < 500 && attempts < 2000) {
      attempts++;
      const id = Math.floor(nextRand() * 960);
      const fullRank = chess960BackRank(id);
      const r1 = fullRank.indexOf('R');
      const r2 = fullRank.lastIndexOf('R');
      const k = fullRank.indexOf('K');
      const grid: string[][] = Array.from({ length: 8 }, () => Array<string>(8).fill(''));
      grid[0][r1] = 'R';
      grid[0][r2] = 'R';
      grid[0][k] = 'K';
      grid[7][k] = 'k';
      // Optional extra promoted white rook on rank 1 to test X-FEN file-letter disambiguation!
      if (attempts % 5 === 0) {
        for (let f = 0; f < 8; f++) {
          if (!grid[0][f]) {
            grid[0][f] = 'R';
            break;
          }
        }
      }
      // Place 2-3 random black attackers on ranks 1..3 (indices 0..2)
      const count = 2 + (attempts % 2);
      for (let i = 0; i < count; i++) {
        const rr = Math.floor(nextRand() * 3);
        const ff = Math.floor(nextRand() * 8);
        if (!grid[rr][ff]) grid[rr][ff] = enemyPieces[Math.floor(nextRand() * enemyPieces.length)];
      }
      const rows: string[] = [];
      for (let r = 7; r >= 0; r--) {
        let row = '';
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          if (grid[r][f]) {
            if (empty) {
              row += String(empty);
              empty = 0;
            }
            row += grid[r][f];
          } else {
            empty++;
          }
        }
        if (empty) row += String(empty);
        rows.push(row);
      }
      const cr = `${files[r2].toUpperCase()}${files[r1].toUpperCase()}`;
      const fen = `${rows.join('/')} w ${cr} - 0 1`;
      const parsed = parseFen(fen);
      if (parsed.isErr) continue;
      const coRes = Chess.fromSetup(parsed.value);
      if (coRes.isErr) continue; // skip positions where Black king is in check on White's turn

      const coPos = coRes.value;
      const coUcis: string[] = [];
      for (const [from, dests] of coPos.allDests()) {
        for (const to of dests) {
          coUcis.push(`${makeSquare(from)}${makeSquare(to)}`);
        }
      }
      coUcis.sort();

      const tdPos = TrapDoorPosition.fromFen(fen, C960_ONLY);
      const tdUcis = tdPos.legalMoves().map((m) => moveToUci(m, true)).sort();
      expect(tdUcis, `Attacked Chess960 castling mismatch at ${fen}`).toEqual(coUcis);

      // Verify X-FEN round-trip even when extra promoted rook sits on rank 1!
      const rt = TrapDoorPosition.fromFen(tdPos.toFen(), C960_ONLY);
      expect(rt.legalMoves().map((m) => moveToUci(m, true)).sort(), `X-FEN round-trip mismatch at ${fen}`).toEqual(coUcis);
      checkedAttacked++;
    }
    expect(checkedAttacked).toBe(500);
  });

  it('handles Chess960 + Trap Door combined castling edge cases right across the move-12 drop', () => {
    // 1. Castling on move 12 leaves Black's king on g8 (rim) -> explodes immediately after Black's move 12!
    const castleDrop = playMoves('4k2r/8/8/8/8/8/4K3/8 b Hh - 0 12', ['e8h8'], C960_TD);
    expect(castleDrop.current.dropped).toBe(true);
    expect(castleDrop.outcome).toEqual({ winner: 'white', reason: 'king_exploded' });

    // 2. Rescuing a1 corner rook via 960 O-O-O (K on b1 -> c1, R on a1 -> d1) on move 11, then stepping Rd1-d2 on move 12 -> rook survives 6x6!
    const rescue = playMoves(
      '4k3/8/8/8/8/8/3K4/R6R w - - 0 11',
      [],
      C960_TD,
    );
    expect(rescue.current.dropped).toBe(false);
    const rescueReal = playMoves(
      '8/4k3/8/8/8/8/8/RK6 w A - 0 11',
      ['b1a1', 'e7f7', 'c1c2', 'f7e7'],
      C960_TD,
    );
    expect(rescueReal.current.dropped).toBe(true);
    expect(rescueReal.outcome).toEqual({ reason: 'insufficient' }); // Both kings survived (c2 and e7), Rd1 fell leaving K vs K!
    expect(rescueReal.current.board.get(10)).toMatchObject({ color: 'white', role: 'king' }); // c2
    expect(rescueReal.current.board.get(3)).toBeUndefined(); // d1 rook fell

    // Save BOTH king (move 11) and rook (move 12) when dropMove = 12 and O-O-O happens on move 10!
    const rescueBoth = playMoves(
      '8/4k3/8/8/8/8/8/RK6 w A - 0 10',
      ['b1a1', 'e7f7', 'c1c2', 'f7e7', 'd1d2', 'e7f7'],
      C960_TD,
    );
    expect(rescueBoth.current.dropped).toBe(true);
    expect(rescueBoth.outcome).toBeUndefined();
    expect(rescueBoth.current.board.get(10)).toMatchObject({ color: 'white', role: 'king' }); // c2
    expect(rescueBoth.current.board.get(11)).toMatchObject({ color: 'white', role: 'rook' }); // d2 survived!
  });

  it('supports configurable dropMove and all 4 toggle combinations', () => {
    const fastRules: RulesConfig = { chess960: true, trapDoor: true, dropMove: 6 };
    const g = new TrapDoorGame({ rules: fastRules, chess960Id: 42 });
    expect(variantTitle(fastRules, 42)).toBe('Chess960 #42 + Trap Door (6)');
    expect(g.current.remainingMoves).toEqual({ white: 6, black: 6 });

    // Non-trap-door modes never drop past move 12
    const c960Only = TrapDoorPosition.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 12', C960_ONLY);
    const after12 = c960Only.playUci('e7e5').child;
    expect(after12.dropped).toBe(false);
    expect(after12.remainingMoves).toBeNull();

    const stdOnly = new TrapDoorGame({ rules: STD_ONLY });
    expect(variantTitle(STD_ONLY, 0)).toBe('Standard Chess');
    expect(stdOnly.current.remainingMoves).toBeNull();
  });

  it('handles takeback cleanly across the move-12 drop and formats PGN', () => {
    const g = new TrapDoorGame({
      startFen: '8/6k1/8/8/8/8/1K6/R7 b - - 0 12',
      rules: STD_TD,
    });
    expect(g.current.dropped).toBe(false);
    const rec = g.playUci('g7f6', 1450);
    expect(rec.droppedPieces).toHaveLength(1); // Ra1 fell
    expect(g.current.dropped).toBe(true);
    expect(g.current.board.get(0)).toBeUndefined();

    // Takeback restores pre-drop 8x8 state including Ra1!
    g.takeback(1);
    expect(g.current.dropped).toBe(false);
    expect(g.current.board.get(0)).toMatchObject({ color: 'white', role: 'rook' });

    // Replay and verify PGN export
    g.playUci('g7f6', 900);
    const pgn = g.toPgn({ whiteName: 'Alice', blackName: 'Bob', timeControl: '300+3' });
    expect(pgn).toContain('[Variant "Trap Door (12)"]');
    expect(pgn).toContain('{Rim drops to 6x6}');
  });

  it('audit regressions: rejects null-move 960 castling, flags castling captured=false, e.p. horizontal pin, insufficient timeout, bogus e.p. FEN, PGN escaping', () => {
    // 1. Null-move UCI g1g1 / c1c1 MUST NOT execute Chess960 castling
    const kStays = TrapDoorPosition.fromFen('4k3/8/8/8/8/8/8/6KR w H - 0 1', C960_TD);
    expect(() => kStays.playUci('g1g1')).toThrow();
    expect(kStays.playUci('g1h1').child.board.get(5)).toMatchObject({ color: 'white', role: 'rook' });

    // 2. MoveRecord.captured must be false for castling (standard and 960)
    const castleGame = new TrapDoorGame({ startFen: '4k3/8/8/8/8/8/8/6KR w H - 0 1', rules: C960_TD });
    const castleRec = castleGame.playUci('g1h1');
    expect(castleRec.isCastle).toBe(true);
    expect(castleRec.captured).toBe(false);
    expect(castleRec.capturedRole).toBeUndefined();

    // 3. En passant horizontal pin rejected post-drop (6x6: White Kb5, Pd5, Black Pe7->e5, Rg5)
    const epPin = TrapDoorPosition.fromFen('8/4p1k1/8/1K1P2r1/8/8/8/8 b - - 0 13', STD_TD).playUci('e7e5').child;
    expect(epPin.legalMoves().map((m) => moveToUci(m, false))).not.toContain('d5e6');

    // 4. Timeout vs insufficient material -> Draw post-drop (and with Trap Door OFF), Win pre-drop
    const postTime = new TrapDoorGame({ startFen: '8/5k2/8/8/3Q4/8/2K5/8 w - - 0 14', rules: STD_TD });
    postTime.flagTimeout('white');
    expect(postTime.outcome).toEqual({ reason: 'insufficient' });

    const preTime = new TrapDoorGame({ startFen: '4k3/8/8/8/3Q4/8/4K3/8 w - - 0 10', rules: STD_TD });
    preTime.flagTimeout('white');
    expect(preTime.outcome).toEqual({ winner: 'black', reason: 'timeout' });

    // Same-color multi-bishop insufficient material
    const sameB = TrapDoorPosition.fromFen('8/5k2/8/2B5/3B4/8/2K5/8 w - - 0 14', STD_TD);
    expect(sameB.isInsufficientMaterial()).toBe(true);

    // 5. Bogus e.p. square in FEN is sanitized cleanly
    const bogusEp = TrapDoorPosition.fromFen('8/5k2/8/8/3P4/8/2K5/8 w - e3 0 14', STD_TD);
    expect(bogusEp.epSquare).toBeUndefined();

    // 6. Captured pieces exclude rim-dropped pieces; balance still reflects board material
    const dropMat = new TrapDoorGame({ startFen: 'r3k3/8/8/8/8/8/2K5/R7 b - - 0 12', rules: STD_TD });
    dropMat.playUci('e8e7'); // Ra1 and Ra8 fall off the rim; neither was captured
    expect(dropMat.materialAt().capturedByWhite).toEqual([]);
    expect(dropMat.materialAt().capturedByBlack).toEqual([]);
    expect(dropMat.materialAt().balance).toBe(0);

    // 7. PGN header escaping, standard Chess960 [Variant], and single-token in-place SAN
    const c960Game = new TrapDoorGame({ rules: C960_ONLY, chess960Id: 3 });
    c960Game.playUci('f1g1');
    const pgn960 = c960Game.toPgn({ whiteName: 'Bob "The"\nBoss\\1', blackName: 'Eve' });
    expect(pgn960).toContain('[Variant "Chess960"]');
    expect(pgn960).toContain('[White "Bob \\"The\\" Boss\\\\1"]');

    const ipGame = new TrapDoorGame({ startFen: '8/6k1/8/8/8/8/1p2K3/8 b - - 0 13', rules: STD_TD });
    const ipRec = ipGame.playUci('b2b2qb2e2');
    expect(ipRec.san).toBe('b2=Q,Qxe2');
    expect(ipRec.san).not.toContain(' ');
  });

  it('independent code-audit regressions: in-place e.p. non-capture, bishop+pawn timeout win, garbage 5th UCI char, single-ply PGN in-place token, standard PGN header', () => {
    // P1-1: In-place promotion moving onto epSquare must NOT record an en-passant capture or phantom pawn
    const epIp = new TrapDoorGame({ startFen: '8/2Pp4/6k1/4P3/8/8/4K3/8 b - - 0 12', rules: STD_TD });
    epIp.playUci('d7d5');
    expect(epIp.current.dropped).toBe(true);
    expect(epIp.current.epSquare).toBe(43); // d6
    const ipMove = epIp.playUci('c7c7qc7d6');
    expect(ipMove.captured).toBe(false);
    expect(ipMove.capturedRole).toBeUndefined();
    expect(epIp.current.board.get(35)).toMatchObject({ color: 'black', role: 'pawn' }); // d5 pawn intact
    expect(epIp.materialAt().capturedByWhite).toEqual([]);

    // P1-2: K+darkB vs K+darkB+P / +R / +Q is NOT insufficient for White on Black timeout (Black has mating-assist pieces)
    for (const fen of [
      '8/5k2/5p2/4b3/8/2B5/2K5/8 b - - 0 14',
      '8/5k2/5r2/4b3/8/2B5/2K5/8 b - - 0 14',
      '8/5k2/5q2/4b3/8/2B5/2K5/8 b - - 0 14',
    ]) {
      const g = new TrapDoorGame({ startFen: fen, rules: STD_TD });
      g.flagTimeout('black');
      expect(g.outcome, `Expected White timeout win for ${fen}`).toEqual({ winner: 'white', reason: 'timeout' });
    }
    // Pure K+darkB vs K+darkB remains insufficient draw on timeout
    const pureSameB = new TrapDoorGame({ startFen: '8/5k2/8/4b3/8/2B5/2K5/8 b - - 0 14', rules: STD_TD });
    pureSameB.flagTimeout('black');
    expect(pureSameB.outcome).toEqual({ reason: 'insufficient' });

    // P1-3: playUci rejects arbitrary garbage 5th character on non-promotion moves
    const startPos = TrapDoorPosition.fromStart(STD_ONLY);
    for (const bad of ['e2e4x', 'e2e4?', 'e2e49', 'e2e4k', 'g1f3!']) {
      expect(() => startPos.playUci(bad), `Expected ${bad} to throw`).toThrow();
    }

    // P1-4: PGN emits in-place promotion as a single SAN token with brace comment so chessops/pgn preserves exact ply count
    const pgnIp = new TrapDoorGame({ startFen: '8/2P5/8/6k1/8/8/2K5/8 w - - 0 13', rules: STD_TD });
    const rec = pgnIp.playUci('c7c7qc7g3');
    expect(rec.san).toBe('c7=Q,Qg3+');
    pgnIp.playUci('g5f5');
    const pgnText = pgnIp.toPgn({ whiteName: 'W', blackName: 'B' });
    expect(pgnText).toContain('Qc7g3+ {c7=Q}');
    const parsedGames = parsePgn(pgnText);
    expect(parsedGames).toHaveLength(1);
    const parsedPlies = [...parsedGames[0].moves.mainline()].map((n) => n.san);
    expect(parsedPlies).toEqual(['Qc7g3+', 'Kf5']);

    // P2-4: Standard Chess omits [Variant] tag in PGN
    const stdGame = new TrapDoorGame({ rules: STD_ONLY });
    stdGame.playUci('e2e4');
    expect(stdGame.toPgn()).not.toContain('[Variant ');
  });
});

describe('Differential verification against MIT Python oracle (tests/oracle/trapdoor.py)', () => {
  const WIN_PY = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Python', 'pythoncore-3.14-64', 'python.exe')
    : '';
  const resolvePython = (): string | null => {
    if (WIN_PY && existsSync(WIN_PY)) return WIN_PY;
    for (const cmd of ['python3', 'python']) {
      try {
        execFileSync(cmd, ['--version'], { stdio: 'ignore' });
        return cmd;
      } catch {
        // Try next candidate
      }
    }
    return null;
  };

  it('matches Python oracle legal moves, FENs, and outcomes across 200 randomized full games (including drops & in-place promos)', () => {
    const py = resolvePython();
    if (!py) return;
    const oracleDir = resolve(process.cwd(), 'tests', 'oracle');

    const script = `
import json, random, sys
sys.path.insert(0, ${JSON.stringify(oracleDir)})
import trapdoor as td

rng = random.Random(20261230)
cases = []

# 1. Play 200 randomized games from standard start (biasing kings off rim on move 10-12 to exercise deep 6x6 play)
for g_idx in range(200):
    pos = td.Position(td.START_FEN)
    for ply in range(44):
        children = pos.legal_children()
        ucis = sorted(td.move_uci(m) for m, _ in children)
        st = pos.status()
        cases.append({
            "fen": pos.fen(),
            "ucis": ucis,
            "status": list(st) if st else None,
        })
        if not children:
            break
        chosen_m, chosen_child = rng.choice(children)
        if 18 <= ply <= 23:
            safe = [(m, c) for m, c in children if (c.king_sq(pos.turn) is not None and ((td.INNER >> c.king_sq(pos.turn)) & 1))]
            if safe:
                chosen_m, chosen_child = rng.choice(safe)
        pos = chosen_child

# 2. Extra stress FENs with stranded rank 7/2 pawns, checks, e.p., king capture
stress_fens = [
    "8/2P1P3/3k4/8/3R4/1K1N4/6P1/8 w - - 0 13",
    "8/6k1/8/8/8/8/1p2K3/8 b - - 0 13",
    "8/2P5/8/6r1/1k6/8/1K6/8 w - - 0 13",
    "8/3P4/8/8/6r1/3k4/6K1/8 w - - 0 14",
    "8/2P5/6k1/3pP3/8/8/4K3/8 w - d6 0 13",
    "r1r5/6k1/8/8/8/3q4/1K6/8 b - - 0 12",
    "8/p2k4/8/1P6/8/8/3K4/8 b - - 0 12",
    "8/4Pk2/8/8/3q4/8/1K2p3/8 w - - 0 13",
]
for fen in stress_fens:
    pos = td.Position(fen)
    children = pos.legal_children()
    st = pos.status()
    cases.append({
        "fen": pos.fen(),
        "ucis": sorted(td.move_uci(m) for m, _ in children),
        "status": list(st) if st else None,
    })

print(json.dumps(cases))
`;
    const raw = execFileSync(py, ['-c', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const cases: Array<{ fen: string; ucis: string[]; status: [string, string] | null }> = JSON.parse(raw);
    expect(cases.length).toBeGreaterThan(2500);

    for (const c of cases) {
      const pos = TrapDoorPosition.fromFen(c.fen, STD_TD);
      const tsUcis = pos.legalMoves().map((m) => moveToUci(m, false)).sort();
      expect(tsUcis, `Legal moves mismatch at FEN ${c.fen}`).toEqual(c.ucis);

      const tsOutcome = pos.positionOutcome();
      // Note: Python oracle's status() does not adjudicate insufficient material; match all other outcomes strictly.
      if (c.status !== null) {
        expect(tsOutcome, `Expected terminal status at FEN ${c.fen}`).toBeDefined();
        const tsRes = tsOutcome?.winner === 'white' ? '1-0' : tsOutcome?.winner === 'black' ? '0-1' : '1/2-1/2';
        expect(tsRes, `Result mismatch at FEN ${c.fen}`).toBe(c.status[0]);
      } else if (tsOutcome?.reason !== 'insufficient') {
        expect(tsOutcome, `Unexpected terminal outcome at FEN ${c.fen}`).toBeUndefined();
      }
    }
  });
});
