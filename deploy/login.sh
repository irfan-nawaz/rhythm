#!/usr/bin/env bash
# Makes a login for one person, for kubectl and k9s. On your Mac, as the admin:
#
#   ./deploy/login.sh NAME          works for 30 days
#   ./deploy/login.sh NAME 7        works for 7 days
#
# It writes NAME.kubeconfig in the current folder. The file proves who the person
# is, and nothing more: what they may do is their line in
# deploy/cluster/access/values.yaml. Handle it like a password, and delete your
# copy once they have it.
set -euo pipefail

if ! [[ ${1:-} =~ ^[a-z][a-z0-9]*$ && ${2:-30} =~ ^[1-9][0-9]*$ ]]; then sed -n '2,10p' "$0" | cut -c3-; exit 1; fi
name=$1 days=${2:-30}
file=$name.kubeconfig
people=$(dirname "$0")/cluster/access/values.yaml
role=$(sed -nE "s/^  $name: *([a-z]+).*/\1/p" "$people")
# The namespace kubectl looks in unless told otherwise.
case $role in frontend) namespace=rhythm-web ;; *) namespace=rhythm ;; esac

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The private key is made here and never leaves this file. Kubernetes only signs
# the name that goes with it.
openssl ecparam -name prime256v1 -genkey -noout -out "$work/key"
openssl req -new -key "$work/key" -subj "/CN=$name" -out "$work/request"
kubectl delete csr "login-$name" --ignore-not-found >/dev/null
kubectl create -f - >/dev/null <<END
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata:
  name: login-$name
spec:
  signerName: kubernetes.io/kube-apiserver-client
  usages: [client auth]
  expirationSeconds: $((days * 86400))
  request: $(openssl base64 -A -in "$work/request")
END
kubectl certificate approve "login-$name" >/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do
  kubectl get csr "login-$name" -o jsonpath='{.status.certificate}' | openssl base64 -d -A >"$work/certificate"
  [ -s "$work/certificate" ] && break
  sleep 1
done
kubectl delete csr "login-$name" >/dev/null
[ -s "$work/certificate" ] || { echo "Kubernetes didn't sign the login. Nothing was written."; exit 1; }

cluster() { kubectl config view --raw --minify --flatten -o "jsonpath={.clusters[0].cluster.$1}"; }
cluster certificate-authority-data | openssl base64 -d -A >"$work/ca"
rm -f "$file"
config() { kubectl config --kubeconfig "$file" "$@" >/dev/null; }
config set-cluster homelab --server "$(cluster server)" --certificate-authority "$work/ca" --embed-certs
config set-credentials "$name" --client-certificate "$work/certificate" --client-key "$work/key" --embed-certs
config set-context homelab --cluster homelab --user "$name" --namespace "$namespace"
config use-context homelab

echo "$file works until $(openssl x509 -noout -enddate -in "$work/certificate" | cut -d= -f2)."
if [ -n "$role" ]; then
  echo "$name is \"$role\" in ${people#./}."
else
  echo "$name may not do anything yet: add the line \"  $name: ROLE\" to ${people#./}, commit and push."
fi
echo "Try it:  kubectl --kubeconfig $file get pods"
