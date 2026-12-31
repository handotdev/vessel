#!/bin/sh
# Build the SQLite object for the V8 hosts from the pinned 3.55.0 amalgamation.
# Backport the upstream fixes for expression depth, defensive mode and JSON.
# Preserve 3.55.0's nErr type and omit unrelated subtype changes.
# https://github.com/sqlite/sqlite/commit/318e80e8f8a1c16476597e17ad268405f91e638c
# https://github.com/sqlite/sqlite/commit/d2708a67f8a10270ad563b2f21933a4caf580bcb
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
  /^SQLITE_PRIVATE void sqlite3ExprCodeGeneratedColumn\(/ { generated = 1 }
  /^static int tabIsReadOnly\(/ { readonlyTable = 1 }
  /^}/ { reset = filter = generated = readonlyTable = 0 }
  generated && /^  assert\( v!=0 \);/ {
    print "  Expr *pExpr = sqlite3ColumnExpr(pTab,pCol);"
    print "#if SQLITE_MAX_EXPR_DEPTH>0"
    print "  int nDepth = 1 + (ALWAYS(pExpr!=0) ? pExpr->nHeight : 0);"
    print "#endif"
  }
  generated && /columns, to avoid a stack overflow/ {
    print "  ** columns, to avoid a stack overflow.  Each column counts for the"
    print "  ** height of its expression, since coding it recurses that deep. */"
    next
  }
  generated {
    sub(/pParse->nNestSel >= /,"pParse->nNestSel+nDepth > ")
    sub(/nNestSel\+\+;/,"nNestSel += nDepth;")
    sub(/nNestSel--;/,"nNestSel -= nDepth;")
    sub(/sqlite3ColumnExpr\(pTab,pCol\)/,"pExpr")
  }
  readonlyTable && /^  return sqlite3ReadOnlyShadowTables\(db\);/ {
    print "  if( pParse->pToplevel!=0 && (db->flags & SQLITE_Defensive)!=0 ){"
    print "    /* A trigger may not write to a shadow table in defensive mode, even"
    print "    ** when it fires from within SQL run by the virtual table itself. */"
    print "    return 1;"
    print "  }"
  }
  filter && /^  p->nParent = 0;/ { print "  if( p->path.eErr ) return SQLITE_NOMEM;" }
  { print }
  reset && /^  jsonStringReset\(&p->path\);/ { print "  p->path.eErr = 0;" }
' "$src" > "$out/sqlite3.c"
patched=31500f105439d7e1067091e7a2009acc447bd8708486a1d15964491394d48b22
verify "$patched" "$out/sqlite3.c"
# Match the compact build flags in standalone/engine/deps.sh.
"$CC" -D_GNU_SOURCE -fPIC -fvisibility=hidden -DNDEBUG -std=c11 -O3 \
  -DSQLITE_THREADSAFE=1 -DSQLITE_OMIT_LOAD_EXTENSION -DSQLITE_DQS=0 \
  -DSQLITE_DEFAULT_MEMSTATUS=0 -DSQLITE_TEMP_STORE=3 \
  -c "$out/sqlite3.c" -o "$out/sqlite3.o"
echo "$patched"
