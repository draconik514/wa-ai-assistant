#!/bin/bash
set -e

echo "============================================"
echo "🚀 SETUP WA AI ASSISTANT DI UBUNTU VPS"
echo "============================================"

echo "1. Update sistem & install unzip + curl..."
sudo apt-get update -y
sudo apt-get install -y curl unzip

echo "2. Install Node.js 22 LTS..."
if ! command -v node &> /dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
echo "Node version: $(node -v)"
echo "NPM version: $(npm -v)"

echo "3. Install PM2 (Process Manager 24/7)..."
if ! command -v pm2 &> /dev/null; then
  sudo npm install -g pm2
fi

echo "4. Install dependencies & build TypeScript..."
npm install
npm run build

echo "5. Menjalankan bot di PM2 & pasang auto-clean log..."
pm2 delete wa-ai-bot 2>/dev/null || true
pm2 start dist/index.js --name "wa-ai-bot"
pm2 install pm2-logrotate 2>/dev/null || true
pm2 set pm2-logrotate:max_size 10M 2>/dev/null || true
pm2 set pm2-logrotate:retain 3 2>/dev/null || true
pm2 save

echo ""
echo "============================================"
echo "✅ SELESAI! Bot sekarang berjalan di PM2!"
echo "Ketik perintah ini untuk melihat log / scan QR:"
echo "  pm2 logs wa-ai-bot"
echo "============================================"
