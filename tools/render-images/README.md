# render-images

Renders still images of mmCIF / ModelCIF models with pv, e.g. for bulk
depositions. For each model and colour scheme it writes a 512 px image and a
128 px thumbnail (the image scaled down), as PNGs with a transparent
background:

```
<id>_entity.png   <id>_entity_128.png
<id>_plddt.png    <id>_plddt_128.png     (only for models with pLDDT)
```

What it does with each model:

- Shows biological assembly 1, or the deposited coordinates when the file
  has no assembly (as models usually don't).
- Turns it to its principal axes (longest across) and fits what's drawn
  tightly into the frame.
- Takes helices and strands from the file, or computes them with pv's DSSP
  when the file has none.
- Colours entities with pv's palette (Okabe–Ito), and pLDDT in the usual four
  bands. pLDDT comes from the ModelCIF QA categories (`ma_qa_metric_local`),
  or from the B-factor column (as AlphaFold 3 writes it) when the file
  declares no experimental method and the values look like pLDDT.
  Experimental structures get no pLDDT image.
- Draws pv's outline, thinner for large models so that long disordered loops
  stay light.
- Shows ligands as sticks, DNA/RNA bases as filled rings on the backbone and
  glycans as 3D-SNFG symbols, as the viewer shows them by default.

The log line of each model says which of these applied. `--thumb-style tube`
draws bold tube thumbnails instead, for very small sizes (64 px and below).

## Setup

You need Node 18 or newer. A GPU or a display is not needed: rendering runs on
the CPU in a headless Chromium.

```
npm install            # playwright-core only
npm run setup          # downloads headless Chromium (~100 MB) to ~/.cache/ms-playwright
```

Chromium needs a few system libraries (libnss3, libgbm1, libasound2, ...).
Desktop Ubuntu has them. On a minimal node, `sudo npm run setup-deps`
installs them. Without root, run inside Playwright's container image instead,
for example
`apptainer exec docker://mcr.microsoft.com/playwright:v1.63.0-noble node render-images.mjs ...`.

## Use

```
node render-images.mjs -o images models/              # directories, files, or --list paths.txt
node render-images.mjs --help                         # all options (size, colours, jobs, ...)
```

On Slurm, as a job array (run from this folder):

```
sbatch --array=0-19 render-images.sbatch /path/to/models /path/to/images
```

Each array task renders its share of the inputs, with `--cpus-per-task`
models in parallel. If you resubmit the same command, only the missing models
are rendered.

## Making this folder

In the pv checkout, `npm run pack:render-images` builds pv and writes this
folder, with `pv.iife.js` included, to `dist-render-images/`.
