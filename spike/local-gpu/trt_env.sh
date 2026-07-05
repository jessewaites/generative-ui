# source this before running server.py with TensorRT
export HF_HOME=~/sd-hf-cache
_V=~/generative-ui/spike/local-gpu/.venv/lib/python3.10/site-packages
export LD_LIBRARY_PATH="\
$HOME/generative-ui/spike/local-gpu/trt_libpath:\
$_V/tensorrt_libs:\
$_V/torch/lib:\
$_V/nvidia/cudnn/lib:\
$_V/nvidia/cuda_runtime/lib:\
${LD_LIBRARY_PATH}"
