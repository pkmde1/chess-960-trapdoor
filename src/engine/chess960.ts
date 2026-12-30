/**
 * FIDE Chess960 (Scharnagl numbering 0..959) generator and Shredder-FEN helpers.
 * Standard chess is position #518 (RNBQKBNR).
 */

export const STANDARD_960_ID = 518;

const KNIGHT_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0, 2],
  [0, 3],
  [0, 4],
  [1, 2],
  [1, 3],
  [1, 4],
  [2, 3],
  [2, 4],
  [3, 4],
];

const FILES = 'abcdefgh';

export function chess960BackRank(id: number): string {
  if (!Number.isInteger(id) || id < 0 || id > 959) {
    throw new RangeError(`Chess960 position ID must be an integer 0..959, got ${id}`);
  }
  const rank = new Array<string>(8).fill('');

  let n = id;
  // Light-squared bishop (files b=1, d=3, f=5, h=7 on rank 1)
  const b1 = (n % 4) * 2 + 1;
  rank[b1] = 'B';
  n = Math.floor(n / 4);

  // Dark-squared bishop (files a=0, c=2, e=4, g=6 on rank 1)
  const b2 = (n % 4) * 2;
  rank[b2] = 'B';
  n = Math.floor(n / 4);

  // Queen on q-th empty square
  const qIdx = n % 6;
  n = Math.floor(n / 6);
  const emptyAfterBishops = emptyIndices(rank);
  rank[emptyAfterBishops[qIdx]] = 'Q';

  // Two knights via combinatorial pair index 0..9
  const [k1, k2] = KNIGHT_PAIRS[n];
  const emptyAfterQueen = emptyIndices(rank);
  rank[emptyAfterQueen[k1]] = 'N';
  rank[emptyAfterQueen[k2]] = 'N';

  // Remaining 3 squares receive R, K, R (guarantees K strictly between rooks)
  const rest = emptyIndices(rank);
  rank[rest[0]] = 'R';
  rank[rest[1]] = 'K';
  rank[rest[2]] = 'R';

  return rank.join('');
}

function emptyIndices(arr: string[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === '') out.push(i);
  }
  return out;
}

/**
 * Build starting FEN for a Scharnagl Chess960 position ID.
 * Uses standard KQkq castling when id === 518 and !shredder, else Shredder-FEN rook file letters.
 */
export function chess960Fen(id: number, forceShredder = false): string {
  const whiteRank = chess960BackRank(id);
  const blackRank = whiteRank.toLowerCase();
  let castling: string;
  if (id === STANDARD_960_ID && !forceShredder) {
    castling = 'KQkq';
  } else {
    const r1 = whiteRank.indexOf('R');
    const r2 = whiteRank.lastIndexOf('R');
    // Order high-file (h-side) then low-file (a-side), matching KQ/kq convention
    const hFile = FILES[r2];
    const aFile = FILES[r1];
    castling = `${hFile.toUpperCase()}${aFile.toUpperCase()}${hFile}${aFile}`;
  }
  return `${blackRank}/pppppppp/8/8/8/8/PPPPPPPP/${whiteRank} w ${castling} - 0 1`;
}

export function randomChess960Id(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / 960) * 960;
    let val = 0;
    do {
      crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= limit);
    return val % 960;
  }
  return Math.floor(Math.random() * 960);
}
