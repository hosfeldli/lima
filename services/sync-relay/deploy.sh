#!/bin/bash
# Deploys Lima's sync relay to one small Compute Engine VM. Run by hand,
# only when Liam decides to; nothing runs it automatically. Safe to run
# again: each step skips what already exists, and a re-run updates relay.py.
#
#   services/sync-relay/deploy.sh                 # the VM, its address, the relay
#   SYNC_HOST=sync.example.com services/sync-relay/deploy.sh
#
# What it sets up:
#   - an e2-micro VM (Debian 12, 30 GB standard disk) in us-east1, which
#     Google's free tier covers, with a static external address;
#   - a firewall rule for 80 and 443 only (80 for the Let's Encrypt check);
#     SSH goes through IAP, not the open internet;
#   - Python 3 and Caddy from Debian's packages; relay.py in
#     /opt/lima-sync-relay, the hardened systemd unit, and the Caddyfile;
#   - daily snapshots of the disk are not made: the relay holds only sealed
#     copies of what the Macs keep themselves, so losing it loses nothing.
#
# After the first run, point SYNC_HOST's DNS A record at the address it
# prints; Caddy gets a certificate on its own once the name resolves. Lima
# talks to https://$SYNC_HOST (RelayTransport.defaultURL in
# native/Sources/LimaRuntime/SyncRelay.swift).
set -euo pipefail

PROJECT="${PROJECT:-stem-471602}"
REGION="${REGION:-us-east1}"
ZONE="${ZONE:-us-east1-b}"
VM="${VM:-lima-sync-relay}"
ADDRESS="${VM}-ip"
SYNC_HOST="${SYNC_HOST:-sync.lima.liamhosfeld.com}"
HERE="$(cd "$(dirname "$0")" && pwd)"

gcloud config set project "$PROJECT" >/dev/null
gcloud services enable compute.googleapis.com iap.googleapis.com

# 1. A static address.
if ! gcloud compute addresses describe "$ADDRESS" --region="$REGION" >/dev/null 2>&1; then
  gcloud compute addresses create "$ADDRESS" --region="$REGION" --network-tier=STANDARD
fi
IP="$(gcloud compute addresses describe "$ADDRESS" --region="$REGION" --format='value(address)')"

# 2. Firewall: the web, and SSH from IAP's range only.
if ! gcloud compute firewall-rules describe lima-sync-relay-web >/dev/null 2>&1; then
  gcloud compute firewall-rules create lima-sync-relay-web --direction=INGRESS --action=ALLOW \
    --rules=tcp:80,tcp:443 --target-tags=lima-sync-relay --source-ranges=0.0.0.0/0
fi
if ! gcloud compute firewall-rules describe lima-sync-relay-iap-ssh >/dev/null 2>&1; then
  gcloud compute firewall-rules create lima-sync-relay-iap-ssh --direction=INGRESS --action=ALLOW \
    --rules=tcp:22 --target-tags=lima-sync-relay --source-ranges=35.235.240.0/20
fi

# 3. The VM: small, no service account (it calls no Google API), Shielded VM.
if ! gcloud compute instances describe "$VM" --zone="$ZONE" >/dev/null 2>&1; then
  gcloud compute instances create "$VM" --zone="$ZONE" --machine-type=e2-micro \
    --image-family=debian-12 --image-project=debian-cloud --boot-disk-size=30GB --boot-disk-type=pd-standard \
    --address="$IP" --network-tier=STANDARD --tags=lima-sync-relay --no-service-account --no-scopes \
    --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
    --metadata=enable-oslogin=TRUE
  sleep 30
fi

# 4. The relay, its unit and Caddy.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp "$HERE/relay.py" "$HERE/lima-sync-relay.service" "$STAGE/"
sed "s/SYNC_HOST/$SYNC_HOST/" "$HERE/Caddyfile" > "$STAGE/Caddyfile"
gcloud compute scp --zone="$ZONE" --tunnel-through-iap "$STAGE/relay.py" "$STAGE/lima-sync-relay.service" "$STAGE/Caddyfile" "$VM:/tmp/"
gcloud compute ssh "$VM" --zone="$ZONE" --tunnel-through-iap --command='set -euo pipefail
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 caddy unattended-upgrades
  sudo install -d -m 0755 /opt/lima-sync-relay
  sudo install -m 0644 /tmp/relay.py /opt/lima-sync-relay/relay.py
  sudo install -m 0644 /tmp/lima-sync-relay.service /etc/systemd/system/lima-sync-relay.service
  sudo install -m 0644 /tmp/Caddyfile /etc/caddy/Caddyfile
  # No journald copies of request data: the relay logs nothing per request,
  # and journald keeps what little it logs for two weeks at most.
  sudo mkdir -p /etc/systemd/journald.conf.d
  printf "[Journal]\nMaxRetentionSec=14day\n" | sudo tee /etc/systemd/journald.conf.d/lima.conf >/dev/null
  sudo systemctl restart systemd-journald
  sudo systemctl daemon-reload
  sudo systemctl enable --now lima-sync-relay
  sudo systemctl restart lima-sync-relay
  sudo systemctl reload caddy || sudo systemctl restart caddy
  rm -f /tmp/relay.py /tmp/lima-sync-relay.service /tmp/Caddyfile
  # The unit was just restarted: give it a few seconds to listen.
  for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS http://127.0.0.1:8080/v1/health && exit 0; sleep 1; done; exit 1'

echo
echo "The relay runs on $VM ($IP)."
echo "Point $SYNC_HOST (A record) at $IP; Caddy then gets its certificate."
echo "Check: curl https://$SYNC_HOST/v1/health"
