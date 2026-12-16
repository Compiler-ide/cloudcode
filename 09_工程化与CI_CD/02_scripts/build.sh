#!/usr/bin/env bash
# 构建前端 dist/（产物由后端直接托管）。若在 UNC/网络盘路径构建失败，可先复制到本地盘构建再复制回来。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WEB="$ROOT/01_客户端多端/01_web"

cd "$WEB"
if [ ! -d node_modules ]; then npm ci; fi
npx tsc --noEmit
npm run build
echo "[build] done -> $WEB/dist"
