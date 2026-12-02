#!/bin/bash
# ============================================================
# Slush Finder — Deploy Admin Panel
# Run this on your VPS inside /var/www/slushfinder
# ============================================================
set -e

echo "📁 Creating admin directories..."
mkdir -p app/admin
mkdir -p app/api/admin/submissions

echo "📋 Copying admin files..."
cp /tmp/admin-page.tsx       app/admin/page.tsx
cp /tmp/admin-api-route.ts   app/api/admin/submissions/route.ts

echo "🔑 Adding admin secret to .env.local..."
# ADMIN_SECRET is a SERVER-ONLY secret (no NEXT_PUBLIC_ — that would ship it to the browser).
# A random value is generated so there is never a known default password in the wild.
if ! grep -q "ADMIN_SECRET" .env.local 2>/dev/null; then
  SECRET="$(openssl rand -hex 24)"
  echo "" >> .env.local
  echo "# Admin panel secret (server-only; sent by the admin page as the x-admin-token header)" >> .env.local
  echo "ADMIN_SECRET=${SECRET}" >> .env.local
  echo "✅ A random ADMIN_SECRET was written to .env.local."
  echo "   Your admin password is that value — copy it from .env.local, or replace it with your own."
else
  echo "✅ ADMIN_SECRET already set in .env.local (left unchanged)."
fi

echo "🔨 Building..."
npm run build

echo "♻️  Reloading app..."
pm2 reload slushfinder

echo ""
echo "✅ Admin panel deployed!"
echo "Visit: https://yourdomain.com/admin"
echo "Password: Check your .env.local file"
