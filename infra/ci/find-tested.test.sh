#!/bin/sh
# Tests for find-tested.sh (TASK-040b): a stub `gh` on PATH answers the API, a local bare repository stands in for GitHub,
# so the git half (fetching history, ancestry, merge-tree) runs for real. No network. Run: sh infra/ci/find-tested.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
script="$here/find-tested.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
R=DavidTacer-com/dt-mail
TAB=$(printf '\t')
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_NOSYSTEM=1 HOME="$tmp"

# --- the "GitHub" repository -------------------------------------------------------------------------------------------
# main: m0. dev: m0 - d1 - d2. A feature PR branched at d1 (f1) was tested against d2; a stray commit x1 is on no branch
# (pushed only as a pull ref); a conflicting branch c1 edits the same line as d2.
git init -q --bare "$tmp/origin.git"
git -C "$tmp/origin.git" config uploadpack.allowFilter true
git -C "$tmp/origin.git" config uploadpack.allowAnySHA1InWant true
git init -q -b main "$tmp/src"
cd "$tmp/src" || exit 1
echo a > a.txt; echo one > shared.txt; git add .; git commit -qm m0
git checkout -qb dev
echo b > b.txt; git add .; git commit -qm d1; D1=$(git rev-parse HEAD)
git checkout -qb feature
echo f > f.txt; git add .; git commit -qm f1; F1=$(git rev-parse HEAD)
git checkout -q dev
echo two > shared.txt; git commit -qam d2; D2=$(git rev-parse HEAD)
git checkout -qb conflict "$D1"
echo three > shared.txt; git commit -qam c1; C1=$(git rev-parse HEAD)
git checkout -qb stray "$F1"
echo x > x.txt; git add .; git commit -qm x1; X1=$(git rev-parse HEAD)
git push -q "$tmp/origin.git" main dev "$F1:refs/pull/1/head" "$C1:refs/pull/2/head" "$X1:refs/pull/3/head" 2>/dev/null
TREE=$(git merge-tree --write-tree "$D2" "$F1")            # what PR 1's run tested: merge of f1 into d2
OLD_TREE=$(git merge-tree --write-tree "$D1" "$F1")        # f1 into d1: a different tree
cd "$here" || exit 1

# The clone CI has: shallow, depth 1, only the merge commit's branch.
git clone -q --depth 1 --no-tags -b dev "file://$tmp/origin.git" "$tmp/clone" 2>/dev/null

claim() { # claim <name> <base> <head> [<extra line>] -> $tmp/<name>.zip
  mkdir -p "$tmp/c/$1"; printf 'base=%s\nhead=%s\n%s' "$2" "$3" "${4:+$4
}" > "$tmp/c/$1/tested.txt"
  (cd "$tmp/c/$1" && zip -q "$tmp/$1.zip" tested.txt)
}
claim good "$D2" "$F1"
claim full "$D2" "$F1" full=1
claim notfull "$D2" "$F1" full=0
claim fullgarbage "$D2" "$F1" "full=yes"
claim oldfull "$D1" "$F1" full=1
claim wronghead "$D2" "$D1"
claim offbranch "$X1" "$F1"
claim oldbase "$D1" "$F1"
claim conflict "$D2" "$C1"
mkdir -p "$tmp/c/junk"; printf 'base=$(id)\nhead=;rm -rf /\n' > "$tmp/c/junk/tested.txt"; (cd "$tmp/c/junk" && zip -q "$tmp/junk.zip" tested.txt)

# The stub answers by URL: artifacts?name= -> $STUB_LIST ("<artifact id> <run id> <size>" per line), runs/<id> -> the
# variable STUB_RUN_<id> (TSV as the real --jq prints it), artifacts/<id>/zip -> $tmp/$STUB_ZIP_<id>.zip.
cat > "$tmp/bin/gh" <<'STUB'
#!/bin/sh
[ "$1" = api ] || exit 1
case "$2" in
  */actions/artifacts\?*) [ "${STUB_API_FAIL:-}" != artifacts ] || exit 1; printf '%s' "${STUB_LIST:-}" ;;
  */actions/runs/*) id=${2##*/}; eval "v=\${STUB_RUN_$id:-}"; [ -n "$v" ] || exit 1; printf '%s\n' "$v" ;;
  */actions/artifacts/*/zip) id=${2%/zip}; id=${id##*/}; eval "z=\${STUB_ZIP_$id:-}"; [ -n "$z" ] || exit 1; cat "$STUB_DIR/$z.zip" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/gh"

fails=0
good_run() { printf 'completed%ssuccess%spull_request%s.github/workflows/ci.yml%s%s%s%s' "$TAB" "$TAB" "$TAB" "$TAB" "$R" "$TAB" "$1"; }
GOOD=$(good_run "$F1")
# expect <exit> <label> [<expected stdout>]; environment set by the caller; runs in the shallow clone.
expect() {
  want=$1; label=$2; want_out=${3:-}
  out=$(cd "$tmp/clone" && PATH="$tmp/bin:$PATH" STUB_DIR="$tmp" sh "$script" "${ARG_REPO-$R}" "${ARG_TREE-$TREE}" 2>"$tmp/err"); got=$?
  if [ "$got" -eq "$want" ] && { [ -z "$want_out" ] || [ "$out" = "$want_out" ]; }; then echo "ok   $label (exit $got) [$(tail -n 2 "$tmp/err" | head -n 1)]"
  else echo "FAIL $label: exit $got, want $want; out '$out'; err: $(cat "$tmp/err")"; fails=$((fails + 1)); fi
}
L1="7 101 180
"

STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 0 "green run of this repo tested exactly this tree (claim without full: e2e must still run)" "101 0"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=full expect 0 "claim full=1: the run executed the whole e2e matrix" "101 1"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=notfull expect 0 "claim full=0" "101 0"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=fullgarbage expect 0 "full=<anything but 1> counts as 0" "101 0"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=oldfull expect 1 "full=1 does not make a wrong tree acceptable"
STUB_LIST="" expect 1 "no artifact"
STUB_LIST=$L1 STUB_API_FAIL=artifacts STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 1 "artifact lookup fails -> run the tests"
STUB_LIST=$L1 STUB_RUN_101="completed${TAB}failure${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$F1" STUB_ZIP_7=good expect 1 "run failed"
STUB_LIST=$L1 STUB_RUN_101="completed${TAB}cancelled${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$F1" STUB_ZIP_7=good expect 1 "run cancelled"
STUB_LIST=$L1 STUB_RUN_101="in_progress${TAB}${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$F1" STUB_ZIP_7=good expect 1 "run not finished"
STUB_LIST=$L1 STUB_RUN_101="completed${TAB}success${TAB}pull_request${TAB}.github/workflows/ci.yml${TAB}evil/dt-mail${TAB}$F1" STUB_ZIP_7=good expect 1 "fork run"
STUB_LIST=$L1 STUB_RUN_101="completed${TAB}success${TAB}pull_request_target${TAB}.github/workflows/ci.yml${TAB}$R${TAB}$F1" STUB_ZIP_7=good expect 1 "wrong event"
STUB_LIST=$L1 STUB_RUN_101="completed${TAB}success${TAB}pull_request${TAB}.github/workflows/other.yml${TAB}$R${TAB}$F1" STUB_ZIP_7=good expect 1 "other workflow"
STUB_LIST=$L1 GITHUB_RUN_ID=101 STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 1 "the current run does not count"
STUB_LIST="7 101 999999
" STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 1 "oversized artifact is not read"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=wronghead expect 1 "claimed head is not the run's head"
STUB_LIST=$L1 STUB_RUN_101=$(good_run "$D1") STUB_ZIP_7=wronghead expect 1 "honest head, but its merge is another tree"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=offbranch expect 1 "claimed base on no branch (crafted commit)"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=oldbase expect 1 "run tested an older dev: different tree"
STUB_LIST=$L1 STUB_RUN_101=$(good_run "$C1") STUB_ZIP_7=conflict expect 1 "merge with conflicts"
STUB_LIST=$L1 STUB_RUN_101=$GOOD STUB_ZIP_7=junk expect 1 "garbage claim"
STUB_LIST="abc 101 1
; echo hacked
" STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 1 "non-numeric ids are ignored"
STUB_LIST="8 102 180
7 101 180
" STUB_RUN_102=$(good_run "$F1") STUB_ZIP_8=oldbase STUB_RUN_101=$GOOD STUB_ZIP_7=good expect 0 "first candidate fails, second is used" "101 0"
ARG_TREE=$OLD_TREE STUB_LIST="7 101 180
" STUB_RUN_101=$GOOD STUB_ZIP_7=oldbase expect 0 "older base on dev, tree matches the older merge" "101 0"

ARG_TREE=0123 expect 2 "short tree"
ARG_TREE=0123456789ABCDEF0123456789ABCDEF01234567 expect 2 "upper-case tree"
ARG_TREE=--jq expect 2 "tree with a flag"
ARG_REPO=dt-mail expect 2 "repository without owner"
ARG_REPO="$R?x=1" expect 2 "repository with a query"

[ "$fails" -eq 0 ] && echo "find-tested.test: all passed" || { echo "find-tested.test: $fails failed"; exit 1; }
