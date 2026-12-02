#!/bin/bash
# Renders images for a bulk deposition with pv on a Slurm cluster, as a job
# array: each task renders its share (every N-th file of the sorted inputs,
# picked by render-images.mjs from SLURM_ARRAY_TASK_ID/COUNT), with as many
# models in parallel as it has CPUs. CPU-only (SwiftShader), no GPU needed.
# Submit it from the render-images folder (see README.md for the setup):
#
#   sbatch --array=0-19 render-images.sbatch /path/to/models /path/to/images
#
# Resubmitting renders only what's missing (--skip-existing), so failed or
# timed-out tasks can just be run again.
#SBATCH --job-name=pv-images
#SBATCH --cpus-per-task=4
#SBATCH --mem=8G
#SBATCH --time=02:00:00
#SBATCH --output=pv-images-%A_%a.log

set -euo pipefail
models=${1:?usage: sbatch --array=0-N render-images.sbatch MODELS_DIR OUT_DIR}
out=${2:?usage: sbatch --array=0-N render-images.sbatch MODELS_DIR OUT_DIR}

cd "${SLURM_SUBMIT_DIR}"
node render-images.mjs --out "$out" --skip-existing "$models"
