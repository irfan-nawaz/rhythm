# How Rhythm runs at home

Everything the homelab needs, from the Proxmox host up to Rhythm itself. The
guide that walks through it step by step:
https://claude.ai/artifact/F9M8DTZmdjhbiQG8eb4em2

| Folder or file | What it is | Runs on |
|---|---|---|
| `proxmox/cluster.fw` | the firewall between the networks | the Proxmox host |
| `proxmox/install-firewall.sh` | puts it in place, and undoes it if you get locked out | the Proxmox host |
| `proxmox/keys-only.sh` | closes SSH to passwords, and undoes it if you get locked out | the Proxmox host |
| `proxmox/create-machines.sh` | creates the containers and VMs | the Proxmox host |
| `proxmox/metrics.sh` | lets Prometheus see the host | the Proxmox host |
| `dns/setup.sh` | AdGuard Home | the `dns` container |
| `data/` | Postgres and two Valkeys, their backup and restore | the `data` container |
| `data/reader.sh` | a login that can look at the database and not change it | the `data` container |
| `k3s/install.sh` | Kubernetes on both nodes | the Proxmox host |
| `k3s/audit-policy.yaml` | what Kubernetes records about who did what | the cluster |
| `gpu/setup-host.sh` | NVIDIA's driver for the graphics card | the Proxmox host |
| `gpu/setup.sh` | Ollama with a small model that reads code | the `ai` container |
| `cluster/apps/` | one file for each thing Argo CD runs in the cluster | the cluster |
| `cluster/later/` | the same, for later stages: moving a file to `apps/` installs it | the cluster |
| `cluster/access/` | who may do what: one line per person | the cluster |
| `cluster/logs/` | the logs of every pod in one place | the cluster |
| `chart/` | Rhythm's Helm chart | the cluster |
| `seal.sh` | encrypts a secret so it can go in Git | your Mac |
| `login.sh` | makes a person's login for `kubectl` | your Mac |
| `release.sh` | makes the cluster run a version of Rhythm | GitHub Actions |

Two branches matter. `main` is what you write. `live` is what the cluster runs:
CI moves it after every merge, and `git log live` is the list of deploys.

No password, key or token is in this folder in plain text. The ones in
`cluster/secrets/` are encrypted, and only the cluster can read them.

Rhythm runs in two namespaces: `rhythm` for the API, the worker and the scheduler, with
their passwords, and `rhythm-web` for the web app, which has none. That's what keeps a
frontend developer's rights away from the backend.

The test of AI review agents on Rhythm's code is in [`review-lab/`](../review-lab/README.md).

## Rebuilding

The cluster holds nothing that isn't in Git, and the data lives outside it. The
commands run on the Proxmox host, in this folder, after a `git pull`, unless they
say Mac.

**One node**, for example `k3s-2`. First, on the Mac: `kubectl delete node k3s-2`

```bash
qm stop 122 && qm destroy 122 --purge
./proxmox/create-machines.sh k3s-2 && ./k3s/install.sh
```

**The whole cluster**

```bash
for id in 121 122; do qm stop $id; qm destroy $id --purge; done
./proxmox/create-machines.sh k3s-1 k3s-2 && ./k3s/install.sh
```

Then, on the Mac, step 2 of the guide's Stage 5. The logins from `login.sh` belonged to
the old cluster, so make new ones. Next, put the key back that
opens the files in `cluster/secrets/` (you saved it in Stage 6), and only then
start Argo CD with step 1 of Stage 6. It builds everything else.

```bash
kubectl create namespace sealed-secrets
kubectl apply -f ~/Downloads/sealed-secrets-key.yaml
```

**The `data` container.** In Proxmox, select it, then *Backup*, pick the newest and
choose *Restore*. Start it, and catch up from Cloudflare R2 to the last minute:

```bash
pct push 130 data/restore.sh /root/restore.sh
pct exec 130 -- bash /root/restore.sh real latest
```

People who may look at the database need `data/reader.sh` once more.

**Everything, because the laptop is lost.** You need two things from your password
manager: the passphrase of the backup, and `sealed-secrets-key.yaml`.

1. Install Proxmox, with the networks that the guide lists under *The finished setup*.
2. Stages 2 and 3 of the guide.
3. The database. `backup.sh existing` asks for the bucket, a key for it (make a new
   one in the Cloudflare dashboard) and the passphrase. The second `setup.sh` puts
   the new passwords into the old database, and the last line goes on backing up.

   ```bash
   ./proxmox/create-machines.sh data
   for file in setup backup restore; do pct push 130 data/$file.sh /root/$file.sh; done
   pct exec 130 -- bash /root/setup.sh
   pct exec 130 -- bash /root/backup.sh existing
   pct exec 130 -- bash /root/restore.sh real latest
   pct exec 130 -- bash /root/setup.sh
   pct exec 130 -- bash /root/backup.sh
   ```

4. The cluster: Stage 5, the key as above, and step 1 of Stage 6.
5. On the Mac, give the cluster the new passwords. A minute after the push, restart
   Rhythm with `kubectl -n rhythm rollout restart deployment`.

   ```bash
   ssh root@100.121.165.9 pct exec 130 -- cat /root/rhythm-data.env > /tmp/rhythm.env
   ./deploy/seal.sh rhythm rhythm-env --from-file /tmp/rhythm.env
   rm /tmp/rhythm.env
   git add deploy/cluster/secrets && git commit -m "New database passwords, sealed" && git push
   ```

6. Stage 8, steps 1 to 3, with the tunnel you already have.
