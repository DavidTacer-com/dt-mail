#!/bin/sh
# Publishes the images a CI run already built and tested as the release for <sha> (TASK-040, ADR-056).
# Usage: reuse-images.sh <owner/repo> <ci-run-id> <tree-sha> <release-sha> <registry>      env: GH_TOKEN; needs docker, logged in
# 1. downloads artifact dt-mail-images-<tree> of that run and `docker load`s it;
# 2. refuses any image whose label dev.dt-mail.source-tree is not <tree>;
# 3. stamps each image with the release SHA (infra/deploy/relabel.Dockerfile: ENV + label only, no new filesystem layer);
# 4. pushes <registry>/dt-mail-{api,worker,web}:<release-sha>. Nothing is pushed unless all three passed steps 1-3.
# REUSE_DRY_RUN=1 stops before step 4 (CI rehearsal on release PRs: proves download, load, label check and stamping).
# Exit 0 only when all three images are pushed; any other exit means "build from source instead".
set -eu
repo=${1:?repository} run=${2:?run id} tree=${3:?tree} sha=${4:?release sha} registry=${5:?registry}
case "$run" in "" | *[!0-9]*) echo "reuse-images: bad run id" >&2; exit 2 ;; esac
for v in "$tree" "$sha"; do
  case "$v" in "" | *[!0-9a-f]*) echo "reuse-images: tree and sha must be lowercase hex" >&2; exit 2 ;; esac
  [ "${#v}" -eq 40 ] || { echo "reuse-images: tree and sha must have 40 characters" >&2; exit 2; }
done
case "$registry" in "" | *[!a-z0-9./:-]*) echo "reuse-images: bad registry" >&2; exit 2 ;; esac

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/dl" "$work/ctx"

gh run download "$run" --repo "$repo" --name "dt-mail-images-$tree" --dir "$work/dl"
docker load --input "$work/dl/images.tar"

for t in api worker web; do
  got=$(docker image inspect --format '{{ index .Config.Labels "dev.dt-mail.source-tree" }}' "dt-mail-$t:prebuilt")
  [ "$got" = "$tree" ] || { echo "reuse-images: dt-mail-$t was built from tree '$got', not $tree" >&2; exit 1; }
  docker build --pull=false --quiet -f "$here/relabel.Dockerfile" \
    --build-arg "BASE=dt-mail-$t:prebuilt" --build-arg "GIT_SHA=$sha" -t "$registry/dt-mail-$t:$sha" "$work/ctx" >/dev/null
  env_sha=$(docker image inspect --format '{{ range .Config.Env }}{{ println . }}{{ end }}' "$registry/dt-mail-$t:$sha" | sed -n 's/^DT_GIT_SHA=//p')
  [ "$env_sha" = "$sha" ] || { echo "reuse-images: dt-mail-$t reports sha '$env_sha' after stamping" >&2; exit 1; }
done
if [ -n "${REUSE_DRY_RUN:-}" ]; then echo "reuse-images: dry run, stamped $registry/dt-mail-{api,worker,web}:$sha, nothing pushed"; exit 0; fi
for t in api worker web; do
  docker push --quiet "$registry/dt-mail-$t:$sha" >/dev/null
done
echo "reuse-images: pushed $registry/dt-mail-{api,worker,web}:$sha from CI run $run (tree $tree)"
