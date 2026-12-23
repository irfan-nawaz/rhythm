#!/usr/bin/env bash
# Lets Prometheus see the Proxmox host: its memory and disks, how full the SSD's
# pool is, and how old the backups are. On the host, from the deploy folder:
#
#   ./proxmox/metrics.sh
#
# Safe to run again. Port 9100 is open to the cluster only (see cluster.fw).
set -euo pipefail

apt-get install -y -qq prometheus-node-exporter >/dev/null

cat >/usr/local/bin/homelab-metrics <<'EOF'
#!/usr/bin/env bash
# Writes the numbers that the node exporter doesn't know. A timer runs it every
# five minutes; the node exporter reads the file.
set -uo pipefail
out=/var/lib/prometheus/node-exporter/homelab.prom
now=$(date +%s)

pool=$(lvs --noheadings -o data_percent pve/data 2>/dev/null | tr -d ' ')
machines=$(find /mnt/pve/hdd/dump -name 'vzdump-lxc-130-*.tar.zst' -printf '%T@\n' 2>/dev/null | sort -n | tail -1 | cut -d. -f1)
database=$(pct exec 130 -- runuser -u postgres -- pgbackrest --output=json info 2>/dev/null |
  grep -o '"stop":[0-9]\{10\}' | sort | tail -1 | cut -d: -f2)

{
  echo '# HELP homelab_thin_pool_used_percent How full the SSD pool for the VM disks is.'
  echo '# TYPE homelab_thin_pool_used_percent gauge'
  [ -z "$pool" ] || echo "homelab_thin_pool_used_percent $pool"
  echo '# HELP homelab_backup_age_seconds Time since the last finished backup.'
  echo '# TYPE homelab_backup_age_seconds gauge'
  [ -z "$machines" ] || echo "homelab_backup_age_seconds{what=\"machines\"} $((now - machines))"
  [ -z "$database" ] || echo "homelab_backup_age_seconds{what=\"database\"} $((now - database))"
} >"$out.new"
mv "$out.new" "$out"
EOF
chmod +x /usr/local/bin/homelab-metrics

cat >/etc/systemd/system/homelab-metrics.service <<'EOF'
[Unit]
Description=Collect the homelab's own numbers for Prometheus

[Service]
Type=oneshot
ExecStart=/usr/local/bin/homelab-metrics
EOF
cat >/etc/systemd/system/homelab-metrics.timer <<'EOF'
[Unit]
Description=Collect the homelab's own numbers every five minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now homelab-metrics.timer >/dev/null 2>&1
systemctl start homelab-metrics.service

echo "The host now reports:"
curl -fsS http://127.0.0.1:9100/metrics | grep '^homelab_'
