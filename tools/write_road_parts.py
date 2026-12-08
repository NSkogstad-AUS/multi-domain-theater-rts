"""Package the offline road graph into bounded-size runtime files."""
import hashlib
import json
from pathlib import Path


def main():
    pack = Path(__file__).resolve().parents[1] / 'content/terrains/taiwan-strait'
    source = pack / 'roads.bin'
    raw = source.read_bytes()
    receipt = json.loads((pack / 'roads.json').read_text())
    if hashlib.sha256(raw).hexdigest() != receipt['sha256']:
        raise ValueError('Road graph checksum failed before packaging')
    size = 32 * 1024 * 1024
    parts = []
    for i, start in enumerate(range(0, len(raw), size)):
        name = f'roads-{i}.bin'
        path = pack / name
        temporary = path.with_suffix('.part')
        temporary.write_bytes(raw[start:start + size])
        temporary.replace(path)
        parts.append(name)
    receipt.pop('file', None)
    receipt['parts'] = parts
    (pack / 'roads.json').write_text(json.dumps(receipt, indent=2) + '\n')
    source.unlink()
    print(f'Packaged {len(raw):,} bytes in {len(parts)} road graph parts')


if __name__ == '__main__':
    main()
