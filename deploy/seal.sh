#!/usr/bin/env bash
# Encrypts a secret so that it can live in Git, even in a public repository.
# Only your cluster can decrypt it.
#
#   ./deploy/seal.sh NAMESPACE NAME KEY [KEY ...]        asks for each value, and hides it
#   ./deploy/seal.sh NAMESPACE NAME --from-file FILE     takes KEY=value lines from a file
#
# It writes deploy/cluster/secrets/NAME.yaml. Commit and push that file, and the
# cluster has the secret a minute later. Run it again with the same name to add
# a key or replace a value; the other keys stay as they are.
set -euo pipefail

[ $# -ge 3 ] || { sed -n '2,10p' "$0" | cut -c3-; exit 1; }
namespace=$1 name=$2
shift 2
file=$(dirname "$0")/cluster/secrets/$name.yaml

for tool in kubectl kubeseal; do
  command -v "$tool" >/dev/null || { echo "$tool is missing. On a Mac: brew install $tool"; exit 1; }
done

umask 077
values=$(mktemp)
trap 'rm -f "$values"' EXIT
if [ "$1" = --from-file ]; then
  grep -E '^[A-Za-z_][A-Za-z0-9_.-]*=' "$2" >"$values"
else
  for key in "$@"; do
    read -rsp "$key: " value
    echo
    [ -n "$value" ] || { echo "Nothing typed for $key. Stopped, nothing changed."; exit 1; }
    printf '%s=%s\n' "$key" "$value" >>"$values"
  done
fi

seal() {
  kubectl create secret generic "$name" --namespace "$namespace" --from-env-file="$values" --dry-run=client -o yaml |
    kubeseal --controller-name sealed-secrets --controller-namespace sealed-secrets --format yaml "$@"
}
umask 022
if [ -f "$file" ]; then
  seal --merge-into "$file"
else
  sealed=$(seal)
  printf '%s\n' "$sealed" >"$file"
fi
echo "Sealed $(cut -d= -f1 "$values" | paste -sd, - | sed 's/,/, /g') in ${file#./}. Commit and push it."
