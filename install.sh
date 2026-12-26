#!/usr/bin/env bash
# 拍摄方案库网页版一键安装（在服务器上以 root 运行）
# 用法: bash install.sh <部署包zip下载地址>
set -e
ZIP_URL="$1"
if [ -z "$ZIP_URL" ]; then echo "用法: bash install.sh <zip下载地址>"; exit 1; fi
APP_DIR=/opt/shooting-plan-web
mkdir -p "$APP_DIR"
cd /tmp
echo "==> 下载部署包"
curl -fSL "$ZIP_URL" -o shooting-plan-web.zip
echo "==> 解压到 $APP_DIR"
if command -v unzip >/dev/null 2>&1; then
  unzip -o shooting-plan-web.zip -d /tmp/spw-extract >/dev/null
else
  python3 -c "import zipfile;zipfile.ZipFile('shooting-plan-web.zip').extractall('/tmp/spw-extract')"
fi
cp -r /tmp/spw-extract/shooting-plan-web/. "$APP_DIR/"
cd "$APP_DIR"
mkdir -p data
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "==> 检测到 Docker，用 docker compose 启动"
  docker compose up -d --build
  sleep 2
  echo "==> 生成 5 个邀请码（请保存好）"
  docker compose exec -T shooting-plan-web python3 server.py invite 5
else
  echo "==> 没检测到 Docker，用 Python + systemd 启动"
  command -v python3 >/dev/null 2>&1 || { echo "需要先装 python3"; exit 1; }
  cat > /etc/systemd/system/shooting-plan-web.service <<EOF
[Unit]
Description=Shooting Plan Web
After=network.target
[Service]
WorkingDirectory=$APP_DIR
Environment=PORT=8080
ExecStart=$(command -v python3) $APP_DIR/server.py
Restart=always
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now shooting-plan-web
  sleep 2
  echo "==> 生成 5 个邀请码（请保存好）"
  python3 server.py invite 5
fi
IP=$(curl -s --max-time 5 ifconfig.me || hostname -I | awk '{print $1}')
echo ""
echo "✅ 部署完成，打开 http://$IP:8080 用上面的邀请码注册"
echo "   若打不开，检查云服务器安全组/防火墙是否放行 8080 端口"
