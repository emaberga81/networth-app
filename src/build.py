"""Build the app: src/index.src.html -> docs/index.html (GitHub Pages, no data in it).

Run from anywhere:  python3 src/build.py
Optional: if src/snapshot.json exists (a copy of the feed's data, NEVER committed), it also
writes src/preview.html with that data baked in, for the Claude artifact preview.
"""
import os
here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(here)
src = open(os.path.join(here, 'index.src.html'), encoding='utf-8').read()
pages = src.replace('__BUILD__', 'pages').replace('__SID__', '').replace('__SNAPSHOT__', '{}')
import re
# no account-number-like digit runs (ISINs are fine: letters are glued to them) and no Google file IDs
long_nums = re.findall(r'(?<![A-Za-z0-9_.])\d{8,}(?![0-9])', pages)
assert not long_nums, 'account-like number in the public page: ' + ', '.join(sorted(set(long_nums))[:5])
assert not re.search(r'(?<![A-Za-z0-9_-])1[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])', pages), 'a Google file ID is in the public page'
open(os.path.join(root, 'docs', 'index.html'), 'w', encoding='utf-8').write(pages)
# beta: the same app with the Fjord ledger theme (src/beta.py), at docs/beta/
import importlib.util
spec = importlib.util.spec_from_file_location('beta', os.path.join(here, 'beta.py')); beta = importlib.util.module_from_spec(spec); spec.loader.exec_module(beta)
os.makedirs(os.path.join(root, 'docs', 'beta'), exist_ok=True)
open(os.path.join(root, 'docs', 'beta', 'index.html'), 'w', encoding='utf-8').write(beta.patch(pages))
snap_path = os.path.join(here, 'snapshot.json')
if os.path.exists(snap_path):
    sid = os.environ.get('SHEET_ID', '')
    art = src.replace('__BUILD__', 'artifact').replace('__SID__', sid).replace('__SNAPSHOT__', open(snap_path, encoding='utf-8').read())
    open(os.path.join(here, 'preview.html'), 'w', encoding='utf-8').write(art)
print('built docs/index.html', len(pages), 'bytes')
