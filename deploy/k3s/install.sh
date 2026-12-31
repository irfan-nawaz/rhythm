#!/usr/bin/env bash
# Installs k3s, a small Kubernetes, on the cluster's nodes. On the Proxmox host,
# from the deploy folder:
#
#   ./k3s/install.sh
#
# Safe to run again. To update Kubernetes, change VERSION and run it: the first
# node goes first, then the others, one at a time.
set -euo pipefail

VERSION=v1.37.4+k3s1      # https://github.com/k3s-io/k3s/releases
SERVER=10.10.20.21        # k3s-1: runs the cluster's brain, and pods
AGENTS=(10.10.20.22)      # k3s-2: runs pods

say() { printf '\n== %s\n' "$*"; }
on() { ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new "debian@$1" "${@:2}"; }

prepare() {
  # The guest agent lets Proxmox see the VM's address and shut it down cleanly.
  on "$1" 'sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    curl qemu-guest-agent unattended-upgrades >/dev/null && sudo systemctl start qemu-guest-agent'
}

say "k3s-1 ($SERVER): $VERSION"
prepare "$SERVER"
# Kubernetes keeps a record of who did what. audit-policy.yaml says what goes in it.
on "$SERVER" 'sudo mkdir -p /etc/rancher/k3s && sudo mkdir -p -m 700 /var/log/kubernetes &&
  sudo tee /etc/rancher/k3s/audit-policy.yaml >/dev/null' <"$(dirname "$0")/audit-policy.yaml"
record=
for arg in audit-policy-file=/etc/rancher/k3s/audit-policy.yaml audit-log-path=/var/log/kubernetes/audit.log \
  audit-log-maxsize=50 audit-log-maxbackup=2 audit-log-maxage=14; do
  record+=" --kube-apiserver-arg=$arg"
done
# servicelb: MetalLB does that job here. secrets-encryption: Kubernetes keeps
# secrets encrypted on its disk.
on "$SERVER" "curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION='$VERSION' sh -s - server --disable=servicelb --secrets-encryption$record"
token=$(on "$SERVER" sudo cat /var/lib/rancher/k3s/server/node-token)

for agent in "${AGENTS[@]}"; do
  say "agent $agent: $VERSION"
  prepare "$agent"
  on "$agent" "curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION='$VERSION' K3S_URL='https://$SERVER:6443' K3S_TOKEN='$token' sh -s - agent"
done

say "Waiting for every node"
on "$SERVER" 'sudo k3s kubectl wait --for=condition=Ready nodes --all --timeout=180s && sudo k3s kubectl get nodes -o wide'
