"""Publish a fully verified Nanoka asset package; version.json is replaced last."""
import hashlib, json, os, shutil, tarfile
from pathlib import Path

def sha256(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def main():
    dist, dest = Path('dist'), Path('assets-out')
    meta = json.loads((dist / 'version.json').read_text(encoding='utf-8'))
    package = dist / meta['file']
    assert package.parent.resolve() == dist.resolve(), 'package must reside in dist'
    assert hashlib.sha256(package.read_bytes()).hexdigest() == meta['sha256'], 'package checksum mismatch'
    with tarfile.open(package, 'r:gz') as tf:
        names = set(tf.getnames())
        manifest = json.load(tf.extractfile('manifest.json'))
        assert manifest['version'] == meta['version']
        required = set(manifest['requiredJson'] + manifest['requiredUi'] + manifest['presentation'])
        assert 'manifest.json' in names and 'manifest.json' not in required
        for rel in sorted(required):
            assert rel in names, 'missing from archive: ' + rel
            member = tf.getmember(rel)
            assert member.isfile() and member.size > 0, 'not a non-empty regular file: ' + rel
        for base in [meta['version'] + '/character.json', meta['version'] + '/weapon.json', meta['version'] + '/equipment.json', meta['version'] + '/zh/item.json']:
            assert base in required, 'missing core JSON from manifest: ' + base
    dest.mkdir(exist_ok=True, parents=True)
    # Stage beside the destination so os.replace is atomic on the assets branch worktree.
    staged = dest / (package.name + '.uploading')
    shutil.copyfile(package, staged)
    assert sha256(staged) == meta['sha256'], 'staged copy checksum mismatch'
    os.replace(staged, dest / package.name)
    # Publish version.json last; clients resolve the complete package behind it.
    tmp = dest / 'version.json.tmp'
    tmp.write_bytes((dist / 'version.json').read_bytes())
    os.replace(tmp, dest / 'version.json')

if __name__ == '__main__':
    main()
