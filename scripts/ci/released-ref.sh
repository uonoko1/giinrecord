#!/usr/bin/env bash
# Issue #134: production gets code from the last release, data from main.
#   released-ref.sh resolve          → prints the sha that refs/tags/released on origin names, or `main` if the tag
#                                      does not exist yet (first run before any Release). Used by deploy-data.yml
#                                      to pick the ref deploy-site.yml builds for production. The tag points at a
#                                      blob holding the 40-digit sha (release.yml says why); a tag that points
#                                      straight at a commit is read too. Anything else fails.
#   released-ref.sh overlay <ref>    → replaces ./data with data/ from <ref> on origin (adds AND deletes, so the
#                                      tree equals <ref>'s data/). Code outside data/ is untouched. Empty <ref>
#                                      = no-op (staging / Release build the ref as is).
# Run inside the checked-out repo (actions/checkout leaves remote `origin`). Needs git only.
set -euo pipefail
usage() { echo "usage: $0 resolve | overlay <ref>" >&2; exit 2; }
cmd=${1:-}
case "$cmd" in
  resolve)
    tag=$(git ls-remote --tags origin refs/tags/released)
    if [[ -z "$tag" ]]; then echo main; exit 0; fi
    git fetch --quiet --no-tags --depth=1 origin refs/tags/released
    case "$(git cat-file -t FETCH_HEAD)" in
      blob) sha=$(git cat-file blob FETCH_HEAD) ;;
      *)    sha=$(git rev-parse --verify --quiet 'FETCH_HEAD^{commit}') || sha= ;;
    esac
    [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "resolve: refs/tags/released does not name a commit sha: '$sha'" >&2; exit 1; }
    echo "$sha" ;;
  overlay)
    [[ $# -ge 2 ]] || usage
    ref=$2
    if [[ -z "$ref" ]]; then echo "overlay: no data ref given, skip"; exit 0; fi
    git fetch --quiet --depth=1 origin "$ref"       # fails (and leaves data/ alone) if the ref does not exist
    from=$(git rev-parse FETCH_HEAD)
    rm -rf data
    git checkout --quiet FETCH_HEAD -- data
    echo "overlay: data/ replaced with data/ from $ref @ $from" ;;
  *) usage ;;
esac
