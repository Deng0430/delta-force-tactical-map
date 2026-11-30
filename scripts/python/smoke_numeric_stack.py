"""Exercise the selected numeric/image libraries on synthetic in-memory inputs only."""
import json
import sys
import numpy as np
import scipy
from scipy.spatial import cKDTree
from numba import njit
import cv2
from PIL import Image
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from shapely.geometry import box
import capstone
import texture2ddecoder
import pycolmap

assert np.allclose(np.linalg.solve([[2.0, 0.0], [0.0, 4.0]], [2.0, 4.0]), [1.0, 1.0])
assert cKDTree([[0., 0.], [1., 1.]]).query([0., 0.])[0] == 0.
compiled = njit(lambda value: value + 1)
assert compiled(4) == 5
assert cv2.cvtColor(np.zeros((2, 2, 3), dtype=np.uint8), cv2.COLOR_BGR2GRAY).shape == (2, 2)
assert Image.new('RGBA', (2, 2)).size == (2, 2)
figure = plt.figure(figsize=(1, 1))
figure.canvas.draw()
plt.close(figure)
assert box(0, 0, 1, 1).area == 1
decoder = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
assert next(decoder.disasm(b'\x90', 0)).mnemonic == 'nop'
assert len(texture2ddecoder.decode_bc1(b'\0' * 8, 4, 4)) == 64
assert np.isfinite(pycolmap.Rigid3d().matrix()).all()
print(json.dumps({'python': sys.executable, 'numpy': np.__version__, 'scipy': scipy.__version__, 'opencv': cv2.__version__, 'syntheticChecks': 10, 'resourceOrUserDataModified': False}))
