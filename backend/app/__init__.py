"""TrustWeave backend package."""

import os

# numpy's bundled OpenBLAS reserves a work buffer per CPU thread when numpy is first imported: about 0.47 GB of
# commit memory on this 16-thread laptop, in every Python process, even though the app does no large matrix maths
# (models run in ONNX Runtime and PyTorch, which have their own thread pools). One thread commits about 0.02 GB.
# The BLAS calls the app makes (32x32 DCT, small correlations) give bit-identical results either way. Set before
# numpy loads; an explicit environment value still wins.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
