# render-images

Renders still images of mmCIF / ModelCIF models with pv, e.g. for bulk
depositions. For each model and colour scheme it writes one image and one
thumbnail:

```
<id>_entity.png   <id>_entity_128.png
<id>_plddt.png    <id>_plddt_128.png     (only for models with local pLDDT)
```

Each model is turned to its principal axes (longest horizontal) and fitted to
the frame. pLDDT is read from the ModelCIF QA categories (`ma_qa_metric_local`)
and coloured in the usual four bands. A thumbnail is the image scaled down;
for very small thumbnails (64 px and below), `--thumb-style tube` draws a bold
tube instead, which stays legible where the cartoon's thin loops get lost.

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
