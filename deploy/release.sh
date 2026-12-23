#!/usr/bin/env bash
# Makes the cluster run a version of Rhythm. CI calls this after every merge:
#
#   ./deploy/release.sh COMMIT
#
# Argo CD follows the branch "live". It holds only the deploy folder as it is at
# that commit, plus deploy/live.yaml, which names the images to run. Every deploy
# is one commit there, so "git log live" is the history, and reverting the last
# commit goes back to the version before.
set -euo pipefail

version=$(git rev-parse --verify "$1^{commit}")
subject=$(git log -1 --format=%s "$version")
here=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
cleanup() {
  git -C "$here" worktree remove --force "$work" 2>/dev/null || true
  git -C "$here" branch -qD live-first 2>/dev/null || true
}
trap cleanup EXIT

# Work in a separate folder, so this also runs safely on your own machine.
if git fetch -q origin live 2>/dev/null; then
  git worktree add -q --detach "$work" FETCH_HEAD
  cd "$work"
  running=$(sed -n 's/^  tag: "\(.*\)"$/\1/p' deploy/live.yaml)
  if [ "$running" != "$version" ] && git merge-base --is-ancestor "$version" "$running" 2>/dev/null; then
    echo "live already runs a newer version, ${running:0:7}"
    exit 0
  fi
else
  git worktree add -q --detach "$work" "$version"
  cd "$work"
  git checkout -q --orphan live-first
fi
git rm -rqf --ignore-unmatch .
git checkout -q "$version" -- deploy
printf 'image:\n  tag: "%s"\n' "$version" >deploy/live.yaml
git add -A
if git diff --cached --quiet HEAD 2>/dev/null; then echo "live already runs $version"; exit 0; fi
git commit -qm "Run ${version:0:7}: $subject"
git push -q origin HEAD:refs/heads/live
echo "live now runs ${version:0:7}: $subject"
