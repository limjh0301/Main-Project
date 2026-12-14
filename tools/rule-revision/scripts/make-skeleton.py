"""python-hwpx(Apache-2.0)의 Skeleton.hwpx에서 빈 HWPX 문서 틀을 뽑아 src/skeleton.js로 만든다.
사용: python3 scripts/make-skeleton.py <Skeleton.hwpx>
"""
import json, sys, zipfile, pathlib
z = zipfile.ZipFile(sys.argv[1])
keep = ['mimetype', 'version.xml', 'Preview/PrvText.txt', 'META-INF/container.xml', 'META-INF/manifest.xml',
        'META-INF/container.rdf', 'Contents/content.hpf', 'Contents/header.xml',
        'Contents/section0.xml', 'settings.xml']
parts = {}
for n in keep:
    s = z.read(n).decode('utf-8')
    if n == 'Contents/content.hpf':
        s = s.replace('synthetic-fixture-author', '')
    parts[n] = s
out = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'skeleton.js'
out.write_text(
    '// 자동 생성 파일: scripts/make-skeleton.py\n'
    '// 출처: python-hwpx 7.3.1 hwpx/data/Skeleton.hwpx (Apache-2.0, Copyright 2025-2026 airmang)\n'
    'export const SKELETON = ' + json.dumps(parts, ensure_ascii=False, indent=0) + ';\n',
    encoding='utf-8')
print(out, sum(len(v) for v in parts.values()))
