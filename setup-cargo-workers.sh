#!/bin/bash
set -e

echo "=================================================="
echo "🚚 SETUP WORKER CARGO MULTI-AKUN (PORT 3001, 3002, 3003)"
echo "=================================================="

if [ ! -f ".env.adik" ]; then
  cp .env.adik.example .env.adik
  echo "✅ Membuat .env.adik (Port 3001, maks 4 nama)"
else
  echo "ℹ️  .env.adik sudah ada (dipertahankan)"
fi

if [ ! -f ".env.yusril" ]; then
  cp .env.yusril.example .env.yusril
  echo "✅ Membuat .env.yusril (Port 3002, maks 3 nama)"
else
  echo "ℹ️  .env.yusril sudah ada (dipertahankan)"
fi

if [ ! -f ".env.tazka" ]; then
  cp .env.tazka.example .env.tazka
  echo "✅ Membuat .env.tazka (Port 3003, maks 4 nama)"
else
  echo "ℹ️  .env.tazka sudah ada (dipertahankan)"
fi

echo "🔨 Build TypeScript..."
npm run build

echo "🚀 Menjalankan worker wa-cargo-adik (:3001), wa-cargo-yusril (:3002), & wa-cargo-tazka (:3003) di PM2..."
pm2 delete wa-cargo-adik 2>/dev/null || true
pm2 delete wa-cargo-yusril 2>/dev/null || true
pm2 delete wa-cargo-tazka 2>/dev/null || true

ENV_FILE=.env.adik pm2 start dist/index.js --name "wa-cargo-adik" --update-env
ENV_FILE=.env.yusril pm2 start dist/index.js --name "wa-cargo-yusril" --update-env
ENV_FILE=.env.tazka pm2 start dist/index.js --name "wa-cargo-tazka" --update-env

pm2 save

if command -v ufw &> /dev/null; then
  if sudo ufw status | grep -q "Status: active"; then
    echo "🔓 Membuka port 3001, 3002, dan 3003 di UFW..."
    sudo ufw allow 3001/tcp || true
    sudo ufw allow 3002/tcp || true
    sudo ufw allow 3003/tcp || true
  fi
fi

echo ""
echo "=================================================="
echo "✅ SELESAI! Keempat bot sekarang aktif di PM2:"
pm2 list
echo ""
echo "🌐 Akses Web Dashboard masing-masing:"
echo "   • Utama  : http://43.163.105.212:3000/"
echo "   • Adik   : http://43.163.105.212:3001/"
echo "   • Yusril : http://43.163.105.212:3002/"
echo "   • Tazka  : http://43.163.105.212:3003/"
echo ""
echo "⚠️  PENTING: Pastikan port 3001, 3002, dan 3003 juga dibuka di"
echo "    Tencent Cloud Console -> Firewall -> Add Rule (TCP 3001-3003)!"
echo "=================================================="
