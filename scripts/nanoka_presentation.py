import hashlib
import json
import re
from pathlib import Path

from PIL import Image


def _resize(im, limit):
    if max(im.size) <= limit:
        return im
    scale = limit / max(im.size)
    return im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.Resampling.LANCZOS)


def build_presentation(icons, out, report):
    pdir = out / 'presentation'
    for sub in ('character', 'weapon', 'element'):
        (pdir / sub).mkdir(parents=True, exist_ok=True)
    made, warnings = [], []
    for stem in sorted(icons):
        raw = out / 'ui' / (stem + '.webp')
        if not raw.exists():
            continue
        try:
            with Image.open(raw) as src:
                src.seek(0)
                im = src.convert('RGBA')
            if stem.startswith('Weapon_'):
                target = pdir / 'weapon' / (stem + '.webp')
                _resize(im, 380).save(target, format='WEBP', quality=78, method=4)
            elif re.fullmatch(r'IconRole\d+(?:_\d+)?', stem):
                target = pdir / 'character' / (stem + '.webp')
                # Keep aspect ratio and never enlarge; padding made small originals larger.
                im.thumbnail((420, 320), Image.Resampling.LANCZOS)
                im.save(target, format='WEBP', quality=78, method=4)
            elif stem.startswith(('IconPhysical', 'IconFire', 'IconIce', 'IconThunder', 'IconEther', 'IconWind', 'IconFrost', 'IconAuricInk', 'IconHonedEdge', 'IconGenesisFlare', 'IconMystery', 'IconElement')):
                target = pdir / 'element' / (stem + '.webp')
                _resize(im, 96).save(target, format='WEBP', quality=80, method=4)
            else:
                continue
            made.append(str(target.relative_to(out)).replace(chr(92), '/'))
        except Exception as e:
            warnings.append({'kind': 'presentation', 'name': stem, 'error': str(e)[:160]})
    report['presentationCount'] = len(made)
    report['warnings'].extend(warnings)
    return made


def inspect_out(out):
    versions = [p.name for p in out.iterdir() if p.is_dir() and p.name not in ('ui', 'presentation') and (p / 'character.json').exists()]
    if len(versions) != 1:
        raise ValueError('snapshot version directory is not unique')
    ver = versions[0]
    vdir, ui = out / ver, out / 'ui'
    required_json = [ver + '/' + rel for rel in ('character.json', 'weapon.json', 'equipment.json', 'zh/item.json')]
    for rel in required_json:
        p = out / rel
        if not p.is_file() or p.stat().st_size <= 0:
            raise ValueError('missing required JSON: ' + rel)
    chars = json.loads((vdir / 'character.json').read_text(encoding='utf-8'))
    weapons = json.loads((vdir / 'weapon.json').read_text(encoding='utf-8'))
    if not chars or not weapons:
        raise ValueError('base tables are empty')
    for cid in chars:
        rel = ver + '/zh/character/' + str(cid) + '.json'
        if not (out / rel).is_file():
            raise ValueError('missing character: ' + str(cid))
        required_json.append(rel)
    for wid in weapons:
        rel = ver + '/zh/weapon/' + str(wid) + '.json'
        if not (out / rel).is_file():
            raise ValueError('missing weapon: ' + str(wid))
        required_json.append(rel)
    required_ui = ['ui/' + p.name for p in ui.iterdir() if p.is_file() and p.suffix == '.webp' and p.stat().st_size > 0]
    if 'character.json' not in [p.name for p in vdir.iterdir() if p.is_file()]:
        raise ValueError('missing character.json')
    # Tests may build tiny snapshots; production builder separately enforces the >=100 icon download gate.
    presentation = [str(p.relative_to(out)).replace(chr(92), '/') for p in (out / 'presentation').rglob('*.webp') if p.stat().st_size > 0]
    if not presentation:
        raise ValueError('no presentation images')
    manifest = {'schema': 1, 'version': ver, 'requiredJson': sorted(set(required_json)), 'requiredUi': sorted(required_ui), 'presentation': sorted(presentation)}
    # Every listed file must be non-empty before a manifest is published.
    for rel in required_json + required_ui + presentation:
        if not (out / rel).is_file() or (out / rel).stat().st_size <= 0:
            raise ValueError('missing/empty manifest entry: ' + rel)
    body = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
    (out / 'manifest.json').write_bytes(body)
    return manifest


def package_manifest(manifest, tar_path, out):
    digest = hashlib.sha256(tar_path.read_bytes()).hexdigest()
    files = {str(p.relative_to(out)).replace(chr(92), '/'): hashlib.sha256(p.read_bytes()).hexdigest() for p in out.rglob('*') if p.is_file() and p != tar_path}
    return {'schema': 1, 'version': manifest['version'], 'files': files, 'sha256': digest}

def validate_manifest_files(manifest, out):
    for rel, expected in manifest['files'].items():
        target = out / rel
        if not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest() != expected:
            raise ValueError('snapshot file hash mismatch: ' + rel)
    return True
