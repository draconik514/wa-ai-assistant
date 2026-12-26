#!/bin/bash
set -e

echo "🔄 Mengambil update terbaru dari GitHub..."
git pull origin main

echo "📦 Menginstall dependencies (jika ada tambahan)..."
npm install

echo "🔨 Build TypeScript..."
npm run build

echo "🚀 Restart semua bot PM2 yang aktif..."
pm2 restart wa-ai-bot --update-env || true
pm2 restart wa-cargo-adik --update-env 2>/dev/null || true
pm2 restart wa-cargo-yusril --update-env 2>/dev/null || true
pm2 restart wa-cargo-tazka --update-env 2>/dev/null || true

echo "✅ Update selesai! Cek status dengan: pm2 list"
