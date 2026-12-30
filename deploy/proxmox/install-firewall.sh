#!/usr/bin/env bash
# Puts cluster.fw in place and switches the firewall on, without the risk of
# locking yourself out: if you don't confirm within 3 minutes that you can still
# get in, it switches itself off again.
#
# On the Proxmox host:   ./proxmox/install-firewall.sh
# Run it again after every change to cluster.fw.
set -euo pipefail
cd "$(dirname "$0")"

TARGET=/etc/pve/firewall/cluster.fw
CHECKER=/usr/libexec/proxmox/proxmox-firewall
MINUTES=3

# The same rules twice: switched on, and switched off.
work=$(mktemp -d /root/firewall-XXXXXX)
cp cluster.fw "$work/on"
sed 's/^enable: 1/enable: 0/' cluster.fw >"$work/off"

say() { printf '\n== %s\n' "$*"; }
switch_off() {
  cp "$work/off" "$TARGET"
  systemctl stop firewall-safety.timer 2>/dev/null || true
}
refuse() {
  switch_off
  cat "$work/log"
  echo "Proxmox doesn't accept these rules. The firewall is off."
  exit 1
}

say "Installing the nftables firewall"
# The older one, pve-firewall, ignores rules for traffic between networks.
[ -x "$CHECKER" ] || apt-get install -y proxmox-firewall
pvesh set "/nodes/$(hostname)/firewall/options" --nftables 1

say "Checking the rules"
mkdir -p /etc/pve/firewall
[ ! -f "$TARGET" ] || cp "$TARGET" "$work/before"
cp "$work/off" "$TARGET"
"$CHECKER" compile >/dev/null 2>"$work/log" || refuse

say "Switching on, for $MINUTES minutes"
systemctl stop firewall-safety.timer 2>/dev/null || true
systemd-run --quiet --unit=firewall-safety --on-active="${MINUTES}min" cp "$work/off" "$TARGET"
cp "$work/on" "$TARGET"
# A rule with an unknown name isn't an error, it is only left out. Look for that too.
"$CHECKER" compile >/dev/null 2>"$work/log" || refuse
! grep -q 'skipping rule' "$work/log" || refuse
sleep 12 # the firewall service reads the file every few seconds

cat <<EOF
Proxmox understands every rule, and they are active now.
Test them without closing this window:

  1. Open https://192.168.1.2:8006 in a browser.
  2. Open a second terminal and run:  ssh root@192.168.1.2
  3. The same over Tailscale:         ssh root@100.121.165.9

EOF
read -r -t $((MINUTES * 60 - 30)) -p "Do all three work? Type yes to keep the firewall on: " answer || answer=
if [ "$answer" = yes ]; then
  systemctl stop firewall-safety.timer 2>/dev/null || true
  echo "The firewall stays on."
else
  switch_off
  echo "Switched off again. Nothing is lost: fix the problem and run this once more."
fi
