// Copyright (c) 2013-2015 Marco Biasini
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
// DEALINGS IN THE SOFTWARE.
import { vec3 } from 'gl-matrix';
import mol from './mol';
import sp from './superpose';
import { dssp, type DSSPResidue } from './dssp';

interface SSResidue {
  name(): string;
  atom(name: string): { pos(): vec3 } | null;
  setSS(ss: string): void;
  full(): unknown;
}

interface SSTrace {
  length(): number;
  posAt(out: vec3, index: number): vec3;
  residueAt(index: number): SSResidue;
}

interface SSChain {
  residues(): SSResidue[];
  eachBackboneTrace(callback: (trace: SSTrace) => void): void;
}

interface SSStructure {
  chains(): SSChain[];
}

export interface AssignHelixSheetOptions {
  // 'dssp' (default): from backbone H-bonds, falling back to 'ca' for traces
  //   without full backbones (e.g. CA-only models).
  // 'ca': the fast, approximate CA-geometry method only.
  method?: 'dssp' | 'ca';
}

const zhangSkolnickSS = (function() {
  const posOne = vec3.create();
  const posTwo = vec3.create();
  return function(trace: SSTrace, i: number, distances: number[], delta: number): boolean {
    for (let j = Math.max(0, i-2); j <= i; ++j) {
      for (let k = 2;  k < 5; ++k) {
        if (j+k >= trace.length()) {
          continue;
        }
        const d = vec3.dist(trace.posAt(posOne, j),
                          trace.posAt(posTwo, j+k));
        if (Math.abs(d - distances[k-2]!) > delta) {
          return false;
        }
      }
    }
    return true;
  };
})();

const isHelical = function(trace: SSTrace, i: number): boolean {
  const helixDistances = [5.45, 5.18, 6.37];
  const helixDelta = 2.1;
  return zhangSkolnickSS(trace, i, helixDistances, helixDelta);
};

const isSheet = function(trace: SSTrace, i: number): boolean {
  const sheetDistances = [6.1, 10.4, 13.0];
  const sheetDelta = 1.42;
  return zhangSkolnickSS(trace, i, sheetDistances, sheetDelta);
};

function traceAssignHelixSheet(trace: SSTrace): void {
  for (let i = 0; i < trace.length(); ++i) {
    if (isHelical(trace, i)) {
      trace.residueAt(i).setSS('H');
      continue;
    }
    if (isSheet(trace, i)) {
      trace.residueAt(i).setSS('E');
      continue;
    }
    trace.residueAt(i).setSS('C');
  }
}


// Approximate assignment from CA positions only, by the simple and very fast
// algorithm published by Zhang and Skolnick in their TM-align paper:
//
// TM-align: a protein structure alignment algorithm based on the Tm-sutils
// (2005) NAR, 33(7) 2302-2309
function assignHelixSheetCA(structure: SSStructure): void {
  const chains = structure.chains();
  for (let ci = 0; ci < chains.length; ++ci) {
    chains[ci]!.eachBackboneTrace(traceAssignHelixSheet);
  }
}

// Traces where fewer residues than this have N, CA, C and O use the CA method
const MIN_FULL_BACKBONE_FRACTION = 0.5;

// Assigns helices and strands. By default this is DSSP (see dssp.ts, a port
// of OpenStructure's implementation), computed over the whole structure so
// that sheets between chains are found too.
function assignHelixSheet(structure: SSStructure, options?: AssignHelixSheetOptions): void {
  if (options?.method === 'ca') {
    assignHelixSheetCA(structure);
    return;
  }
  const input: DSSPResidue[] = [];
  const inputResidues: SSResidue[] = [];
  const chains = structure.chains();
  for (const chain of chains) {
    for (const residue of chain.residues()) {
      const n = residue.atom('N'), ca = residue.atom('CA');
      const c = residue.atom('C'), o = residue.atom('O');
      if (n && ca && c && o) {
        input.push({ n: n.pos(), ca: ca.pos(), c: c.pos(), o: o.pos(),
                     isProline: residue.name() === 'PRO', chain });
        inputResidues.push(residue);
      }
    }
  }
  const ss = dssp(input);
  // keyed by the underlying residue: on a view (e.g. select('protein')),
  // chain.residues() gives ResidueViews but the backbone traces give the
  // full residues, so keying by the objects themselves would match nothing
  // and silently drop every trace to the CA method.
  const assigned = new Map<unknown, string>();
  for (let i = 0; i < inputResidues.length; ++i) {
    assigned.set(inputResidues[i]!.full(), ss[i]!);
  }
  for (const chain of chains) {
    chain.eachBackboneTrace((trace) => {
      let full = 0;
      for (let i = 0; i < trace.length(); ++i) {
        if (assigned.has(trace.residueAt(i).full())) {
          full++;
        }
      }
      if (full < trace.length() * MIN_FULL_BACKBONE_FRACTION) {
        traceAssignHelixSheet(trace);
        return;
      }
      for (let i = 0; i < trace.length(); ++i) {
        const residue = trace.residueAt(i);
        residue.setSS(assigned.get(residue.full()) ?? 'C');
      }
    });
  }
}

export default {
  Mol: mol.Mol,
  MolView: mol.MolView,
  assignHelixSheet : assignHelixSheet,
  superpose: sp.superpose,
  matchResiduesByIndex: sp.matchResiduesByIndex,
  matchResiduesByNum: sp.matchResiduesByNum,

};
