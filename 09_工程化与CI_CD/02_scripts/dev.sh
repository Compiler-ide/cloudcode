#!/usr/bin/env bash
# 本地一键开发：启动后端 + 前端开发服务器（Ctrl+C 全部退出）
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
API="$ROOT/03_业务服务集群/01_core_api"
WEB="$ROOT/01_客户端多端/01_web"

if [ ! -d "$API/.venv" ]; then
  echo "[dev] uv sync ..."
  (cd "$API" && uv sync)
fi
web_pid=""
cleanup() { [ -n "$web_pid" ] && kill "$web_pid" 2>/dev/null || true; }
trap cleanup EXIT

( cd "$WEB" && npm run dev -- --host 127.0.0.1 --port 5173 ) &
web_pid=$!

echo "[dev] backend  -> http://127.0.0.1:8000"
echo "[dev] frontend -> http://127.0.0.1:5173 (proxy /api,/ws -> 8000)"
cd "$API" && uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
