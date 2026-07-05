#!/usr/bin/env bash
# Start the realtime img2img server with TensorRT acceleration.
# Handles the venv + HF cache + the LD_LIBRARY_PATH juggling TensorRT 9.0.1 needs.
# Usage:  ./run_server.sh [--strength 0.65] [--accel tensorrt|xformers|none] [--benchmark]
set -e
cd "$(dirname "$0")"

export HF_HOME="$HOME/sd-hf-cache"
_V="$PWD/.venv/lib/python3.10/site-packages"
export LD_LIBRARY_PATH="$PWD/trt_libpath:$_V/tensorrt_libs:$_V/torch/lib:$_V/nvidia/cudnn/lib:$_V/nvidia/cuda_runtime/lib:${LD_LIBRARY_PATH:-}"

exec .venv/bin/python server.py --model stabilityai/sd-turbo --accel tensorrt "$@"
