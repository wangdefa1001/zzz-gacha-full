#!/usr/bin/env python3
"""按 Nanoka manifest 的最新版本构建图鉴资源包（assets 分支用）。

只下载图鉴实际需要的 JSON 与 UI webp，Boss 精灵图裁首帧缩到 156x156，
最终打成一个 tar.gz 供插件经国内代理一次下载。
"""
import argparse
import hashlib
import tempfile
import io
import json
import os
import re
import sys
import tarfile
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

MANIFEST = 'https://static.nanoka.cc/manifest.json'
ZZZ_BASE = 'https://static.nanoka.cc/zzz'
UI_BASE = 'https://static.nanoka.cc/assets/zzz'
UA = {'User-Agent': 'Mozilla/5.0'}

# 图鉴模板固定会用到的属性/技能/排行图标（不一定出现在 JSON 字段里）
STATIC_ICONS = [
    'IconAttack', 'IconBreakStun', 'IconCrit', 'IconCritDam', 'IconDef',
    'IconDungeonBuffEther', 'IconElementAbnormalPower', 'IconElementMystery',
    'IconFire', 'IconHpMax', 'IconIce', 'IconPenRatio', 'IconPhysDmg',
    'IconSpRecover', 'IconThunder', 'IconWind', 'IconFrost', 'IconAuricInk',
    'IconHonedEdge', 'IconGenesisFlare', 'IconFund',
    'Icon_CoreSkill', 'Icon_Evade', 'Icon_Normal', 'Icon_Switch', 'Icon_UltimateReady',
    'Icon_SpecialReady', 'Icon_QTE', 'IconRoleSkillKeySpecialV2',
]
RANKS = ['Armorer', 'Buff', 'Damage', 'Ruin', 'Shield', 'Stun', 'Support']
BOSS_RE = re.compile(r'^Ex(Small|Big)Boss\d+$')
# 只认 Nanoka 实际图标命名，避免把 _Name / _Desc 等文本键当成 webp 下载
ICON_NAME_RE = re.compile(
    r'^(IconRole\d+(?:_\d+)?|IconRoleCircle\d+(?:_\d+)?|'
    r'Weapon_[SAB]_[A-Za-z0-9_]+|WeaponRank[A-Za-z]+\d+|'
    r'AvatarRank[A-Za-z]+\d+|Suit[A-Za-z&]+|'
    r'Ex(Small|Big)Boss\d+)$'
)


def fetch(url, retries=2, timeout=30):
    last = None
    for i in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                if r.status != 200:
                    raise RuntimeError(f'HTTP {r.status}')
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last = e
        except Exception as e:
            last = e
        if i < retries:
            import time
            time.sleep(0.6 * (i + 1))
    print(f'  ! 下载失败 {url}: {last}', file=sys.stderr)
    return None


def fetch_json(url, retries=2):
    raw = fetch(url, retries=retries)
    if not raw:
        return None
    try:
        return json.loads(raw.decode('utf-8'))
    except Exception:
        return None


def collect_icon_names(datas):
    """从全部 JSON 收集 icon 类字段与常见图标名"""
    names = set(STATIC_ICONS)
    for r in range(1, 81):
        names.add(f'IconRole{r:02d}')
        names.add(f'IconRoleCircle{r:02d}')
    for prefix in ('AvatarRank', 'WeaponRank'):
        for rank in RANKS:
            for n in range(1, 4):
                names.add(f'{prefix}{rank}{n:02d}')
    for i in range(1, 41):
        names.add(f'ExSmallBoss{i:03d}')
    for i in range(1, 31):
        names.add(f'ExBigBoss{i:03d}')

    def walk(node, key=''):
        if isinstance(node, str):
            base = node.split('/')[-1].split('?')[0]
            base = re.sub(r'\.(png|webp)$', '', base, flags=re.I)
            if ICON_NAME_RE.match(base):
                names.add(base)
        elif isinstance(node, dict):
            for k, v in node.items():
                walk(v, k)
        elif isinstance(node, list):
            for v in node:
                walk(v, key)

    for d in datas:
        walk(d)
    # 皮肤变体：IconRoleXX_01 -> IconRoleCircleXX_01
    for n in list(names):
        if n.startswith('IconRole') and not n.startswith('IconRoleCircle'):
            suffix = n[len('IconRole'):]
            if re.match(r'^\d+(?:_\d+)?$', suffix):
                names.add('IconRoleCircle' + suffix)
    names = sorted(n for n in names if re.match(r'^[A-Za-z0-9_\-&]+$', n))
    return names


def optimize_icon(data, is_boss=False):
    """Boss 精灵图裁首帧；大图缩放到 800px 内有损压缩，小图标原样返回"""
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    im.seek(0)
    if is_boss:
        # 2048x2048 的 8x8 精灵图，首格 256x256 -> 156x156
        if im.width >= 256 and im.height >= 256:
            im = im.crop((0, 0, 256, 256))
        im = im.convert('RGBA').resize((156, 156), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format='WEBP', quality=85, method=6)
        return buf.getvalue()
    if im.width <= 400 and im.height <= 400:
        return data
    scale = min(1.0, 800 / max(im.width, im.height))
    im = im.convert('RGBA').resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='WEBP', quality=78, method=6)
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--current-version', default='')
    ap.add_argument('--out', default='dist')
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()

    manifest = fetch_json(MANIFEST, retries=3)
    if not manifest or not manifest.get('zzz', {}).get('latest'):
        raise SystemExit('无法获取 Nanoka manifest')
    ver = manifest['zzz']['latest']
    if not args.force and ver == args.current_version:
        print(json.dumps({'changed': False, 'version': ver}, ensure_ascii=False))
        return
    print(f'构建 Nanoka 图鉴资源包：{ver}（当前 {args.current_version or "无"}）')

    out = Path(args.out)
    # A reused output directory may hold old icons/presentation files that are not in this run.
    # Build in a clean sibling staging directory, then swap it only after packaging succeeds.
    import shutil
    parent = out.resolve().parent
    parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='.nanoka-build-', dir=parent))
    vdir = stage / ver
    uidir = stage / 'ui'
    vdir.mkdir(parents=True, exist_ok=True)
    uidir.mkdir(parents=True, exist_ok=True)

    zzz = f'{ZZZ_BASE}/{ver}/'
    base_json = ['character.json', 'weapon.json', 'equipment.json', 'zh/item.json']
    json_rels = list(base_json)

    def dl_json(rel):
        data = fetch_json(zzz + rel, retries=2)
        if data is None:
            raise RuntimeError(f'JSON 下载或解析失败: {rel}')
        return rel, data

    with ThreadPoolExecutor(max_workers=10) as ex:
        fs = [ex.submit(dl_json, rel) for rel in base_json]
        results = {}
        try:
            for f in fs:
                rel, data = f.result()
                results[rel] = data
        finally:
            for f in fs:
                f.cancel()
    chars = results['character.json']
    weapons = results['weapon.json']
    if not isinstance(chars, dict) or not isinstance(weapons, dict) or not chars or not weapons:
        raise SystemExit('基础表缺失或格式异常，构建中止')

    for cid in chars:
        json_rels.append(f'zh/character/{cid}.json')
    for wid in weapons:
        json_rels.append(f'zh/weapon/{wid}.json')
    # 新角色 ID 的图标名（如 1671 -> IconRole1671）
    if not isinstance(results.get('character.json'), dict) or not isinstance(results.get('weapon.json'), dict):
        raise SystemExit('基础表格式异常，构建中止')
    icon_names = set(collect_icon_names(results.values()))
    for cid in chars:
        icon_names.add(f'IconRole{cid}')
        icon_names.add(f'IconRoleCircle{cid}')

    datas = []
    def save_json(rel, data):
        if data is None:
            raise RuntimeError(f'必需 JSON 缺失: {rel}')
        datas.append(data)
        target = vdir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')

    for rel, data in results.items():
        save_json(rel, data)
    with ThreadPoolExecutor(max_workers=12) as ex:
        futs = {ex.submit(dl_json, rel): rel for rel in json_rels if rel not in results}
        for fut in as_completed(futs):
            rel = futs[fut]
            try:
                _, data = fut.result()
            except Exception as e:
                raise SystemExit(f'JSON 下载失败 {rel}，构建中止: {e}')
            save_json(rel, data)

    if not (vdir / 'character.json').exists() or (vdir / 'character.json').stat().st_size < 50000:
        raise SystemExit('character.json 缺失或过小，构建中止')

    # 基础职业/属性图标缺了会让所有图鉴缺块；个别角色头像、皮肤和旧 Boss 在官方源中可能未提供，保留占位。
    required_names = set(STATIC_ICONS)
    icon_names = sorted(set(collect_icon_names(datas)) | icon_names)
    print(f'JSON {len(json_rels)} 个，图标候选 {len(icon_names)} 个')

    def dl_icon(name):
        raw = fetch(f'{UI_BASE}/{name}.webp', retries=1, timeout=25)
        if not raw or len(raw) < 200:
            return name, None
        is_boss = bool(BOSS_RE.match(name))
        try:
            return (name + '__f1' if is_boss else name), optimize_icon(raw, is_boss)
        except Exception as e:
            print(f'  ! 图标处理失败 {name}: {e}', file=sys.stderr)
            return name, None

    ok, skip = 0, 0
    failed_names = set()
    with ThreadPoolExecutor(max_workers=16) as ex:
        for name, raw in ex.map(dl_icon, icon_names):
            if raw is None:
                skip += 1
                failed_names.add(name)
                continue
            (uidir / f'{name}.webp').write_bytes(raw)
            ok += 1
    print(f'图标落地 {ok} 个，跳过 {skip} 个')
    required_missing = sorted(n for n in required_names if n not in set(icon_names) - failed_names)
    if required_missing:
        raise SystemExit('必要图标缺失，构建中止: ' + ', '.join(required_missing[:12]))
    if ok < 100:
        raise SystemExit('图标数量异常，构建中止')

    report = {'changed': True, 'version': ver, 'jsonCount': len(json_rels), 'uiCount': ok, 'uiSkipped': skip, 'missingOptionalIcons': sorted(failed_names), 'warnings': []}
    from nanoka_presentation import build_presentation, inspect_out, package_manifest, validate_manifest_files
    presentation = build_presentation(icon_names, stage, report)
    manifest = inspect_out(stage)
    file_name = f'nanoka-{ver}.tar.gz'
    tar_path = stage / file_name
    with tarfile.open(tar_path, 'w:gz', compresslevel=6) as tf:
        for rel in [ver, 'ui', 'presentation', 'manifest.json']:
            tf.add(stage / rel, arcname=rel, recursive=True)
    size = tar_path.stat().st_size
    meta = {'version': ver, 'file': file_name, 'size': size, 'sha256': hashlib.sha256(tar_path.read_bytes()).hexdigest()}
    (stage / 'version.json').write_text(json.dumps(meta, ensure_ascii=False), encoding='utf-8')
    report.update({'size': size, 'sha256': meta['sha256'], 'presentationCount': len(presentation), 'manifestFiles': len(manifest['presentation']) + len(manifest['requiredJson']) + len(manifest['requiredUi'])});
    # Atomic publish to the requested output; failure before this point never replaces a previous build.
    if out.exists():
        retire = parent / ('.nanoka-retire-' + str(os.getpid()))
        out.rename(retire)
        try:
            stage.rename(out)
        except Exception:
            retire.rename(out)
            raise
        shutil.rmtree(retire)
    else:
        stage.rename(out)
    print(json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
