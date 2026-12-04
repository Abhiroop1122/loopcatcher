#!/bin/bash
# Builds the Chrome Web Store upload: store/dist/loopcatcher-<version>.zip
#   ./pack.sh --firefox   also builds an EXPERIMENTAL, UNTESTED Firefox package (sidebar instead of side panel)
set -euo pipefail
cd "$(dirname "$0")"
EXT="$(cd "../sampler chrome extension" && pwd)"
VER=$(python3 -I -c 'import json,sys; m=json.load(open(sys.argv[1])); print(m["version"])' "$EXT/manifest.json")
# sanity checks: every file the manifest points at exists, no stray dev files
python3 -I - "$EXT" <<'PY'
import json, os, sys
ext = sys.argv[1]
m = json.load(open(os.path.join(ext, 'manifest.json')))
paths = [m['background']['service_worker'], m['side_panel']['default_path'], *m['icons'].values(), *m['action']['default_icon'].values()]
for w in m.get('web_accessible_resources', []): paths += w['resources']
missing = [p for p in paths if not os.path.exists(os.path.join(ext, p))]
if missing: sys.exit('missing files: ' + ', '.join(missing))
assert 'host_permissions' not in m, 'host_permissions should be optional for the store build'
print('manifest ok:', m['name'], m['version'])
PY
mkdir -p dist
OUT="$(pwd)/dist/loopcatcher-$VER.zip"
rm -f "$OUT"
(cd "$EXT" && zip -qr -X "$OUT" . -x '.*' -x '*/.*' -x '*.map' -x 'README.md')
echo "built $OUT ($(du -h "$OUT" | cut -f1))"
unzip -l "$OUT" | tail -1

if [ "${1:-}" = "--firefox" ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  cp -R "$EXT/." "$TMP/"
  python3 -I - "$TMP/manifest.json" <<'PY'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m.pop('side_panel', None); m.pop('minimum_chrome_version', None)
m['permissions'] = [x for x in m['permissions'] if x != 'sidePanel']
m.pop('optional_permissions', None)  # no tabCapture in Firefox
m['background'] = {'scripts': ['background.js']}
m['sidebar_action'] = {'default_panel': 'panel/panel.html', 'default_title': 'Loopcatcher', 'default_icon': m['action']['default_icon']}
m['browser_specific_settings'] = {'gecko': {'id': 'loopcatcher@local', 'strict_min_version': '128.0'}}
json.dump(m, open(p, 'w'), indent=2, ensure_ascii=False)
PY
  FOUT="$(pwd)/dist/loopcatcher-$VER-firefox-UNTESTED.zip"
  rm -f "$FOUT"
  (cd "$TMP" && zip -qr -X "$FOUT" . -x '.*' -x '*/.*' -x 'README.md')
  echo "built $FOUT (untested: Firefox is not installed on this machine)"
fi
