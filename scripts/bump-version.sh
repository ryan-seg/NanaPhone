#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <new-version> (e.g. 2.9.36)" >&2
  exit 1
fi

NEW_VER="$1"
if ! [[ "$NEW_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Error: version must match X.Y.Z (got '$NEW_VER')" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

OLD_VER="$(node -e "const fs=require('fs');const s=fs.readFileSync('nana-core.js','utf8');const m=s.match(/export\\s+const\\s+APP_VERSION\\s*=\\s*[\"']([^\"']+)[\"']/);if(!m)process.exit(1);console.log(m[1]);")"

if [[ "$OLD_VER" == "$NEW_VER" ]]; then
  echo "Already at version $NEW_VER"
  node scripts/check-repo.mjs
  exit 0
fi

FILES=(index.html styles.css)
for f in *.js; do
  [[ "$f" == "sw.js" ]] && continue
  [[ -f "$f" ]] && FILES+=("$f")
done

OLD_VER="$OLD_VER" NEW_VER="$NEW_VER" node -e "
const fs = require('fs');
const oldVer = process.env.OLD_VER;
const newVer = process.env.NEW_VER;
const re = new RegExp(oldVer.replace(/\\./g, '\\\\.'), 'g');
for (const file of process.argv.slice(1)) {
  const src = fs.readFileSync(file, 'utf8');
  const next = src.replace(re, newVer);
  if (next !== src) fs.writeFileSync(file, next, 'utf8');
}
" "${FILES[@]}"

node scripts/check-repo.mjs
