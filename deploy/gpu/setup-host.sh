#!/usr/bin/env bash
# Installs NVIDIA's driver on the Proxmox host, so that a container can use the
# graphics card (GTX 1650 Mobile, 4 GB). On the host, from the deploy folder:
#
#   ./gpu/setup-host.sh
#
# The first time it only switches off the driver Linux loads by itself, and asks
# for a restart. After that, run it again. Safe to run again at any time.
set -euo pipefail

VERSION=620.85.02 # https://www.nvidia.com/en-us/drivers/unix/
FILE=/var/lib/vz/template/NVIDIA-Linux-x86_64-$VERSION.run
URL=https://us.download.nvidia.com/XFree86/Linux-x86_64/$VERSION/${FILE##*/}

say() { printf '\n== %s\n' "$*"; }

if mokutil --sb-state 2>/dev/null | grep -q 'SecureBoot enabled'; then
  echo "Secure Boot is on, so the kernel would refuse NVIDIA's driver."
  echo "Switch it off in the laptop's BIOS, then run this again."
  exit 1
fi

if lsmod | grep -qE '^(nouveau|nova_core|nova_drm|nova) '; then
  say "Switching off the built-in driver"
  printf 'blacklist %s\n' nouveau nova nova_core nova_drm >/etc/modprobe.d/no-nouveau.conf
  echo 'options nouveau modeset=0' >>/etc/modprobe.d/no-nouveau.conf
  update-initramfs -u -k all
  echo
  echo "Now restart the host:  reboot"
  echo "Everything on it stops for a few minutes. Then run this script again."
  exit 0
fi

say "NVIDIA driver $VERSION"
if [ "$(cat /sys/module/nvidia/version 2>/dev/null)" = "$VERSION" ]; then
  echo "already running"
else
  apt-get update -qq
  # The headers let the driver build itself again after every kernel update.
  apt-get install -y -qq proxmox-default-headers "proxmox-headers-$(uname -r)" gcc make dkms pkg-config >/dev/null
  [ -f "$FILE" ] || curl -fL -o "$FILE.part" "$URL"
  [ -f "$FILE" ] || mv "$FILE.part" "$FILE"
  sh "$FILE" --silent --dkms --kernel-module-type=open --no-opengl-files --no-install-libglvnd ||
    { echo; echo "The driver didn't install. The last lines of /var/log/nvidia-installer.log say why."; exit 1; }
  modprobe nvidia
fi

say "Making the card available to containers at every start"
echo nvidia >/etc/modules-load.d/nvidia.conf
cat >/etc/systemd/system/nvidia-devices.service <<'EOF'
[Unit]
Description=Create the NVIDIA device files before the containers start
After=systemd-modules-load.service
Before=pve-guests.service

[Service]
Type=oneshot
ExecStart=/usr/bin/nvidia-modprobe -c 0 -u
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable nvidia-devices.service >/dev/null 2>&1
systemctl restart nvidia-devices.service
ls /dev/nvidia0 /dev/nvidiactl /dev/nvidia-uvm

nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader
echo "Next: ./proxmox/create-machines.sh ai"
