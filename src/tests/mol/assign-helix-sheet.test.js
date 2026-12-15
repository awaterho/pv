import { it, expect } from 'vitest';
import fs from 'node:fs';
import { test, structureText } from '../helpers';
import mol from '../../mol/all';
import io from '../../io';

const ssString = (structure) => {
  let out = '';
  structure.eachResidue(function(r) {
    if (r.isAminoacid()) {
      out += r.ss();
    }
  });
  return out;
};

const firstModel = (parsed) => Array.isArray(parsed) ? parsed[0] : parsed;

// fraction of residues where two H/E/C strings agree
const agreement = (a, b) => {
  let same = 0;
  for (let i = 0; i < a.length; ++i) {
    if (a[i] === b[i]) {
      same++;
    }
  }
  return same / a.length;
};

test('assign helix sheet, CA method', function(assert) {
  var done = assert.async();
  io.fetchPdb('tests/data/1crn.pdb', function(structure) {
    // clear assigned secondary structure
    structure.eachResidue(function(r) {
      r.setSS('C');
    });
    mol.assignHelixSheet(structure, { method: 'ca' });
    var expected = 'EECCCCCHHHHHHHHHHCCCCCCHHHHHCCCCECCCCCCCCCCCCH';
    assert.strictEqual(ssString(structure), expected);
    done();
  });
});

it('assigns crambin secondary structure from backbone H-bonds (DSSP)', () => {
  const structure = io.pdb(fs.readFileSync('tests/data/1crn.pdb', 'utf8'));
  structure.eachResidue((r) => r.setSS('C'));
  mol.assignHelixSheet(structure);
  // strand 2-3, helices 7-17 and 23-30, strand 33-34, 3-10 helix 42-44
  expect(ssString(structure)).toBe('CEECCCHHHHHHHHHHHCCCCCHHHHHHHHCCEECCCCCCCHHHCC');
});

// SWISS-MODEL calls assignHelixSheet(structure.select('protein')): on a view
// DSSP must still run, not silently fall back to the CA method.
it('assigns DSSP secondary structure through a view', () => {
  const structure = io.pdb(fs.readFileSync('tests/data/1crn.pdb', 'utf8'));
  structure.eachResidue((r) => r.setSS('C'));
  mol.assignHelixSheet(structure.select('protein'));
  expect(ssString(structure)).toBe('CEECCCHHHHHHHHHHHCCCCCHHHHHHHHCCEECCCCCCCHHHCC');
});

// The secondary structure deposited with these entries is DSSP-derived (or,
// for older entries, close to it), so the assignment must largely agree with
// it, and much better than the CA-only method does.
for (const id of ['1ake', '2f8v', '4umt', '8yti', 'a0a4y8at86']) {
  it(`DSSP agrees with the deposited secondary structure of ${id}`, () => {
    const structure = firstModel(io.cif(structureText(id)));
    const deposited = ssString(structure);
    mol.assignHelixSheet(structure, { method: 'ca' });
    const ca = agreement(ssString(structure), deposited);
    mol.assignHelixSheet(structure);
    const dssp = agreement(ssString(structure), deposited);
    expect(dssp).toBeGreaterThan(0.83);
    expect(dssp).toBeGreaterThan(ca);
  });
}

it('falls back to the CA method for CA-only traces', () => {
  const text = fs.readFileSync('tests/data/1crn.pdb', 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('ATOM') || line.substring(12, 16) === ' CA ')
    .join('\n');
  const structure = io.pdb(text);
  mol.assignHelixSheet(structure, { method: 'ca' });
  const ca = ssString(structure);
  structure.eachResidue((r) => r.setSS('C'));
  mol.assignHelixSheet(structure);
  expect(ssString(structure)).toBe(ca);
  expect(ca).toContain('H');
});

it('reads polyproline II stretches from mmCIF as coil, not helix', () => {
  // AlphaFold DB lists residues 71-102 of this model as HELX_LH_PP_P
  const structure = firstModel(io.cif(structureText('a0a4y8at86')));
  const ss = ssString(structure);
  expect(ss.substring(70, 102)).toMatch(/^C+$/);
  // the real alpha helix, HELX_RH_AL_P 111-114, is still read (without its
  // last residue, as Chain.assignSS does for every element read from a file)
  expect(ss.substring(110, 113)).toBe('HHH');
});
