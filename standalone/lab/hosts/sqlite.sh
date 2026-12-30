#!/bin/sh
# Build the SQLite object for the V8 hosts from the pinned 3.55.0 amalgamation.
# Backport the two upstream JSON cursor changes until the next SQLite release.
# https://github.com/sqlite/sqlite/commit/7d7f091ddeed8278646a999fd3c3e97cd189031a
set -eu
src="$1/download/sqlite-amalgamation-3550000/sqlite3.c"
out="$2"
verify() {
  if command -v sha256sum >/dev/null; then
    echo "$1  $2" | sha256sum -c - >/dev/null
  else
    echo "$1  $2" | shasum -a 256 -c - >/dev/null
  fi
}
verify d16663a4682aed21b2e595c68d94758b94c1efba655636093cf18f12b4c1df5a "$src"
mkdir -p "$out"
LC_ALL=C awk '
  /^static void jsonEachCursorReset\(/ { reset = 1 }
  /^static int jsonEachFilter\(/ { filter = 1 }
  /^}/ { reset = filter = 0 }
  filter && /^  p->nParent = 0;/ { print "  if( p->path.eErr ) return SQLITE_NOMEM;" }
  { print }
  reset && /^  jsonStringReset\(&p->path\);/ { print "  p->path.eErr = 0;" }
' "$src" > "$out/sqlite3.c"
patched=e701c9c33d6e2edae0aef8cc7e2130ac306fdd2acc35ae03a517f41926a3cae7
verify "$patched" "$out/sqlite3.c"
# Match the compact build flags in standalone/engine/deps.sh.
"$CC" -D_GNU_SOURCE -fPIC -fvisibility=hidden -DNDEBUG -std=c11 -O3 \
  -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_DQS=0 \
  -DSQLITE_DEFAULT_MEMSTATUS=0 -DSQLITE_TEMP_STORE=3 \
  -c "$out/sqlite3.c" -o "$out/sqlite3.o"
echo "$patched"
