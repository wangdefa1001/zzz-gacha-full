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


def compute_revision(files):
    rows = []
    for rel in sorted(files):
        e = files[rel]
        rows.append(rel + chr(0) + str(e['size']) + chr(0) + e['sha256'])
    return hashlib.sha256((chr(10).join(rows)).encode('utf-8')).hexdigest()


def collect_files(out):
    out = Path(out)
    files = {}
    for p in sorted(out.rglob('*')):
        if not p.is_file() or p == out / 'manifest.json':
            continue
        rel = str(p.relative_to(out)).replace(chr(92), '/')
        data = p.read_bytes()
        files[rel] = {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    return files


def inspect_out(out):
    """Collect the flat assets directory into a schema 2 manifest (no game version)."""
    out = Path(out)
    required_json = ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']
    for rel in required_json:
        p = out / rel
        if not p.is_file() or p.stat().st_size <= 0:
            raise ValueError('missing required JSON: ' + rel)
    chars = json.loads((out / 'character.json').read_text(encoding='utf-8'))
    weapons = json.loads((out / 'weapon.json').read_text(encoding='utf-8'))
    if not chars or not weapons:
        raise ValueError('base tables are empty')
    for cid in chars:
        rel = 'zh/character/' + str(cid) + '.json'
        if not (out / rel).is_file():
            raise ValueError('missing character: ' + str(cid))
        required_json.append(rel)
    for wid in weapons:
        rel = 'zh/weapon/' + str(wid) + '.json'
        if not (out / rel).is_file():
            raise ValueError('missing weapon: ' + str(wid))
        required_json.append(rel)
    ui = out / 'ui'
    required_ui = ['ui/' + p.name for p in ui.iterdir() if p.is_file() and p.suffix == '.webp' and p.stat().st_size > 0]
    presentation = [str(p.relative_to(out)).replace(chr(92), '/') for p in (out / 'presentation').rglob('*.webp') if p.stat().st_size > 0]
    if not presentation:
        raise ValueError('no presentation images')
    required_json, required_ui, presentation = sorted(set(required_json)), sorted(set(required_ui)), sorted(presentation)
    for rel in required_json + required_ui + presentation:
        if not (out / rel).is_file() or (out / rel).stat().st_size <= 0:
            raise ValueError('missing/empty manifest entry: ' + rel)
    files = collect_files(out)
    for rel in required_json + required_ui + presentation:
        if rel not in files:
            raise ValueError('manifest missing file: ' + rel)
    manifest = {'schema': 2, 'revision': compute_revision(files), 'files': files, 'requiredJson': required_json, 'requiredUi': required_ui, 'presentation': presentation}
    body = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
    (out / 'manifest.json').write_bytes(body)
    return manifest


def validate_manifest_files(manifest, out):
    for rel, ent in manifest['files'].items():
        target = Path(out) / rel
        if not target.is_file() or target.stat().st_size != ent['size'] or hashlib.sha256(target.read_bytes()).hexdigest() != ent['sha256']:
            raise ValueError('snapshot file hash mismatch: ' + rel)
    return True
