// Secondary structure assignment from backbone hydrogen bonds (DSSP):
//
//   Kabsch W, Sander C (1983) Dictionary of protein secondary structure:
//   pattern recognition of hydrogen-bonded and geometrical features.
//   Biopolymers 22(12):2577-2637
//
// This is a port of OpenStructure's implementation, AssignSecStruct()
// (modules/mol/alg/src/sec_struct.cc), so PV agrees with what OST computes
// server side, e.g. for SWISS-MODEL. The rules are kept as they are there,
// including its connectivity checks, bulge criteria and preference of pi
// over alpha helices. Turns ('T') and bends ('S') are not assigned: they
// would be rendered as coil anyway.
//
// Codes returned: H, G, I (helices), E (strand), B (isolated bridge) and C.
// Residue.setSS collapses them to the H/E/C that PV renders.

import { vec3 } from 'gl-matrix';

export interface DSSPResidue {
  n: vec3;
  ca: vec3;
  c: vec3;
  o: vec3;
  isProline: boolean;
  // residues are only considered bonded if they belong to the same chain
  chain: unknown;
}

const MAX_CA_DISTANCE = 9.0;
const MAX_PEPTIDE_BOND_SQR = 6.25;    // 2.5 A, C(i) - N(i+1)
const HBOND_CUTOFF = -0.5;

// DSSPHBondEnergy() in sec_struct.hh
function hbondEnergy(h: vec3, n: vec3, c: vec3, o: vec3): number {
  const on = 1.0 / vec3.dist(o, n);
  const ch = 1.0 / vec3.dist(c, h);
  const oh = 1.0 / vec3.dist(o, h);
  const cn = 1.0 / vec3.dist(c, n);
  return 27.888 * (on + ch - oh - cn);
}

interface ExtendedBridge {
  parallel: boolean;
  strandOne: number[];
  strandTwo: number[];
}

const last = (a: number[]): number => a[a.length - 1]!;

export function dssp(residues: DSSPResidue[]): string[] {
  const n = residues.length;
  const ss: string[] = new Array<string>(n).fill('C');
  if (n === 0) {
    return ss;
  }

  // --- PrepareSSData --------------------------------------------------------
  const connectedToNext = new Uint8Array(n);
  for (let i = 0; i < n - 1; ++i) {
    const r = residues[i]!, next = residues[i+1]!;
    if (r.chain === next.chain && vec3.sqrDist(next.n, r.c) <= MAX_PEPTIDE_BOND_SQR) {
      connectedToNext[i] = 1;
    }
  }

  // residues start..start+length-1 are consecutive, bonded residues
  const connected = (start: number, length: number): boolean => {
    if (start < 0 || start + length > n) {
      return false;
    }
    for (let i = 0; i < length - 1; ++i) {
      if (!connectedToNext[start + i]) {
        return false;
      }
    }
    return true;
  };

  // DSSP places the amide H along the C=O direction of the previous residue.
  // Residues without a bonded predecessor, and prolines, are no donors.
  const h: (vec3 | null)[] = new Array<vec3 | null>(n).fill(null);
  for (let i = 0; i < n - 1; ++i) {
    const next = residues[i+1]!;
    if (connectedToNext[i] && !next.isProline) {
      const dir = vec3.sub(vec3.create(), residues[i]!.c, residues[i]!.o);
      vec3.normalize(dir, dir);
      h[i+1] = vec3.add(dir, next.n, dir);
    }
  }

  // two lowest energy acceptors per donor
  const e1 = new Float64Array(n).fill(Infinity);
  const e2 = new Float64Array(n).fill(Infinity);
  const a1 = new Int32Array(n).fill(-1);
  const a2 = new Int32Array(n).fill(-1);
  const consider = (donor: number, acceptor: number): void => {
    const d = residues[donor]!, a = residues[acceptor]!;
    let e = hbondEnergy(h[donor]!, d.n, a.c, a.o);
    // rounding as in DSSP
    e = Math.floor(e * 1000 + 0.5) * 0.001;
    if (e < e1[donor]!) {
      e2[donor] = e1[donor]!;
      a2[donor] = a1[donor]!;
      e1[donor] = e;
      a1[donor] = acceptor;
    } else if (e < e2[donor]!) {
      e2[donor] = e;
      a2[donor] = acceptor;
    }
  };

  // OST compares all pairs; a grid on CA gives the same pairs without being
  // O(n^2). Pairs are visited in the same order (i, then j ascending), which
  // keeps ties between equal energies resolved the same way.
  const cellSize = MAX_CA_DISTANCE;
  const cellKey = (x: number, y: number, z: number): string => x + ',' + y + ',' + z;
  const cellOf = (p: vec3): [number, number, number] =>
    [Math.floor(p[0]! / cellSize), Math.floor(p[1]! / cellSize), Math.floor(p[2]! / cellSize)];
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; ++i) {
    const key = cellKey(...cellOf(residues[i]!.ca));
    const cell = grid.get(key);
    if (cell) {
      cell.push(i);
    } else {
      grid.set(key, [i]);
    }
  }
  const maxSqr = MAX_CA_DISTANCE * MAX_CA_DISTANCE;
  for (let i = 0; i < n - 1; ++i) {
    const ca = residues[i]!.ca;
    const [x, y, z] = cellOf(ca);
    const neighbours: number[] = [];
    for (let dx = -1; dx <= 1; ++dx) {
      for (let dy = -1; dy <= 1; ++dy) {
        for (let dz = -1; dz <= 1; ++dz) {
          const cell = grid.get(cellKey(x+dx, y+dy, z+dz));
          if (!cell) {
            continue;
          }
          for (const j of cell) {
            if (j > i && vec3.sqrDist(ca, residues[j]!.ca) < maxSqr) {
              neighbours.push(j);
            }
          }
        }
      }
    }
    neighbours.sort((p, q) => p - q);
    for (const j of neighbours) {
      // i as acceptor, j as donor
      if (j > i + 1 && h[j]) {
        consider(j, i);
      }
      // i as donor, j as acceptor
      if (h[i]) {
        consider(i, j);
      }
    }
  }

  const donorForOne = new Int32Array(n).fill(-1);
  const donorForTwo = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; ++i) {
    if (e1[i]! < HBOND_CUTOFF) {
      donorForOne[i] = a1[i]!;
    }
    if (e2[i]! < HBOND_CUTOFF) {
      donorForTwo[i] = a2[i]!;
    }
  }
  // NH of donor is hydrogen bonded to C=O of acceptor
  const bond = (donor: number, acceptor: number): boolean =>
    donorForOne[donor] === acceptor || donorForTwo[donor] === acceptor;

  // --- AssignBridges --------------------------------------------------------
  const bridges: ExtendedBridge[] = [];

  const addIfValid = (i: number, j: number, parallel: boolean): boolean => {
    if (j < i) {
      return false;   // every bridge is seen twice; keep one
    }
    if (Math.abs(j - i) < 3 || !connected(i - 1, 3) || !connected(j - 1, 3)) {
      return false;
    }
    for (const b of bridges) {
      if (b.parallel !== parallel || i !== last(b.strandOne) + 1) {
        continue;
      }
      if (parallel ? j === last(b.strandTwo) + 1 : j === last(b.strandTwo) - 1) {
        b.strandOne.push(i);
        b.strandTwo.push(j);
        return true;
      }
    }
    bridges.push({ parallel, strandOne: [i], strandTwo: [j] });
    return true;
  };

  // partners in either direction of each residue's H-bonds
  const partners: number[][] = Array.from({ length: n }, () => []);
  for (let d = 0; d < n; ++d) {
    for (const a of [donorForOne[d]!, donorForTwo[d]!]) {
      if (a >= 0) {
        partners[d]!.push(a);
        partners[a]!.push(d);
      }
    }
  }

  for (let i = 0; i < n; ++i) {
    // OST tests every j. Each bridge pattern needs an H-bond between
    // i-1..i+1 and j-1..j+1, so only those j can match; visit them in order.
    const candidates = new Set<number>();
    for (let k = i - 1; k <= i + 1; ++k) {
      if (k < 0 || k >= n) {
        continue;
      }
      for (const p of partners[k]!) {
        for (let j = p - 1; j <= p + 1; ++j) {
          if (j >= i && j < n) {
            candidates.add(j);
          }
        }
      }
    }
    for (const j of Array.from(candidates).sort((p, q) => p - q)) {
      // parallel
      if (i > 0 && i < n - 1 && bond(i + 1, j) && bond(j, i - 1)) {
        if (addIfValid(i, j, true)) {
          continue;
        }
      }
      if (j > 0 && j < n - 1 && bond(j + 1, i) && bond(i, j - 1)) {
        if (addIfValid(i, j, true)) {
          continue;
        }
      }
      // antiparallel
      if (i > 0 && i < n - 1 && j > 0 && j < n - 1 &&
          bond(j + 1, i - 1) && bond(i + 1, j - 1)) {
        if (addIfValid(i, j, false)) {
          continue;
        }
      }
      if (bond(i, j) && bond(j, i)) {
        addIfValid(i, j, false);
      }
    }
  }

  // ResolveBulges: join ladders separated by a beta bulge
  for (let bi = 0; bi < bridges.length; ++bi) {
    for (let bj = bi + 1; bj < bridges.length; ++bj) {
      const p = bridges[bi]!, q = bridges[bj]!;
      if (p.parallel !== q.parallel) {
        continue;
      }
      const iOneBegin = p.strandOne[0]!, iOneEnd = last(p.strandOne);
      const iTwoBegin = p.strandTwo[0]!, iTwoEnd = last(p.strandTwo);
      const jOneBegin = q.strandOne[0]!, jOneEnd = last(q.strandOne);
      const jTwoBegin = q.strandTwo[0]!, jTwoEnd = last(q.strandTwo);

      // first strands must not overlap
      if (iOneEnd >= jOneBegin && iOneBegin <= jOneEnd) {
        continue;
      }
      let begin = Math.min(iOneBegin, jOneBegin);
      let end = Math.max(iOneEnd, jOneEnd);
      if (!connected(begin, end - begin)) {
        continue;
      }
      let dOne, dTwo;
      if (p.parallel) {
        begin = Math.min(iTwoBegin, jTwoBegin);
        end = Math.max(iTwoEnd, jTwoEnd);
        if (!connected(begin, end - begin)) {
          continue;
        }
        dOne = jOneBegin - iOneEnd;
        dTwo = jTwoBegin - iTwoEnd;
      } else {
        begin = Math.min(iTwoEnd, jTwoEnd);
        end = Math.max(iTwoBegin, jTwoBegin);
        if (!connected(begin, end - begin)) {
          continue;
        }
        dOne = jOneBegin - iOneEnd;
        dTwo = iTwoEnd - jTwoBegin;
      }
      if (dOne < 0 || dTwo < 0) {
        continue;
      }
      if ((dOne < 6 && dTwo < 3) || (dOne < 3 && dTwo < 6)) {
        p.strandOne.push(...q.strandOne);
        p.strandTwo.push(...q.strandTwo);
        bridges.splice(bj, 1);
        --bj;
      }
    }
  }

  for (const b of bridges) {
    if (b.strandOne.length > 1) {
      for (let k = b.strandOne[0]!; k <= last(b.strandOne); ++k) {
        ss[k] = 'E';
      }
      const from = b.parallel ? b.strandTwo[0]! : last(b.strandTwo);
      const to = b.parallel ? last(b.strandTwo) : b.strandTwo[0]!;
      for (let k = from; k <= to; ++k) {
        ss[k] = 'E';
      }
    } else {
      if (ss[b.strandOne[0]!] !== 'E') {
        ss[b.strandOne[0]!] = 'B';
      }
      if (ss[b.strandTwo[0]!] !== 'E') {
        ss[b.strandTwo[0]!] = 'B';
      }
    }
  }

  // --- AssignTurns (helices only) -------------------------------------------
  // per stride: 1 start of a turn, 2 inside, 3 end, 4 start and end
  const turns = [3, 4, 5].map((stride) => {
    const turn = new Uint8Array(n);
    for (let i = 0; i < n - stride; ++i) {
      if (bond(i + stride, i) && connected(i, stride)) {
        turn[i + stride] = 3;
        for (let k = i + 1; k < i + stride; ++k) {
          if (turn[k] === 0) {
            turn[k] = 2;
          }
        }
        turn[i] = turn[i] === 3 ? 4 : 1;
      }
    }
    return turn;
  });
  const [turn3, turn4, turn5] = turns as [Uint8Array, Uint8Array, Uint8Array];
  const isStart = (turn: Uint8Array, i: number): boolean => turn[i] === 1 || turn[i] === 4;

  // 0: coil, 3: G, 4: H, 5: I, 6: already assigned (E, B)
  const state = new Uint8Array(n);
  for (let i = 0; i < n; ++i) {
    if (ss[i] !== 'C') {
      state[i] = 6;
    }
  }
  for (let i = 1; i < n - 3; ++i) {
    if (isStart(turn4, i) && isStart(turn4, i - 1)) {
      state[i] = state[i+1] = state[i+2] = state[i+3] = 4;
    }
  }
  for (let i = 1; i < n - 2; ++i) {
    if (isStart(turn3, i) && isStart(turn3, i - 1)) {
      const free = (k: number): boolean => state[k] === 0 || state[k] === 3;
      if (free(i) && free(i+1) && free(i+2)) {
        state[i] = state[i+1] = state[i+2] = 3;
      }
    }
  }
  for (let i = 1; i < n - 4; ++i) {
    if (isStart(turn5, i) && isStart(turn5, i - 1)) {
      // pi helices are preferred over alpha helices (default in DSSP)
      let free = true;
      for (let k = i; k < i + 5; ++k) {
        if (state[k] !== 0 && state[k] !== 5 && state[k] !== 4) {
          free = false;
          break;
        }
      }
      if (free) {
        for (let k = i; k < i + 5; ++k) {
          state[k] = 5;
        }
      }
    }
  }
  for (let i = 0; i < n; ++i) {
    if (state[i] === 3) {
      ss[i] = 'G';
    } else if (state[i] === 4) {
      ss[i] = 'H';
    } else if (state[i] === 5) {
      ss[i] = 'I';
    }
  }
  return ss;
}

export default { dssp };
