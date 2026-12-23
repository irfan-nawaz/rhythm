#!/usr/bin/env bash
# Sets up the ai container: NVIDIA's libraries, and Ollama with a small model
# that can read code. On the Proxmox host, from the deploy folder:
#
#   pct push 140 /var/lib/vz/template/NVIDIA-Linux-x86_64-620.85.02.run /root/nvidia.run
#   pct push 140 gpu/setup.sh /root/setup.sh && pct exec 140 -- bash /root/setup.sh
#
# Safe to run again. Without a working graphics card Ollama uses the processor:
# the same answers, only slower.
set -euo pipefail

MODEL=${MODEL:-qwen3.5:4b-q4_K_M}
# How much the model can read at once, in tokens (a token is about 3/4 of a
# word). More needs more memory on the card.
CONTEXT=${CONTEXT:-16384}

say() { printf '\n== %s\n' "$*"; }

say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates zstd kmod unattended-upgrades >/dev/null

if [ -f /root/nvidia.run ]; then
  say "NVIDIA libraries"
  # Only the libraries. The driver itself belongs to the host, and both must
  # have the same version.
  sh /root/nvidia.run --silent --no-kernel-modules --no-opengl-files --no-install-libglvnd --no-x-check --no-nouveau-check
  rm /root/nvidia.run
fi
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader || echo "No graphics card here. Ollama will use the processor."

say "Ollama"
curl -fsSL https://ollama.com/install.sh | sh
mkdir -p /etc/systemd/system/ollama.service.d
cat >/etc/systemd/system/ollama.service.d/homelab.conf <<EOF
[Service]
# Answer the cluster and you. The firewall keeps everyone else out.
Environment=OLLAMA_HOST=0.0.0.0:11434
Environment=OLLAMA_CONTEXT_LENGTH=$CONTEXT
# Two settings that make the context fit in 4 GB.
Environment=OLLAMA_FLASH_ATTENTION=1
Environment=OLLAMA_KV_CACHE_TYPE=q8_0
Environment=OLLAMA_NUM_PARALLEL=1
Environment=OLLAMA_MAX_LOADED_MODELS=1
Environment=OLLAMA_KEEP_ALIVE=10m
EOF
systemctl daemon-reload
systemctl enable ollama >/dev/null 2>&1
systemctl restart ollama
for _ in $(seq 30); do curl -fsS http://127.0.0.1:11434/api/version >/dev/null 2>&1 && break; sleep 1; done

say "The model: $MODEL"
ollama pull "$MODEL"

say "A first question"
time ollama run "$MODEL" --think=false 'In one sentence: what does this JavaScript return? [3, 20, 100].sort()'
echo
echo "Where it runs, and how much it can read:"
ollama ps
