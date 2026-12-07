"""Detail pyramid tiles (`{x}-{y}.h16.gz`, detail manifest version 2).

A tile is a (segments+1)² grid of Int16 heights in units of the manifest's
`heightStep`, stored as its 2D difference (each sample minus left + up −
upper-left, wrapping in 16 bits) and gzipped. Decoding is a 2D running sum;
console/src/scene/heightTiles.ts mirrors it. A nonzero height never rounds to
0, so the sea/land sign and zero-as-no-data both survive.
"""
import gzip

import numpy as np

SUFFIX = '.h16.gz'


def encode(tile, step):
    tile = np.asarray(tile, dtype=np.float64)
    q = np.rint(tile / step)
    q = np.where((tile != 0) & (q == 0), np.sign(tile), q)
    if q.min() < -32768 or q.max() > 32767:
        raise ValueError(f'Heights exceed the Int16 range at a {step} m step')
    q = q.astype(np.int64)
    residual = np.diff(np.diff(q, axis=0, prepend=0), axis=1, prepend=0)
    return gzip.compress(residual.astype('<i2').tobytes(), 9, mtime=0)


def decode(data, side, step):
    residual = np.frombuffer(gzip.decompress(data), dtype='<i2')
    if residual.size != side * side:
        raise ValueError('Invalid detail tile size')
    q = np.cumsum(np.cumsum(residual.reshape(side, side).astype(np.int64), 0), 1).astype(np.int16)
    return (q * float(step)).astype(np.float32)


def read(path, manifest):
    return decode(path.read_bytes(), manifest['segments'] + 1, manifest['heightStep'])


if __name__ == '__main__':
    # Self-check: round trip within half a step, signs and zero kept, wrapping residuals exact.
    rng = np.random.default_rng(1)
    tile = rng.uniform(-398, 941, (129, 129)).astype(np.float32)
    tile[0, :5] = [0, 0.01, -0.01, 941, -398]
    tile[5, 5:7] = [1600, -1600]  # large neighbour jumps force residual wrapping
    out = decode(encode(tile, 0.05), 129, 0.05)
    # Half a step, or one step for tiny heights kept off zero.
    assert (np.abs(out - tile) <= np.where(np.abs(tile) < 0.025, 0.05, 0.025) + 1e-3).all()
    assert out[0, 0] == 0 and out[0, 1] > 0 and out[0, 2] < 0
    try:
        encode(np.full((3, 3), 2000.0), 0.05)
        raise AssertionError('overflow not rejected')
    except ValueError:
        pass
    print('height_tiles ok')
