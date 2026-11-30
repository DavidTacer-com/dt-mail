#!/bin/sh
# Tests for reuse-images.sh with stub `gh` and `docker` on PATH. Run: sh infra/deploy/reuse-images.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
script="$here/reuse-images.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
TREE=0123456789abcdef0123456789abcdef01234567
SHA=fedcba9876543210fedcba9876543210fedcba98
R=DavidTacer-com/dt-mail
REG=ghcr.io/davidtacer-com

cat > "$tmp/bin/gh" <<'STUB'
#!/bin/sh
echo "gh $*" >> "$STUB_LOG"
[ -z "${STUB_DL_FAIL:-}" ] || exit 1
while [ $# -gt 0 ]; do [ "$1" = --dir ] && { mkdir -p "$2"; : > "$2/images.tar"; }; shift; done
STUB
cat > "$tmp/bin/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1" in
  load) ;;
  build) [ -z "${STUB_BUILD_FAIL:-}" ] || exit 1 ;;
  push) [ -z "${STUB_PUSH_FAIL:-}" ] || exit 1 ;;
  image)
    case "$*" in
      *source-tree*) case "$*" in *worker:prebuilt*) printf '%s\n' "${STUB_WORKER_TREE:-$TREE}" ;; *) printf '%s\n' "$TREE" ;; esac ;;
      *) printf 'PATH=/x\nDT_GIT_SHA=%s\n' "${STUB_STAMPED:-$SHA}" ;;
    esac ;;
esac
exit 0
STUB
chmod +x "$tmp/bin/gh" "$tmp/bin/docker"

fails=0
expect() { # expect <exit> <label> -- env assignments are set by the caller
  want=$1; label=$2; shift 2
  : > "$tmp/log"
  PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/log" TREE=$TREE SHA=$SHA "$@" >/dev/null 2>&1; got=$?
  if [ "$got" -eq "$want" ]; then echo "ok   $label (exit $got)"; else echo "FAIL $label: exit $got, want $want"; fails=$((fails + 1)); fi
}
pushed() { grep -c '^docker push' "$tmp/log"; }
run() { sh "$script" "$R" 42 "$TREE" "$SHA" "$REG"; }

expect 0 "all three images stamped and pushed" run
[ "$(pushed)" = 3 ] && echo "ok   three pushes" || { echo "FAIL pushes: $(pushed)"; fails=$((fails + 1)); }
grep -q "build-arg GIT_SHA=$SHA" "$tmp/log" && echo "ok   stamped with the release sha" || { echo "FAIL stamp"; fails=$((fails + 1)); }

REUSE_DRY_RUN=1 expect 0 "dry run stamps and pushes nothing" run
[ "$(pushed)" = 0 ] && echo "ok   dry run: no push" || { echo "FAIL dry run pushed"; fails=$((fails + 1)); }
expect 0 "all three images stamped and pushed (again)" run

STUB_DL_FAIL=1 expect 1 "artifact gone: nothing pushed" run
[ "$(pushed)" = 0 ] && echo "ok   no push after a failed download" || { echo "FAIL pushed after failed download"; fails=$((fails + 1)); }
STUB_WORKER_TREE=1111111111111111111111111111111111111111 expect 1 "an image from another tree is refused" run
[ "$(pushed)" = 0 ] && echo "ok   no push when a label differs" || { echo "FAIL pushed with a wrong label"; fails=$((fails + 1)); }
STUB_BUILD_FAIL=1 expect 1 "stamping fails" run
[ "$(pushed)" = 0 ] && echo "ok   no push when stamping failed" || { echo "FAIL pushed after failed stamp"; fails=$((fails + 1)); }
STUB_STAMPED=0000000000000000000000000000000000000000 expect 1 "stamp did not take" run
STUB_PUSH_FAIL=1 expect 1 "push fails" run

expect 2 "bad run id" sh "$script" "$R" "4 2" "$TREE" "$SHA" "$REG"
expect 2 "short sha" sh "$script" "$R" 42 "$TREE" abc "$REG"
expect 2 "bad registry" sh "$script" "$R" 42 "$TREE" "$SHA" 'ghcr.io/x;rm'

[ "$fails" -eq 0 ] && echo "reuse-images.test: all passed" || { echo "reuse-images.test: $fails failed"; exit 1; }
