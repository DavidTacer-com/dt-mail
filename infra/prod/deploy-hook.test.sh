#!/bin/sh
# Tests for deploy-hook with stub `docker` and `hostname` on PATH (no Docker, no server).
# Run: sh infra/prod/deploy-hook.test.sh
set -u
here=$(cd "$(dirname "$0")" && pwd)
hook="$here/deploy-hook"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
SHA=0123456789abcdef0123456789abcdef01234567
OLD=1111111111111111111111111111111111111111
OLDER=2222222222222222222222222222222222222222
R=ghcr.io/davidtacer-com

cat > "$tmp/bin/hostname" <<'STUB'
#!/bin/sh
echo "${STUB_HOST:-rendera-crm}"
STUB
cat > "$tmp/bin/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >> "$STUB_LOG"
case "$1" in
  login) [ "$(cat)" = "token" ] || { echo "login stdin was not the token" >&2; exit 1; }
         [ "$DOCKER_CONFIG" = "$DT_DEPLOY_DIR/.docker" ] || { echo "DOCKER_CONFIG not private" >&2; exit 1; } ;;
  pull) [ -z "${STUB_PULL_FAIL:-}" ] || exit 1 ;;
  create) echo cid123 ;;
  cp) printf 'name: dt-mail\n' > "$3" ;;
  compose)
    [ -z "${STUB_UP_FAIL:-}" ] || case "$*" in *" up "*) exit 1 ;; esac
    [ -z "${STUB_MIGRATE_FAIL:-}" ] || case "$*" in *" run "*) exit 1 ;; esac
    case "$*" in
      *" config --services"*) printf 'web\napi\n'; [ -n "${STUB_NO_MIGRATE:-}" ] || printf 'migrate\n'; printf 'worker\n' ;;
      *" exec "*) printf '{"status":"ok","service":"worker","sha":"%s"}' "${STUB_WORKER_SHA:-$DT_IMAGE_TAG}" ;;
    esac ;;
  image)
    [ "$2" = ls ] && printf '%s\n' $STUB_IMAGES ;;
esac
exit 0
STUB
chmod +x "$tmp/bin/docker" "$tmp/bin/hostname"

fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }

# run <name> <sha> <stdin> [env assignments...]: runs the hook in a fresh deploy dir; sets $rc, $log, $dir.
run() {
  name=$1 arg=$2 input=$3
  shift 3
  dir="$tmp/$name"
  mkdir -p "$dir"
  : > "$dir/.env"
  echo "$OLD" > "$dir/DEPLOYED_SHA"
  log="$dir/docker.log"
  : > "$log"
  printf '%b' "$input" | env PATH="$tmp/bin:$PATH" STUB_LOG="$log" DT_DEPLOY_DIR="$dir" \
    STUB_IMAGES="$R/dt-mail-api:$SHA $R/dt-mail-api:$OLD $R/dt-mail-api:$OLDER $R/dt-mail-web:$OLDER" \
    SSH_ORIGINAL_COMMAND="$arg" "$@" sh "$hook" > "$dir/out" 2>&1
  rc=$?
}
creds='deployer\ntoken\n'

refused() { # refused <name> <sha> <stdin> [env...]: must exit non-zero before any docker call
  label=$1
  run "$@"
  if [ "$rc" -ne 0 ] && [ ! -s "$log" ]; then ok "refused: $label"; else bad "refused: $label (rc=$rc, docker calls: $(wc -l < "$log"))"; fi
}

refused no-sha "" "$creds"
refused short "0123abc" "$creds"
refused long "${SHA}0" "$creds"
refused upper "0123456789ABCDEF0123456789abcdef01234567" "$creds"
refused injection "abc; rm -rf /" "$creds"
refused injection-hex-prefix "$SHA; docker system prune -af" "$creds"
refused newline "$(printf '%s\nrm -rf /' "$SHA")" "$creds"
refused wrong-host "$SHA" "$creds" STUB_HOST=leadko
refused no-creds "$SHA" ""
refused token-missing "$SHA" 'deployer\n'

# A missing .env is refused too.
run no-env "$SHA" "$creds"; rm -f "$tmp/no-env/.env"; run2_dir="$tmp/no-env"
: > "$run2_dir/docker.log"
printf '%b' "$creds" | env PATH="$tmp/bin:$PATH" STUB_LOG="$run2_dir/docker.log" DT_DEPLOY_DIR="$run2_dir" \
  SSH_ORIGINAL_COMMAND="$SHA" sh "$hook" > /dev/null 2>&1
if [ $? -ne 0 ] && [ ! -s "$run2_dir/docker.log" ]; then ok "refused: missing .env"; else bad "refused: missing .env"; fi

# Happy path.
run valid "$SHA" "$creds"
expected="docker login ghcr.io -u deployer --password-stdin
docker pull -q $R/dt-mail-web:$SHA
docker pull -q $R/dt-mail-api:$SHA
docker pull -q $R/dt-mail-worker:$SHA
docker logout ghcr.io
docker create $R/dt-mail-api:$SHA
docker cp cid123:/app/deploy/compose.yml $dir/compose.yml.new
docker rm cid123
docker compose -p dt-mail -f $dir/compose.yml config --services
docker compose -p dt-mail -f $dir/compose.yml run --rm --no-deps -T migrate
docker compose -p dt-mail -f $dir/compose.yml up -d --wait --wait-timeout 300 --remove-orphans
docker compose -p dt-mail -f $dir/compose.yml exec -T worker wget -qO- http://127.0.0.1:3002/healthz
docker image ls --filter reference=$R/dt-mail-* --format {{.Repository}}:{{.Tag}}
docker image rm $R/dt-mail-api:$OLDER
docker image rm $R/dt-mail-web:$OLDER
docker logout ghcr.io"
if [ "$rc" -eq 0 ] && [ "$(cat "$log")" = "$expected" ]; then ok "valid SHA: expected docker calls in order"; else
  bad "valid SHA (rc=$rc)"; diff "$log" - <<EOF2
$expected
EOF2
  cat "$dir/out"
fi
[ "$(cat "$dir/DEPLOYED_SHA")" = "$SHA" ] && [ "$(cat "$dir/PREVIOUS_SHA")" = "$OLD" ] && ok "valid SHA: DEPLOYED_SHA and PREVIOUS_SHA written" || bad "valid SHA: state files"
[ -f "$dir/compose.yml" ] && [ ! -e "$dir/compose.yml.new" ] && ok "valid SHA: compose.yml replaced" || bad "valid SHA: compose.yml"
grep -v '^docker \(login\|logout\|pull\|create\|cp\|rm\|image\)' "$log" | grep -v -- '-p dt-mail -f' > /dev/null && bad "a compose call without -p dt-mail" || ok "every compose call is scoped to -p dt-mail"
grep -q 'prune\|system\|volume\|network' "$log" && bad "forbidden docker command" || ok "no prune/system/volume/network command"
grep -q token "$log" && bad "token in docker arguments" || ok "token never in docker arguments"

# Pull failure: no compose up, state unchanged, logout still runs.
run pullfail "$SHA" "$creds" STUB_PULL_FAIL=1
if [ "$rc" -ne 0 ] && ! grep -q 'compose' "$log" && [ "$(cat "$dir/DEPLOYED_SHA")" = "$OLD" ] && [ "$(tail -n 1 "$log")" = "docker logout ghcr.io" ]; then
  ok "pull failure: nothing started, DEPLOYED_SHA unchanged, logged out"; else bad "pull failure (rc=$rc)"; fi

# Worker reports another SHA: deploy fails, DEPLOYED_SHA unchanged.
run wrongworker "$SHA" "$creds" STUB_WORKER_SHA="$OLD"
if [ "$rc" -ne 0 ] && [ "$(cat "$dir/DEPLOYED_SHA")" = "$OLD" ] && grep -q 'different SHA' "$dir/out"; then
  ok "worker SHA mismatch: fails, DEPLOYED_SHA unchanged"; else bad "worker SHA mismatch (rc=$rc)"; fi

[ -d "$tmp/valid/.docker" ] && [ "$(stat -c %a "$tmp/valid/.docker")" = 700 ] && ok "private DOCKER_CONFIG dir (700)" || bad "private DOCKER_CONFIG dir"

# compose up fails: FAILED_SHA written, DEPLOYED_SHA unchanged, rollback hint names the previous SHA.
run upfail "$SHA" "$creds" STUB_UP_FAIL=1
if [ "$rc" -ne 0 ] && [ "$(cat "$dir/DEPLOYED_SHA")" = "$OLD" ] && [ "$(cat "$dir/FAILED_SHA")" = "$SHA" ] && grep -q "sha=$OLD" "$dir/out"; then
  ok "up failure: FAILED_SHA written, DEPLOYED_SHA unchanged, rollback hint"; else bad "up failure (rc=$rc)"; cat "$dir/out"; fi

# Migration fails: no `up`, FAILED_SHA written, DEPLOYED_SHA unchanged.
run migratefail "$SHA" "$creds" STUB_MIGRATE_FAIL=1
if [ "$rc" -ne 0 ] && ! grep -q ' up ' "$log" && [ "$(cat "$dir/DEPLOYED_SHA")" = "$OLD" ] && [ "$(cat "$dir/FAILED_SHA")" = "$SHA" ] \
  && grep -q 'migrations of .* failed; nothing was replaced' "$dir/out"; then
  ok "migration failure: no up, FAILED_SHA written, DEPLOYED_SHA unchanged"; else bad "migration failure (rc=$rc)"; cat "$dir/out"; fi

# Rollback to a compose file without `migrate` (before TASK-004): no run step, up still runs.
run nomigrate "$SHA" "$creds" STUB_NO_MIGRATE=1
if [ "$rc" -eq 0 ] && ! grep -q ' run ' "$log" && grep -q ' up -d ' "$log"; then
  ok "compose without migrate: run step skipped, deployed"; else bad "compose without migrate (rc=$rc)"; fi

# Redeploy of the same SHA keeps PREVIOUS_SHA as it was.
run same "$SHA" "$creds"
echo "$SHA" > "$dir/DEPLOYED_SHA"; echo "$OLD" > "$dir/PREVIOUS_SHA"; : > "$log"
printf '%b' "$creds" | env PATH="$tmp/bin:$PATH" STUB_LOG="$log" DT_DEPLOY_DIR="$dir" \
  STUB_IMAGES="$R/dt-mail-api:$SHA $R/dt-mail-api:$OLD $R/dt-mail-api:$OLDER" \
  SSH_ORIGINAL_COMMAND="$SHA" sh "$hook" > /dev/null 2>&1
if [ $? -eq 0 ] && [ "$(cat "$dir/PREVIOUS_SHA")" = "$OLD" ] && ! grep -q "rm $R/dt-mail-api:$OLD" "$log" && grep -q "rm $R/dt-mail-api:$OLDER" "$log"; then
  ok "same SHA again: PREVIOUS_SHA and its images kept"; else bad "same SHA again"; fi

[ "$fails" -eq 0 ] && echo "deploy-hook.test: all passed" || { echo "deploy-hook.test: $fails failed"; exit 1; }
