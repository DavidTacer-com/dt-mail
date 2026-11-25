#!/bin/sh
# docs/SERVER.md §B.4.2 must contain exact copies of the scripts the Owner installs. Run from the repo root.
set -u
fails=0
for f in deploy-hook backup.sh; do
  awk -v start="cat > /opt/dt-mail/$f <<'DTMAIL_EOF'" '$0 == start { on = 1; next } /^DTMAIL_EOF$/ { on = 0 } on' \
    docs/SERVER.md > "${TMPDIR:-/tmp}/server-doc-$f"
  if cmp -s "${TMPDIR:-/tmp}/server-doc-$f" "infra/prod/$f"; then
    echo "ok   docs/SERVER.md copy of $f matches infra/prod/$f"
  else
    echo "FAIL docs/SERVER.md copy of $f differs from infra/prod/$f (regenerate B.4.2)"
    fails=$((fails + 1))
  fi
  rm -f "${TMPDIR:-/tmp}/server-doc-$f"
done
[ "$fails" -eq 0 ] && echo "server-doc.test: all passed" || { echo "server-doc.test: $fails failed"; exit 1; }
