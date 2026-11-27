#!/bin/bash
set -e

echo "🔄 Mengambil update terbaru dari GitHub..."
git pull origin main

echo "📦 Menginstall dependencies (jika ada tambahan)..."
npm install

echo "🔨 Build TypeScript..."
npm run build

echo "🚀 Restart bot PM2..."
pm2 restart wa-ai-bot

echo "✅ Update selesai! Cek log dengan: pm2 logs wa-ai-bot"
