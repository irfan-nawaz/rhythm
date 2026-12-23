#!/usr/bin/env bash
# Sets up the DNS container: AdGuard Home, with your private names.
# Run it on the Proxmox host, from the deploy folder:
#
#   pct push 111 dns/setup.sh /root/setup.sh && pct exec 111 -- bash /root/setup.sh
#
# Safe to run again: it updates AdGuard Home to the version below and keeps
# your settings.
set -euo pipefail

VERSION=v1.0.3
PRIVATE_NAMES='*.lab.byirfan.com' # these names answer with...
GATEWAY=10.10.20.200              # ...the cluster's gateway
HOME_DIR=/opt/AdGuardHome
LOGIN=/root/adguard-login.txt     # the password for the web page

say() { printf '\n== %s\n' "$*"; }
api() { # method path [json]
  curl -fsS -u "admin:$PASSWORD" -X "$1" "http://127.0.0.1$2" \
    -H 'content-type: application/json' ${3:+-d "$3"}
}

say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates openssl unattended-upgrades >/dev/null

say "AdGuard Home $VERSION"
if [ "$($HOME_DIR/AdGuardHome --version 2>/dev/null | awk '{print $NF}')" != "$VERSION" ]; then
  release=https://github.com/AdguardTeam/AdGuardHome/releases/download/$VERSION
  cd "$(mktemp -d)"
  curl -fsSLO "$release/AdGuardHome_linux_amd64.tar.gz"
  curl -fsSL "$release/checksums.txt" | grep ' ./AdGuardHome_linux_amd64.tar.gz$' | sha256sum -c -
  systemctl stop AdGuardHome 2>/dev/null || true
  tar xzf AdGuardHome_linux_amd64.tar.gz -C /opt
fi
if [ ! -f /etc/systemd/system/AdGuardHome.service ]; then
  # Debian doesn't run systemd-resolved, but if something put it here, it holds port 53.
  systemctl disable --now systemd-resolved 2>/dev/null && printf 'nameserver 1.1.1.1\n' >/etc/resolv.conf || true
  "$HOME_DIR/AdGuardHome" -s install >/dev/null 2>&1
fi
systemctl start AdGuardHome

if [ ! -f "$LOGIN" ]; then
  say "First run: creating the admin login"
  PASSWORD=$(openssl rand -base64 18)
  for _ in $(seq 20); do curl -fsS -o /dev/null http://127.0.0.1:3000/ 2>/dev/null && break; sleep 1; done
  curl -fsS -X POST http://127.0.0.1:3000/control/install/configure -H 'content-type: application/json' -d "{
    \"web\": {\"ip\": \"0.0.0.0\", \"port\": 80},
    \"dns\": {\"ip\": \"0.0.0.0\", \"port\": 53},
    \"username\": \"admin\", \"password\": \"$PASSWORD\"}" >/dev/null
  (umask 077; printf 'http://192.168.1.11\nuser: admin\npassword: %s\n' "$PASSWORD" >"$LOGIN")
fi
PASSWORD=$(sed -n 's/^password: //p' "$LOGIN")
for _ in $(seq 20); do api GET /control/status >/dev/null 2>&1 && break; sleep 1; done

say "Settings"
# Questions go out encrypted. No limit on questions a second: AdGuard counts
# them per /24 network, and all your machines and phones share one.
api POST /control/dns_config '{
  "upstream_dns": ["https://dns.cloudflare.com/dns-query", "https://dns.quad9.net/dns-query"],
  "bootstrap_dns": ["1.1.1.1", "9.9.9.9"],
  "ratelimit": 0
}'
if ! api GET /control/rewrite/list | grep -qF "\"$PRIVATE_NAMES\""; then
  api POST /control/rewrite/add "{\"domain\": \"$PRIVATE_NAMES\", \"answer\": \"$GATEWAY\"}"
fi

say "Done. The web page and its login:"
cat "$LOGIN"
