#!/usr/bin/env bash
# Creates the homelab's machines. On the Proxmox host, from the deploy folder:
#
#   ./proxmox/create-machines.sh dns          one of them
#   ./proxmox/create-machines.sh k3s-1 k3s-2  or several
#
# The last two digits of a machine's ID are the last part of its address:
#
#   111  dns    192.168.1.11   container  AdGuard Home
#   110  edge   10.10.10.10    container  cloudflared
#   130  data   10.10.30.30    container  Postgres and two Valkeys
#   121  k3s-1  10.10.20.21    VM         the cluster's first node
#   122  k3s-2  10.10.20.22    VM         its second node
#   140  ai     10.10.20.40    container  Ollama on the graphics card
#
# A machine that already exists is left alone.
set -euo pipefail

[ $# -gt 0 ] || { sed -n '2,16p' "$0" | cut -c3-; exit 1; }

DISKS=local-lvm        # the SSD
DNS=192.168.1.11       # the dns container; it asks 1.1.1.1 itself
TIMEZONE=Asia/Kolkata
IMAGE=/var/lib/vz/template/debian-13-generic-amd64.qcow2
IMAGE_URL=https://cloud.debian.org/images/cloud/trixie/latest

say() { printf '\n== %s\n' "$*"; }

# Whoever may SSH into this host may SSH into the machines, and so may the host itself.
[ -f /root/.ssh/id_ed25519.pub ] || ssh-keygen -q -t ed25519 -N '' -f /root/.ssh/id_ed25519
KEYS=$(mktemp)
trap 'rm -f "$KEYS"' EXIT
cat /root/.ssh/authorized_keys /root/.ssh/id_ed25519.pub 2>/dev/null | grep -E '^(ssh|ecdsa|sk)-' | sort -u >"$KEYS"

# container ID NAME BRIDGE ADDRESS GATEWAY DNS CORES MEMORY_MB DISK_GB START_ORDER
container() {
  if pct status "$1" >/dev/null 2>&1; then echo "$2 ($1) already exists"; return; fi
  say "$2: container $1 at $4"
  pveam update >/dev/null
  local template
  template=$(pveam available --section system | awk '$2 ~ /^debian-13-standard/ {print $2}' | sort -V | tail -1)
  pveam download local "$template" >/dev/null
  pct create "$1" "local:vztmpl/$template" --hostname "$2" \
    --unprivileged 1 --features nesting=1 \
    --cores "$7" --memory "$8" --swap 0 --rootfs "$DISKS:$9" \
    --net0 "name=eth0,bridge=$3,ip=$4/24,gw=$5" --nameserver "$6" \
    --ssh-public-keys "$KEYS" --timezone "$TIMEZONE" \
    --onboot 1 --startup "order=${10}" --start 1 >/dev/null
  printf 'waiting for its network '
  for _ in $(seq 30); do
    if pct exec "$1" -- getent hosts deb.debian.org >/dev/null 2>&1; then echo "ready"; return; fi
    printf .; sleep 2
  done
  echo "no answer. It runs, but it can't look up names. Is $6 up?"
  return 1
}

# vm ID NAME BRIDGE ADDRESS GATEWAY DNS CORES MEMORY_MB DISK_GB START_ORDER
vm() {
  if qm status "$1" >/dev/null 2>&1; then echo "$2 ($1) already exists"; return; fi
  say "$2: VM $1 at $4"
  if [ ! -f "$IMAGE" ]; then
    (cd "$(dirname "$IMAGE")" && curl -fsSLO "$IMAGE_URL/${IMAGE##*/}" &&
      curl -fsSL "$IMAGE_URL/SHA512SUMS" | grep " ${IMAGE##*/}\$" | sha512sum -c -) ||
      { rm -f "$IMAGE"; echo "the Debian image didn't download correctly"; return 1; }
  fi
  qm create "$1" --name "$2" --ostype l26 --cpu host --cores "$7" --memory "$8" --balloon 0 \
    --scsihw virtio-scsi-single --scsi0 "$DISKS:0,import-from=$IMAGE,discard=on,iothread=1,ssd=1" \
    --ide2 "$DISKS:cloudinit" --boot order=scsi0 --serial0 socket --vga serial0 --agent enabled=1 \
    --net0 "virtio,bridge=$3" --ipconfig0 "ip=$4/24,gw=$5" --nameserver "$6" \
    --ciuser debian --sshkeys "$KEYS" --onboot 1 --startup "order=${10},up=20" >/dev/null
  qm disk resize "$1" scsi0 "${9}G"
  qm start "$1"
  ssh-keygen -q -R "$4" >/dev/null 2>&1 || true
  printf 'waiting for its first start '
  for _ in $(seq 60); do
    if ssh -o BatchMode=yes -o ConnectTimeout=3 -o StrictHostKeyChecking=accept-new "debian@$4" \
      'cloud-init status --wait >/dev/null; getent hosts deb.debian.org >/dev/null' 2>/dev/null; then echo "ready"; return; fi
    printf .; sleep 3
  done
  echo "no answer. Look at its screen: qm terminal $1   (leave with Ctrl+O)"
  return 1
}

for machine in "$@"; do
  case $machine in
    #                ID  name  bridge address      gateway     DNS     cores MB  GB order
    dns)   container 111 dns   vmbr0 192.168.1.11 192.168.1.1 1.1.1.1  1  512    4  1 ;;
    edge)  container 110 edge  edge  10.10.10.10  10.10.10.1  "$DNS"   1  256    4  2 ;;
    data)  container 130 data  data  10.10.30.30  10.10.30.1  "$DNS"   2 2048   32  2 ;;
    k3s-1) vm        121 k3s-1 app   10.10.20.21  10.10.20.1  "$DNS"   4 4096   40  3 ;;
    k3s-2) vm        122 k3s-2 app   10.10.20.22  10.10.20.1  "$DNS"   4 4096   40  4 ;;
    ai)
      container 140 ai app 10.10.20.40 10.10.20.1 "$DNS" 6 4096 24 5
      if [ -e /dev/nvidia0 ]; then # hand it the graphics card (gpu/setup-host.sh first)
        pct set 140 --dev0 /dev/nvidia0,mode=0666 --dev1 /dev/nvidiactl,mode=0666 \
          --dev2 /dev/nvidia-uvm,mode=0666 --dev3 /dev/nvidia-uvm-tools,mode=0666
        pct reboot 140
      fi
      ;;
    *) echo "I don't know \"$machine\". Choose from: dns edge data k3s-1 k3s-2 ai"; exit 1 ;;
  esac
done
