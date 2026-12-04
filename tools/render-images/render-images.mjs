#!/usr/bin/env node
// Renders still images of mmCIF models with pv in headless Chromium, e.g. for
// bulk depositions: per model and color scheme one image and one thumbnail.
//
//   node render-images.mjs [options] <file|dir>...
//
//   -o, --out DIR        output directory (default: images)
//   --list FILE          read input paths from FILE, one per line
//   --colors LIST        comma separated: plddt,entity (default: both)
//   --size N             image size in pixels, square (default: 512)
//   --thumb N            thumbnail size, 0 for none (default: 128)
//   --background COLOR   (default: transparent)
//   --jobs N             models rendered in parallel (default: 1, or
//                        SLURM_CPUS_PER_TASK)
//   --shard K/N          render only every N-th input starting at K (0-based);
//                        under a Slurm job array it defaults to the array task
//   --skip-existing      leave models alone whose images are all there
//   --gpu                render on the GPU instead of SwiftShader (CPU)
//   --plddt-from-bfactor take pLDDT from the B-factor column whenever the QA
//                        categories have none, experimental structures too
//   --dssp WHEN          secondary structure from DSSP (pv.mol.assignHelixSheet):
//                        auto (default) when the file has no helices or
//                        strands, as models often don't; always; never
//   --palette LIST       entity colors, comma separated (#rrggbb or names);
//                        default: pv's pv.color.CHAIN_PALETTE
//   --outline WIDTH      pv's outline, its viewer option outlineWidth, for
//                        small models (default: 1.3; the viewer's is 1.5),
//                        0 for none. Thinner for large models: at most a
//                        fifth of the coil's width on screen
//   --thumb-style STYLE  cartoon: the image scaled down (default); tube: a
//                        bold tube instead, legible down to 64 px
//   --assembly ID        the biological assembly to show (default: 1), or
//                        asym for the deposited coordinates; files without
//                        that assembly show their deposited coordinates
//
// Writes <id>_<scheme>.png and <id>_<scheme>_<thumb>.png, where <id> is the
// file name without .cif/.cif.gz. The model is turned to its principal axes
// (longest horizontal, shortest along the view) and fitted to the frame.
// Ligands are shown as sticks, DNA/RNA bases as filled rings on the
// backbone (pv.rings.drawBases) and glycans as 3D-SNFG symbols
// (pv.snfg.draw), as the viewer shows them by default.
//
// pLDDT comes from the local pLDDT metric of the ModelCIF QA categories
// (ma_qa_metric / ma_qa_metric_local). Without it, from the B-factor column
// as AlphaFold writes it there, when the file declares no experimental
// method (_exptl.method) and the values look like pLDDT (0-100, not all
// the same); otherwise there's no plddt image. Colored in the usual bands:
// >90 dark blue, 70-90 light blue, 50-70 yellow, <50 orange.
//
// Needs pv.iife.js (next to this script in the standalone folder made by
// npm run pack:render-images, else the pv checkout's dist/) and a headless
// Chromium (npm run setup). See README.md.
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PV = [resolve(HERE, 'pv.iife.js'), resolve(HERE, '../../dist/pv.iife.js')]
  .find((p) => existsSync(p)) || resolve(HERE, 'pv.iife.js');

// ---- options -----------------------------------------------------------------

function parseArgs(argv) {
  const env = process.env;
  const opts = {
    out: 'images', colors: ['plddt', 'entity'], size: 512, thumb: 128, background: 'transparent',
    jobs: env.SLURM_CPUS_PER_TASK ? parseInt(env.SLURM_CPUS_PER_TASK, 10) : 1,
    shard: null, skipExisting: false, gpu: false, plddtFromBfactor: false, assembly: '1', thumbStyle: 'cartoon', outline: 1.3, palette: null,
    dssp: 'auto',
    inputs: [],
  };
  if (env.SLURM_ARRAY_TASK_ID !== undefined && env.SLURM_ARRAY_TASK_COUNT !== undefined) {
    const min = parseInt(env.SLURM_ARRAY_TASK_MIN || '0', 10);
    opts.shard = [parseInt(env.SLURM_ARRAY_TASK_ID, 10) - min, parseInt(env.SLURM_ARRAY_TASK_COUNT, 10)];
  }
  for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '-o' || a === '--out') opts.out = value();
    else if (a === '--list') {
      opts.inputs.push(...readFileSync(value(), 'utf8').split(/\r?\n/).map((l) => l.trim())
                                                     .filter((l) => l && !l.startsWith('#')));
    } else if (a === '--colors') opts.colors = value().split(',').map((c) => c.trim());
    else if (a === '--size') opts.size = parseInt(value(), 10);
    else if (a === '--thumb') opts.thumb = parseInt(value(), 10);
    else if (a === '--background') opts.background = value();
    else if (a === '--jobs') opts.jobs = parseInt(value(), 10);
    else if (a === '--shard') {
      const m = /^(\d+)\/(\d+)$/.exec(value());
      if (!m) fail('--shard takes K/N, e.g. 0/10');
      opts.shard = [parseInt(m[1], 10), parseInt(m[2], 10)];
    } else if (a === '--skip-existing') opts.skipExisting = true;
    else if (a === '--gpu') opts.gpu = true;
    else if (a === '--plddt-from-bfactor') opts.plddtFromBfactor = true;
    else if (a === '--assembly') opts.assembly = value();
    else if (a === '--outline') opts.outline = parseFloat(value());
    else if (a === '--dssp') {
      opts.dssp = value();
      if (!['auto', 'always', 'never'].includes(opts.dssp)) fail('--dssp is auto, always or never');
    } else if (a === '--palette') opts.palette = value().split(',').map((c) => c.trim()).filter(Boolean);
    else if (a === '--thumb-style') {
      opts.thumbStyle = value();
      if (opts.thumbStyle !== 'cartoon' && opts.thumbStyle !== 'tube') fail('--thumb-style is cartoon or tube');
    }
    else if (a === '-h' || a === '--help') {
      // the comment at the top of this file, up to the paragraph on output
      const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1);
      const end = lines.findIndex((l) => l.startsWith('// Writes '));
      console.log(lines.slice(0, end).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
      process.exit(0);
    } else if (a.startsWith('-')) fail(`unknown option ${a}`);
    else opts.inputs.push(a);
  }
  for (const c of opts.colors) {
    if (c !== 'plddt' && c !== 'entity') fail(`unknown color scheme ${c}`);
  }
  if (!(opts.size > 0) || !(opts.thumb >= 0) || !(opts.jobs > 0)) fail('bad --size, --thumb or --jobs');
  if (!(opts.outline >= 0)) fail('bad --outline');
  return opts;
}

function fail(message) {
  console.error(`render-images: ${message}`);
  process.exit(2);
}

const MODEL_FILE = /\.cif(\.gz)?$/i;

function collect(inputs) {
  const files = [];
  const walk = (path) => {
    const st = statSync(path);
    if (st.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        const p = join(path, name);
        if (statSync(p).isDirectory() || MODEL_FILE.test(name)) walk(p);
      }
    } else {
      files.push(path);
    }
  };
  for (const input of inputs) {
    if (!existsSync(input)) fail(`no such file or directory: ${input}`);
    walk(input);
  }
  return files;
}

function modelId(path) {
  return basename(path).replace(MODEL_FILE, '');
}

// ---- pLDDT from the ModelCIF QA categories -----------------------------------

// the rows of one mmCIF loop, as objects keyed by item name. Enough for the
// QA loops (no multi-line ;-strings there); null without the category.
function loopRows(text, category) {
  const start = text.indexOf(`\n_${category}.`);
  if (start < 0) return null;
  const lines = text.slice(start + 1).split('\n');
  const keys = [];
  let i = 0;
  for (; i < lines.length && lines[i].startsWith(`_${category}.`); ++i) {
    const parts = lines[i].trim().split(/\s+/);
    keys.push(parts[0].slice(category.length + 2));
    // not a loop: _category.item value pairs, a single row
    if (parts.length > 1 && i === 0 && !/^loop_\s*$/.test(text.slice(0, start).split('\n').pop())) {
      const row = {};
      for (let j = 0; j < lines.length && lines[j].startsWith(`_${category}.`); ++j) {
        const m = /^_\S+?\.(\S+)\s+(.*)$/.exec(lines[j].trim());
        if (m) row[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
      return [row];
    }
  }
  const rows = [];
  const token = /'[^']*'|"[^"]*"|\S+/g;
  let values = [];
  for (; i < lines.length; ++i) {
    const line = lines[i];
    if (line.startsWith('#') || line.startsWith('_') || line.startsWith('loop_') ||
        line.startsWith('data_')) break;
    for (const t of line.match(token) || []) {
      values.push(t.replace(/^(['"])(.*)\1$/, '$2'));
      if (values.length === keys.length) {
        const row = {};
        keys.forEach((k, j) => { row[k] = values[j]; });
        rows.push(row);
        values = [];
      }
    }
  }
  return rows;
}

// label_asym_id:label_seq_id -> pLDDT (0-100), or null without a local pLDDT
function qaPlddt(text) {
  const metrics = loopRows(text, 'ma_qa_metric');
  const local = loopRows(text, 'ma_qa_metric_local');
  if (!metrics || !local) return null;
  const ids = new Set(metrics.filter((m) => /^plddt/i.test(m.type || '') && m.mode === 'local')
                             .map((m) => m.id));
  if (ids.size === 0) return null;
  const values = {};
  let max = 0;
  for (const r of local) {
    if (!ids.has(r.metric_id)) continue;
    const v = parseFloat(r.metric_value);
    values[`${r.label_asym_id}:${r.label_seq_id}`] = v;
    max = Math.max(max, v);
  }
  // some files store it as 0-1
  if (max > 0 && max <= 1) {
    for (const k of Object.keys(values)) values[k] *= 100;
  }
  return Object.keys(values).length ? values : null;
}

// ---- the page: pv, a viewer and the rendering --------------------------------

// runs in the browser, where the pv bundle and the viewer are globals
/* global pv, viewer */
function setupPage({ size, background }) {
  const div = document.getElementById('viewer');
  window.viewer = pv.Viewer(div, {
    width: size, height: size, antialias: true, quality: 'high', background: 'white', fog: false,
    animateTime: 0,
  });

  const BANDS = [[90, [0.0, 0.325, 0.839]], [70, [0.396, 0.796, 0.953]],
                 [50, [1.0, 0.859, 0.075]], [-Infinity, [1.0, 0.490, 0.271]]];
  const NO_VALUE = [0.75, 0.75, 0.75];


  // pv's byEntity with two differences: copies of an entity go from its full
  // color towards white, never darker, so a homo-oligomer stays bright, and
  // only the chains shown (of the assembly) count as copies. Chains without
  // an entity id count as entities of their own.
  function byEntityBright(structure, shownChains, palette) {
    const colors = (palette || pv.color.CHAIN_PALETTE).map((c) => pv.color.forceRGB(c));
    const entityIndex = new Map();
    const chainsOf = new Map();
    for (const chain of structure.chains()) {
      if (shownChains && !shownChains.has(chain.name())) continue;
      if (chain.backboneTraces().length === 0) continue;
      const entity = chain.prop('entityId') ?? `chain:${chain.name()}`;
      if (!entityIndex.has(entity)) {
        entityIndex.set(entity, entityIndex.size);
        chainsOf.set(entity, []);
      }
      chainsOf.get(entity).push(chain.name());
    }
    const colorOf = new Map();
    for (const [entity, chains] of chainsOf) {
      const base = colors[entityIndex.get(entity) % colors.length];
      chains.forEach((name, k) => {
        const w = chains.length > 1 ? 0.4 * k / (chains.length - 1) : 0;
        colorOf.set(name, base.map((c) => c * (1 - w) + w));
      });
    }
    return new pv.color.ColorOp(function(atom, out, index) {
      const c = colorOf.get(atom.residue().chain().name()) || NO_VALUE;
      out[index] = c[0]; out[index + 1] = c[1]; out[index + 2] = c[2]; out[index + 3] = 1;
    }, null, null);
  }

  // per residue pLDDT as the residue prop 'plddt': from the QA values, else
  // the B-factor of the residue's central atom
  // whether the B-factors (of each residue's central atom) could be pLDDT:
  // all between 0 and 100, and not all the same (a file without B-factors
  // often has 0 or 1 throughout)
  function bfactorsLookLikePlddt(structure) {
    let min = Infinity;
    let max = -Infinity;
    structure.eachResidue((r) => {
      const a = r.centralAtom() || r.atoms()[0];
      const v = a ? a.tempFactor() : null;
      if (v === null || v === undefined || isNaN(v)) return;
      min = Math.min(min, v);
      max = Math.max(max, v);
    });
    return min >= 0 && max <= 100 && max - min > 0.01;
  }

  function assignPlddt(structure, qa) {
    let n = 0;
    let max = 0;
    structure.eachResidue((r) => {
      let v;
      if (qa) {
        v = qa[`${r.chain().name()}:${r.num()}`];
      } else {
        const a = r.centralAtom() || r.atoms()[0];
        v = a ? a.tempFactor() : undefined;
      }
      if (v !== undefined && !isNaN(v)) {
        r.setProp('plddt', v);
        ++n;
        max = Math.max(max, v);
      }
    });
    if (!qa && max > 0 && max <= 1) {
      structure.eachResidue((r) => {
        const v = r.prop('plddt');
        if (v !== undefined) r.setProp('plddt', v * 100);
      });
    }
    return n;
  }

  const byPlddt = new pv.color.ColorOp(function(atom, out, index) {
    const v = atom.residue().prop('plddt');
    let c = NO_VALUE;
    if (v !== undefined) {
      for (const [min, color] of BANDS) {
        if (v > min) { c = color; break; }
      }
    }
    out[index] = c[0]; out[index + 1] = c[1]; out[index + 2] = c[2]; out[index + 3] = 1;
  }, null, null);

  // the positions of the atoms drawn, for orientation and framing: those of
  // the assembly's copies (each operator applied to the chains it covers),
  // else the deposited ones. What the cartoon doesn't show doesn't count:
  // waters, spread around a crystal structure, and the side chains of amino
  // acids, which reach ~5 A beyond the backbone -- either would leave the
  // model small in the frame.
  const BACKBONE = new Set(['N', 'CA', 'C', 'O']);
  function positions(structure, assemblyId) {
    const pts = [];
    const drawn = (a) => {
      const r = a.residue();
      if (r.isWater()) return false;
      return !r.isAminoacid() || BACKBONE.has(a.name());
    };
    const assembly = assemblyId === 'asym' ? null : structure.assembly(assemblyId);
    if (!assembly) {
      structure.eachAtom((a) => { if (drawn(a)) pts.push(a.pos()); });
      return pts;
    }
    for (const generator of assembly.generators()) {
      const chains = new Set(generator.chains());
      const atoms = [];
      for (const chain of structure.chains()) {
        if (chains.has(chain.name())) {
          chain.eachAtom((a) => { if (drawn(a)) atoms.push(a.pos()); });
        }
      }
      for (const m of generator.matrices()) {
        for (const p of atoms) {
          pts.push([m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
                    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
                    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]);
        }
      }
    }
    return pts;
  }

  function principalAxes(pts) {
    const c = [0, 0, 0];
    for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
    for (let k = 0; k < 3; ++k) c[k] /= pts.length || 1;
    const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of pts) {
      const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
      for (let i = 0; i < 3; ++i) for (let j = 0; j < 3; ++j) m[i][j] += d[i] * d[j];
    }
    // Jacobi rotations
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 50; ++sweep) {
      let off = 0;
      for (let p = 0; p < 3; ++p) for (let q = p + 1; q < 3; ++q) off += m[p][q] * m[p][q];
      if (off < 1e-12) break;
      for (let p = 0; p < 3; ++p) {
        for (let q = p + 1; q < 3; ++q) {
          if (Math.abs(m[p][q]) < 1e-15) continue;
          const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
          const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
          for (let k = 0; k < 3; ++k) {
            const mkp = m[k][p], mkq = m[k][q];
            m[k][p] = cs * mkp - sn * mkq; m[k][q] = sn * mkp + cs * mkq;
          }
          for (let k = 0; k < 3; ++k) {
            const mpk = m[p][k], mqk = m[q][k];
            m[p][k] = cs * mpk - sn * mqk; m[q][k] = sn * mpk + cs * mqk;
          }
          for (let k = 0; k < 3; ++k) {
            const vkp = v[k][p], vkq = v[k][q];
            v[k][p] = cs * vkp - sn * vkq; v[k][q] = sn * vkp + cs * vkq;
          }
        }
      }
    }
    const order = [0, 1, 2].sort((a, b) => m[b][b] - m[a][a]);
    // the same model always faces the same way: largest component positive
    const axis = (i) => {
      const e = [v[0][i], v[1][i], v[2][i]];
      const big = e.reduce((b, x) => (Math.abs(x) > Math.abs(b) ? x : b), 0);
      return big < 0 ? e.map((x) => -x) : e;
    };
    const e1 = axis(order[0]), e2 = axis(order[1]);
    const e3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0]];
    return [e1, e2, e3];
  }

  // looks along -e3 and fits the atoms (padded sideways by pad A, for the
  // cartoon around the backbone) tightly into the square frame, perspective
  // included: pv's camera
  // sits at zoom from the center, so an atom at (x, y, z) in camera axes
  // stays inside when zoom >= max(|x|, |y|) / tan(fov / 2) + z. Returns the
  // width of the frame in A at the center's depth.
  function frame(pts, [e1, e2, e3], pad) {
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const proj = [];
    for (const p of pts) {
      const q = [dot(p, e1), dot(p, e2), dot(p, e3)];
      proj.push(q);
      for (let k = 0; k < 3; ++k) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    }
    const m = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
    const tan = Math.tan(viewer._cam.fieldOfViewY() / 2);
    let zoom = 0;
    for (const q of proj) {
      const r = Math.max(Math.abs(q[0] - m[0]), Math.abs(q[1] - m[1])) + pad;
      zoom = Math.max(zoom, r / tan + (q[2] - m[2]));
    }
    const center = [0, 1, 2].map((k) => m[0] * e1[k] + m[1] * e2[k] + m[2] * e3[k]);
    viewer.setRotation([e1[0], e2[0], e3[0], e1[1], e2[1], e3[1], e1[2], e2[2], e3[2]]);
    viewer.setCenter(center);
    viewer.setZoom(zoom);
    return 2 * zoom * tan;
  }

  // pv's own outline, as in the viewer: width is its outlineWidth option
  function setOutline(width) {
    viewer.options('outline', width > 0);
    if (width > 0) viewer.options('outlineWidth', width);
  }

  async function draw() {
    viewer.requestRedraw();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }

  function canvas2d(w, h = w) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')];
  }

  // the frame with a transparent background (difference matting): drawn
  // once on white and once on black, a pixel's opacity is 1 - (white -
  // black) and its color what it adds over black, divided by that opacity
  async function capture() {
    const gl = div.querySelector('canvas');
    const shots = [];
    for (const bg of ['white', 'black']) {
      viewer.options('background', bg);
      await draw();
      const [c, ctx] = canvas2d(gl.width, gl.height);
      ctx.drawImage(gl, 0, 0);
      shots.push(ctx.getImageData(0, 0, c.width, c.height).data);
    }
    const [w, b] = shots;
    const [out, ctx] = canvas2d(gl.width, gl.height);
    const img = ctx.createImageData(out.width, out.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const diff = (w[i] - b[i] + w[i + 1] - b[i + 1] + w[i + 2] - b[i + 2]) / 3;
      const a = Math.min(255, Math.max(0, 255 - diff));
      if (a > 0) {
        const k = 255 / a;
        d[i] = Math.min(255, b[i] * k);
        d[i + 1] = Math.min(255, b[i + 1] * k);
        d[i + 2] = Math.min(255, b[i + 2] * k);
      }
      d[i + 3] = a;
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  // scaled down by halving steps, for a smooth result even at thumbnail size
  function scaled(source, size) {
    let cur = source;
    let w = source.width;
    while (w / 2 >= size) {
      w = Math.max(Math.round(w / 2), size);
      const [c, ctx] = canvas2d(w);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cur, 0, 0, w, w);
      cur = c;
    }
    if (cur.width !== size) {
      const [c, ctx] = canvas2d(size);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cur, 0, 0, size, size);
      cur = c;
    }
    return cur;
  }

  // the PNG of a captured frame at size, on the background (transparent
  // unless one is given)
  function finish(frame, size) {
    let c = scaled(frame, size);
    if (background !== 'transparent') {
      const [out, ctx] = canvas2d(size);
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(c, 0, 0);
      c = out;
    }
    return c.toDataURL('image/png');
  }

  window.renderModel = async function(text, qa, { colors, size, thumb, thumbStyle, outline,
                                                   palette, dssp, plddtFromBfactor, experimental,
                                                   assembly }) {
    viewer.clear();
    let structure = pv.io.cif(text);
    if (Array.isArray(structure)) structure = structure.find((s) => s) || null;
    if (!structure || structure.atomCount() === 0) throw new Error('no atoms');
    const result = { atoms: structure.atomCount(), images: {}, notes: [] };

    // models often come without helix/strand records, and then all coil;
    // as the demo does, assign them with pv's DSSP
    let hasSS = false;
    structure.eachResidue((r) => {
      if (r.ss() === 'H' || r.ss() === 'E') { hasSS = true; return false; }
    });
    if (dssp === 'always' || (dssp === 'auto' && !hasSS)) {
      pv.mol.assignHelixSheet(structure);
      result.notes.push('secondary structure from DSSP');
    }

    const schemes = colors.filter((scheme) => {
      if (scheme !== 'plddt') return true;
      if (!qa && !plddtFromBfactor) {
        if (experimental) {
          result.notes.push('experimental structure, no pLDDT');
          return false;
        }
        if (!bfactorsLookLikePlddt(structure)) {
          result.notes.push('no pLDDT in the QA categories or the B-factors, skipped plddt');
          return false;
        }
      }
      if (assignPlddt(structure, qa) === 0) {
        result.notes.push('no pLDDT values, skipped plddt');
        return false;
      }
      if (!qa) result.notes.push('pLDDT taken from the B-factors');
      return true;
    });

    const showRelated = assembly !== 'asym' && structure.assembly(assembly) ? assembly : 'asym';
    const shownChains = showRelated === 'asym' ? null : new Set(
      structure.assembly(showRelated).generators().flatMap((g) => g.chains()));
    const byEntity = byEntityBright(structure, shownChains, palette);
    const colorOp = (scheme) => (scheme === 'plddt' ? byPlddt : byEntity);
    result.assembly = showRelated;
    const polymer = viewer.cartoon('model', structure, { color: byEntity, showRelated });
    const ligands = structure.select('ligand');
    if (ligands.atomCount() > 0) {
      viewer.licorice('ligands', ligands, { color: pv.color.byElement(), showRelated });
    }
    // nucleotide bases as filled, outlined rings on a stick from the
    // backbone, the way the cartoon styles normally show DNA/RNA; a no-op
    // mesh for structures without nucleic acid chains
    pv.rings.drawBases(viewer, 'bases', structure, { sticks: true, showRelated });
    // 3D-SNFG glycan symbols, on by default in the viewer
    if (structure.select('carbohydrate').residueCount() > 0) {
      pv.snfg.draw(viewer, 'glycans', structure, { showRelated });
    }
    const pts = positions(structure, showRelated);
    const width = frame(pts, principalAxes(pts), 2.0);

    // pv's outline is a fixed number of pixels, the coil (radius 0.3 A) gets
    // thinner on screen the larger the model: zoomed far out, a loop would be
    // mostly outline, and disordered loops would look as heavy as helices.
    // So the outline is kept to a fifth of the coil's width on screen, the
    // full width for small models, fading for large or extended ones.
    const coilPx = 2 * 0.3 * div.querySelector('canvas').width / width;
    result.outline = Math.min(outline, 0.2 * coilPx);
    result.width = width;
    setOutline(result.outline);
    for (const scheme of schemes) {
      polymer.colorBy(colorOp(scheme));
      const shot = await capture();
      result.images[scheme] = {
        image: finish(shot, size),
        // the same picture, scaled down
        thumb: thumb > 0 && thumbStyle === 'cartoon' ? finish(shot, thumb) : null,
      };
    }

    // tube thumbnails: at 64 px and below the cartoon's thin coils and the
    // ligands get lost, a plain tube about 2 thumbnail pixels thick doesn't
    if (thumb > 0 && thumbStyle === 'tube' && schemes.length) {
      viewer.hide('*');
      const radius = Math.max(1.0, (width / thumb) * 1.1);
      const tube = viewer.tube('thumb', structure, { color: byEntity, radius,
                                                         showRelated });
      for (const scheme of schemes) {
        tube.colorBy(colorOp(scheme));
        result.images[scheme].thumb = finish(await capture(), thumb);
      }
    }
    return result;
  };
}

// ---- main --------------------------------------------------------------------

// a model counts as rendered when one scheme's files are all there: they're
// all written together once it's done, and a model without pLDDT never gets
// the plddt ones
function rendered(opts, id) {
  return opts.colors.some((scheme) => {
    const paths = [join(opts.out, `${id}_${scheme}.png`)];
    if (opts.thumb > 0) paths.push(join(opts.out, `${id}_${scheme}_${opts.thumb}.png`));
    return paths.every((p) => existsSync(p));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.inputs.length === 0) fail('no input files (see --help)');
  if (!existsSync(PV)) {
    fail(`${PV} is missing: in the pv checkout, run npm run build (or npm run pack:render-images)`);
  }
  let files = collect(opts.inputs);
  if (opts.shard) {
    const [k, n] = opts.shard;
    files = files.filter((_, i) => i % n === k);
  }
  if (opts.skipExisting) {
    files = files.filter((f) => !rendered(opts, modelId(f)));
  }
  mkdirSync(opts.out, { recursive: true });
  const shard = opts.shard ? ` (shard ${opts.shard[0]}/${opts.shard[1]})` : '';
  console.log(`render-images: ${files.length} models${shard}, ${opts.jobs} in parallel`);
  if (files.length === 0) return;

  const args = opts.gpu ? ['--ignore-gpu-blocklist', '--enable-gpu']
                        : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const browser = await chromium.launch({ args });
  const started = Date.now();
  let failed = 0;
  let next = 0;

  async function worker() {
    const page = await browser.newPage({ viewport: { width: opts.size, height: opts.size } });
    page.on('pageerror', (e) => console.error(`  page error: ${e.message}`));
    await page.setContent('<!doctype html><body style="margin:0"><div id="viewer"></div></body>');
    await page.addScriptTag({ path: PV });
    await page.evaluate(setupPage, { size: opts.size, background: opts.background });
    while (next < files.length) {
      const file = files[next++];
      const id = modelId(file);
      const t = Date.now();
      try {
        let data = readFileSync(file);
        if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data);
        const text = data.toString('utf8');
        const qa = opts.colors.includes('plddt') ? qaPlddt(text) : null;
        // an experimental structure's B-factors are never pLDDT
        const experimental = /^_exptl\.method[ \t]/m.test(text) ||
                             /^_exptl\.method[ \t]*$/m.test(text);
        const r = await page.evaluate(([text, qa, o]) => window.renderModel(text, qa, o),
                                      [text, qa, { colors: opts.colors, size: opts.size,
                                                   thumb: opts.thumb,
                                                   plddtFromBfactor: opts.plddtFromBfactor,
                                                   experimental,
                                                   assembly: opts.assembly, thumbStyle: opts.thumbStyle,
                                                   outline: opts.outline,
                                                   palette: opts.palette,
                                                   dssp: opts.dssp }]);
        for (const [scheme, { image, thumb }] of Object.entries(r.images)) {
          writeFileSync(join(opts.out, `${id}_${scheme}.png`), Buffer.from(image.split(',')[1], 'base64'));
          if (thumb) {
            writeFileSync(join(opts.out, `${id}_${scheme}_${opts.thumb}.png`),
                          Buffer.from(thumb.split(',')[1], 'base64'));
          }
        }
        const notes = r.notes.length ? `  (${r.notes.join('; ')})` : '';
        const shown = r.assembly === 'asym' ? 'asym unit' : `assembly ${r.assembly}`;
        console.log(`${id}  ${r.atoms} atoms  ${shown}  ${Math.round(r.width)} A wide, ` +
                    `outline ${r.outline.toFixed(2)}  ${Date.now() - t} ms${notes}`);
      } catch (e) {
        failed += 1;
        console.error(`${id}  FAILED: ${e.message.split('\n')[0]}`);
      }
    }
    await page.close();
  }

  await Promise.all(Array.from({ length: Math.min(opts.jobs, files.length) }, worker));
  await browser.close();
  const s = (Date.now() - started) / 1000;
  console.log(`render-images: ${files.length - failed} done, ${failed} failed, ${s.toFixed(1)} s ` +
              `(${(files.length / s).toFixed(1)} models/s)`);
  if (failed) process.exitCode = 1;
}

main();
