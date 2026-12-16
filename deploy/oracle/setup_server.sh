#!/usr/bin/env bash
# TrustWeave backend on an Oracle Cloud Always Free Ampere A1 VM (Ubuntu 24.04, ARM64), free HTTPS via Caddy.
#
#   curl -fsSL https://raw.githubusercontent.com/aditya30690/TrustWeave/main/deploy/oracle/setup_server.sh -o setup.sh
#   bash setup.sh install     # once: Docker, Caddy, firewall, swap, code, image build (~30-60 min on 2 OCPUs)
#   bash setup.sh start       # after /etc/trustweave/backend.env has been filled in
#   bash setup.sh update      # later: pull the latest code from GitHub, rebuild, restart
#   bash setup.sh status      # health, container state, memory
#
# Secrets never go into this repository: they live only in /etc/trustweave/backend.env on the server (mode 600).
set -euo pipefail

APP_DIR=/opt/trustweave
ENV_FILE=/etc/trustweave/backend.env
SECRET_FILE=/etc/trustweave/proxy_secret
IMAGE=trustweave-backend
CONTAINER=trustweave
REPO=https://github.com/aditya30690/TrustWeave.git

public_ip() {
  curl -fsS --max-time 10 https://api.ipify.org || curl -fsS --max-time 10 https://ifconfig.me
}

install_packages() {
  sudo apt-get update
  sudo apt-get install -y docker.io git curl ca-certificates debian-keyring debian-archive-keyring apt-transport-https \
    iptables-persistent
  # Caddy >= 2.10 (official repository) is needed for Let's Encrypt IP-address certificates ("shortlived" profile).
  if ! command -v caddy >/dev/null || ! caddy version | grep -Eq '^v2\.(1[0-9]|[2-9][0-9])'; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update
    sudo apt-get install -y caddy
  fi
  sudo systemctl enable --now docker
}

open_firewall() {
  # Oracle's Ubuntu images reject everything except SSH in iptables, even when the VCN security list allows it.
  for port in 80 443; do
    if ! sudo iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null; then
      sudo iptables -I INPUT 5 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
    fi
  done
  sudo netfilter-persistent save
}

add_swap() {
  # Safety margin for the image build and model loading on a 12 GB VM (does not count as paid storage).
  if ! swapon --show | grep -q /swapfile; then
    sudo fallocate -l 4G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
    sudo swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
}

get_code() {
  if [ -d "$APP_DIR/.git" ]; then
    sudo git -C "$APP_DIR" pull --ff-only
  else
    sudo git clone --depth 1 "$REPO" "$APP_DIR"
  fi
}

build_image() {
  sudo docker build -t "$IMAGE" "$APP_DIR"
}

prepare_env_file() {
  sudo mkdir -p /etc/trustweave
  if [ ! -f "$ENV_FILE" ]; then
    sudo cp "$APP_DIR/deploy/oracle/backend.env.template" "$ENV_FILE"
  fi
  sudo chown root:root "$ENV_FILE"
  sudo chmod 600 "$ENV_FILE"
}

ensure_proxy_secret() {
  # Shared only between this server and Vercel (environment variable ORIGIN_SECRET). Created once, never in git.
  sudo mkdir -p /etc/trustweave
  if ! sudo test -s "$SECRET_FILE"; then
    openssl rand -hex 32 | sudo tee "$SECRET_FILE" >/dev/null
  fi
  sudo chown root:root "$SECRET_FILE"
  sudo chmod 600 "$SECRET_FILE"
}

configure_caddy() {
  local ip secret
  ip=$(public_ip)
  ensure_proxy_secret
  secret=$(sudo cat "$SECRET_FILE")
  sed -e "s/__PUBLIC_IP__/${ip}/g" -e "s/__PROXY_SECRET__/${secret}/g" "$APP_DIR/deploy/oracle/Caddyfile.template" \
    | sudo tee /etc/caddy/Caddyfile >/dev/null
  sudo chown root:caddy /etc/caddy/Caddyfile
  sudo chmod 640 /etc/caddy/Caddyfile
  sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  sudo systemctl enable caddy
  sudo systemctl restart caddy
  echo "HTTPS backend address: https://${ip}"
}

start_container() {
  if sudo grep -q 'REPLACE-' "$ENV_FILE"; then
    echo "Fill in every REPLACE-... value in $ENV_FILE first:  sudo nano $ENV_FILE" >&2
    exit 1
  fi
  sudo docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  # Port bound to 127.0.0.1 only: the API is reachable from the internet solely through Caddy (HTTPS).
  sudo docker run -d --name "$CONTAINER" --restart unless-stopped \
    --env-file "$ENV_FILE" -p 127.0.0.1:8000:7860 "$IMAGE"
  echo "Started. Models load in the background; check with: bash setup.sh status"
}

status() {
  sudo docker ps --filter "name=$CONTAINER" --format 'container: {{.Status}}'
  echo -n "local /health: "; curl -s --max-time 10 http://127.0.0.1:8000/health || echo "not answering yet"
  echo
  echo -n "local /health/ready: "; curl -s --max-time 20 http://127.0.0.1:8000/health/ready || echo "not answering yet"
  echo
  free -h | head -2
  sudo docker stats --no-stream --format 'container memory: {{.MemUsage}}  cpu: {{.CPUPerc}}' "$CONTAINER" 2>/dev/null || true
}

case "${1:-}" in
  install) install_packages; open_firewall; add_swap; get_code; build_image; prepare_env_file; configure_caddy
           echo "Next: sudo nano $ENV_FILE  (fill in the secrets), then: bash setup.sh start" ;;
  start)   start_container ;;
  update)  get_code; build_image; start_container ;;
  caddy)   configure_caddy ;;
  proxy-secret) ensure_proxy_secret; echo "Paste this into Vercel > Settings > Environment Variables as ORIGIN_SECRET:"
           sudo cat "$SECRET_FILE" ;;
  status)  status ;;
  logs)    sudo docker logs --tail 100 "$CONTAINER" ;;
  *)       echo "usage: bash setup.sh install|start|update|caddy|proxy-secret|status|logs" >&2; exit 2 ;;
esac
