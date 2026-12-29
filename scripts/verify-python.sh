#!/usr/bin/env bash
set -euo pipefail

PYTHON_RUNNER="${NVC_PYTHON:-python3}"
if [[ -z "${NVC_PYTHON:-}" && -x ml-workers/venv/bin/python3 ]]; then
  PYTHON_RUNNER=ml-workers/venv/bin/python3
fi
"$PYTHON_RUNNER" -B -m unittest \
  ml-workers/test_model_assets.py \
  ml-workers/test_worker_validation.py \
  ml-workers/test_worker_operations.py \
  ml-workers/test_trocr_confidence.py
