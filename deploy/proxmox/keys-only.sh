#!/usr/bin/env bash
# SSH into the Proxmox host with a key only, so there is no password left to guess.
# Like install-firewall.sh, it takes everything back unless you confirm within
# 3 minutes that you can still get in.
#
# On the Proxmox host, over SSH:   ./proxmox/keys-only.sh
set -euo pipefail

FILE=/etc/ssh/sshd_config.d/00-keys-only.conf
MINUTES=3

say() { printf '\n== %s\n' "$*"; }
undo() {
  rm -f "$FILE"
  systemctl reload ssh
  systemctl stop keys-only-safety.timer 2>/dev/null || true
}

say "Did you come in with a key?"
read -r client port here _ <<<"${SSH_CONNECTION:-}"
[ -n "$here" ] || { echo "Run this over SSH, not in the web page's shell. It has to see how you got in."; exit 1; }
if ! journalctl --since=-14days --no-pager -o cat | grep -F "Accepted publickey for root from $client port $port " >/dev/null; then
  cat <<EOF
No, with a password. Copy your key here first. On your Mac:

  ssh-copy-id root@$here

Then close this window, sign in again, and run this once more.
EOF
  exit 1
fi
echo "Yes."

say "Switching passwords off, for $MINUTES minutes"
systemctl stop keys-only-safety.timer 2>/dev/null || true
systemd-run --quiet --unit=keys-only-safety --on-active="${MINUTES}min" bash -c "rm -f $FILE; systemctl reload ssh"
cat >"$FILE" <<'EOF'
# Written by deploy/proxmox/keys-only.sh. Delete this file and run
# "systemctl reload ssh" to allow passwords again.
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
/usr/sbin/sshd -t || { undo; echo "SSH doesn't accept these settings. Nothing has changed."; exit 1; }
systemctl reload ssh
sleep 1
# Ask it like a stranger would. The only way in that it may offer is a key.
offers=$(ssh -o PreferredAuthentications=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o LogLevel=ERROR root@127.0.0.1 true 2>&1 | sed -n 's/.*Permission denied (\(.*\)).*/\1/p') || true
[ "$offers" = publickey ] || { undo; echo "SSH still offers \"$offers\", so another setting wins over this one. Nothing has changed."; exit 1; }

cat <<EOF
SSH accepts only keys now. Test it without closing this window. In a second terminal:

  ssh root@$here

EOF
read -r -t $((MINUTES * 60 - 30)) -p "Are you in? Type yes to keep it like this: " answer || answer=
if [ "$answer" = yes ]; then
  systemctl stop keys-only-safety.timer 2>/dev/null || true
  echo "Keys only. If you ever lose yours, the Shell on the Proxmox web page still lets you in."
else
  undo
  echo "Passwords work again. Nothing is lost."
fi
