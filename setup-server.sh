#!/usr/bin/env bash
# Ubuntu 22.04 / 24.04 서버 첫 세팅 (ARM64 서버 권장: 오라클 Ampere, Hetzner CAX)
# 사용법: sudo bash setup-server.sh
set -e

echo "[1/4] 패키지 설치"
apt-get update
apt-get install -y ca-certificates curl adb "linux-modules-extra-$(uname -r)" || \
  apt-get install -y ca-certificates curl adb

echo "[2/4] 안드로이드(redroid)용 커널 모듈"
modprobe binder_linux devices="binder,hwbinder,vndbinder"
echo "binder_linux" > /etc/modules-load.d/redroid.conf
echo 'options binder_linux devices="binder,hwbinder,vndbinder"' > /etc/modprobe.d/redroid.conf
ls /dev/binder* >/dev/null 2>&1 || grep -q binder /proc/filesystems || {
  echo "!! binder 모듈을 못 켰어요. 이 서버 커널은 redroid를 지원하지 않아요."; exit 1; }

echo "[3/4] Docker 설치"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

echo "[4/4] 방화벽 (웹만 열기)"
if command -v ufw >/dev/null; then
  ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp
fi

echo "완료! 이제: cp .env.example .env → .env 수정 → docker compose up -d --build"
