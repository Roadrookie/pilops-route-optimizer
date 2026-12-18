#!/usr/bin/env python3
"""Builds the PRO Flight Planner Chrome extension (Manifest V3).
Usage: python3 build.py            -> ext/ (load unpacked) and pro-flight-planner-beta-<version>.zip
       python3 build.py --release  -> store build: name "PRO Flight Planner", no BETA badge, pro-flight-planner-<version>.zip
All sources live in src/ and vendor/; this script only assembles them."""
import json, os, shutil, subprocess, sys, zipfile
from PIL import Image, ImageDraw, ImageFont
HERE = os.path.dirname(os.path.abspath(__file__))
RELEASE = '--release' in sys.argv
if RELEASE:
    VERSION = '1.0.0'          # numeric part Chrome needs
    VERSION_NAME = '1.0.0'     # shown on chrome://extensions
else:
    VERSION = '0.4.0'
    VERSION_NAME = '0.4.0-beta.1'  # beta until the full release is approved
TAG = '<span class="plo-beta-tag">BETA</span>'
# beta: visible "BETA 0.4.0 b1" badge. release: no visible badge; a hidden tag keeps the build number for the problem log
TAG_NEW = ('<span class="plo-beta-tag" style="display:none">v' + VERSION_NAME + '</span>') if RELEASE else ('<span class="plo-beta-tag">BETA ' + VERSION_NAME.replace('-beta.', ' b') + '</span>')
OUT = os.path.join(HERE, 'ext')
shutil.rmtree(OUT, ignore_errors=True)
for d in ('src', 'lib', 'icons'): os.makedirs(os.path.join(OUT, d))

for f in ('planner.js', 'rules.js', 'beta.js', 'gm-shim.js', 'bridge.js', 'background.js', 'mode.css', 'panel-env.js', 'panel-boot.js', 'sidepanel.html', 'sidepanel.css'):
    shutil.copy(os.path.join(HERE, 'src', f), os.path.join(OUT, 'src', f))
body = open(os.path.join(HERE, 'src', 'planner.js'), encoding='utf-8').read()
# show the build number in the panel header so testers can quote it
_pp = os.path.join(OUT, 'src', 'planner.js')
_t = open(_pp, encoding='utf-8').read()
assert TAG in _t
open(_pp, 'w', encoding='utf-8').write(_t.replace(TAG, TAG_NEW))
_sp = os.path.join(OUT, 'src', 'sidepanel.html')
_h = open(_sp, encoding='utf-8').read()
assert TAG in _h
open(_sp, 'w', encoding='utf-8').write(_h.replace(TAG, TAG_NEW))

# The solver runs in a Web Worker. In pilops.com it starts from a blob made from WORKER_SOURCE; extension pages cannot
# start blob workers, so the very same code also ships as a file. Evaluate the template literal exactly as the page would.
a = body.index('const WORKER_SOURCE = `') + len('const WORKER_SOURCE = ')
b = body.index('`;', a) + 1
lit = body[a:b]
assert '${' not in lit and lit.count('`') == 2, 'worker template changed: review extraction'
wsrc = subprocess.run(['node', '-e', 'process.stdout.write(' + lit + ')'], capture_output=True, text=True, check=True).stdout
assert 'self.onmessage' in wsrc
open(os.path.join(OUT, 'src', 'knapsack-worker.js'), 'w', encoding='utf-8').write(wsrc)

LEAFLET = os.path.join(HERE, 'vendor', 'leaflet')
for f in ('leaflet.js', 'leaflet.css'):
    shutil.copy(os.path.join(LEAFLET, f), os.path.join(OUT, 'lib', f))
shutil.copy(os.path.join(LEAFLET, 'LICENSE'), os.path.join(OUT, 'lib', 'LEAFLET-LICENSE'))
for f in ('LICENSE',):
    if os.path.exists(os.path.join(HERE, f)): shutil.copy(os.path.join(HERE, f), os.path.join(OUT, f))

for n in (16, 32, 48, 128):
    _art = os.path.join(HERE, 'src', 'icons', f'icon{n}.png')
    if os.path.exists(_art):  # real artwork wins over the generated placeholder below
        shutil.copy(_art, os.path.join(OUT, 'icons', f'icon{n}.png')); continue
    im = Image.new('RGBA', (n, n), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, n - 1, n - 1], radius=max(2, n // 6), fill='#13223B', outline='#D6B978', width=max(1, n // 24))
    try: font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', int(n * (0.62 if n < 32 else 0.36)))
    except OSError: font = ImageFont.load_default()
    txt = 'P' if n < 32 else 'PRO'
    w = d.textlength(txt, font=font); bb = d.textbbox((0, 0), txt, font=font)
    d.text(((n - w) / 2, (n - (bb[3] - bb[1])) / 2 - bb[1]), txt, fill='#D6B978', font=font)
    im.save(os.path.join(OUT, 'icons', f'icon{n}.png'))

man = {
  'manifest_version': 3,
  'name': 'PRO Flight Planner' if RELEASE else 'PRO Flight Planner Beta',
  'short_name': 'PRO FP' if RELEASE else 'PRO FP Beta',
  'version_name': VERSION_NAME,
  'version': VERSION,
  'description': 'Load optimizer and route planner for Pilops: best cargo and passenger loads, multi-stop routes and maps.',
  'minimum_chrome_version': '116',
  'icons': {str(n): f'icons/icon{n}.png' for n in (16, 32, 48, 128)},
  'action': {'default_title': 'PRO Flight Planner' if RELEASE else 'PRO Flight Planner Beta', 'default_icon': {str(n): f'icons/icon{n}.png' for n in (16, 32)}},
  'background': {'service_worker': 'src/background.js'},
  'permissions': ['sidePanel', 'storage'],
  'side_panel': {'default_path': 'src/sidepanel.html'},
  'host_permissions': ['https://raw.githubusercontent.com/*', 'https://apiv2.pilops.com/*'],
  'content_scripts': [
    {'matches': ['https://pilops.com/*'], 'js': ['src/bridge.js'], 'css': ['src/mode.css'], 'run_at': 'document_start'},
    {'matches': ['https://pilops.com/*'], 'js': ['lib/leaflet.js', 'src/rules.js', 'src/gm-shim.js', 'src/planner.js', 'src/beta.js'],
     'css': ['lib/leaflet.css'], 'run_at': 'document_start', 'world': 'MAIN'},
  ],
}
json.dump(man, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=2)

zp = os.path.join(HERE, f'pro-flight-planner-{VERSION_NAME}.zip' if RELEASE else f'pro-flight-planner-beta-{VERSION_NAME}.zip')
if os.path.exists(zp): os.remove(zp)
with zipfile.ZipFile(zp, 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(OUT):
        for f in files:
            p = os.path.join(root, f); z.write(p, os.path.relpath(p, OUT))
print('built', OUT, zp)
