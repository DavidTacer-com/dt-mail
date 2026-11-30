#!/bin/sh
# Tests for find-prebuilt.sh with a stub `gh` on PATH (no network). Run: sh infra/deploy/find-prebuilt.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
script="$here/find-prebuilt.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
TREE=0123456789abcdef0123456789abcdef01234567
OTHER=1111111111111111111111111111111111111111
HEAD=2222222222222222222222222222222222222222
R=DavidTacer-com/dt-mail
TAB=$(printf '\t')

# The stub answers by URL: artifacts -> $STUB_IDS (one id per line), runs/<id> -> $STUB_RUN (TSV as the real --jq prints
# it), commits/<sha> -> $STUB_TREE. STUB_API_FAIL=artifacts makes the artifact lookup fail.
cat > "$tmp/bin/gh" <<'STUB'
#!/bin/sh
echo "gh $*" >> "$STUB_LOG"
[ "$1" = api ] || exit 1
case "$2" in
  */actions/artifacts\?*) [ "${STUB_API_FAIL:-}" != artifacts ] || exit 1; printf '%s' "${STUB_IDS:-}" ;;
  */actions/runs/*) printf '%s\n' "$STUB_RUN" ;;
  */commits/*) printf '%s\n' "$STUB_TREE" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

fails=0
good_run="completed${TAB}success${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$HEAD"
# expect <exit> <label> <args...>  (environment set by the caller)
expect() {
  want=$1; label=$2; shift 2
  : > "$tmp/log"
  out=$(PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/log" "$@" 2>"$tmp/err"); got=$?
  if [ "$got" -eq "$want" ]; then echo "ok   $label (exit $got)"; else echo "FAIL $label: exit $got, want $want ($out)"; fails=$((fails + 1)); fi
}
run() { sh "$script" "$@"; }

STUB_IDS="42
" STUB_RUN="$good_run" STUB_TREE=$TREE expect 0 "validated PR run of the same tree" run $R $TREE
out=$(PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/log" STUB_IDS="42
" STUB_RUN="$good_run" STUB_TREE=$TREE sh "$script" $R $TREE 2>/dev/null)
[ "$out" = 42 ] && echo "ok   prints the run id" || { echo "FAIL prints the run id: '$out'"; fails=$((fails + 1)); }

STUB_IDS="" STUB_RUN="$good_run" STUB_TREE=$TREE expect 1 "no artifact" run $R $TREE
STUB_IDS="42
" STUB_RUN="completed${TAB}failure${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$HEAD" STUB_TREE=$TREE expect 1 "run failed" run $R $TREE
STUB_IDS="42
" STUB_RUN="in_progress${TAB}${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$HEAD" STUB_TREE=$TREE expect 1 "run not finished" run $R $TREE
STUB_IDS="42
" STUB_RUN="completed${TAB}success${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}evil/dt-mail${TAB}$HEAD" STUB_TREE=$TREE expect 1 "fork run" run $R $TREE
STUB_IDS="42
" STUB_RUN="completed${TAB}success${TAB}push${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$HEAD" STUB_TREE=$TREE expect 1 "wrong event" run $R $TREE
STUB_IDS="42
" STUB_RUN="completed${TAB}success${TAB}pull_request${TAB}.github/workflows/other.yml${TAB}$R${TAB}$HEAD" STUB_TREE=$TREE expect 1 "other workflow" run $R $TREE
STUB_IDS="42
" STUB_RUN="$good_run" STUB_TREE=$OTHER expect 1 "head commit has another tree" run $R $TREE
STUB_IDS="42
" STUB_RUN="$good_run" STUB_TREE=$TREE STUB_API_FAIL=artifacts expect 1 "lookup fails -> build from source" run $R $TREE
STUB_IDS="abc
; echo hacked
" STUB_RUN="$good_run" STUB_TREE=$TREE expect 1 "non-numeric ids are ignored" run $R $TREE

expect 2 "short tree" run $R 0123
expect 2 "upper-case tree" run $R 0123456789ABCDEF0123456789ABCDEF01234567
expect 2 "tree with a flag" run $R "--jq"
expect 2 "repository without owner" run dt-mail $TREE
expect 2 "repository with a query" run "$R?x=1" $TREE
expect 2 "no arguments" run

[ "$fails" -eq 0 ] && echo "find-prebuilt.test: all passed" || { echo "find-prebuilt.test: $fails failed"; exit 1; }
