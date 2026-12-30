#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: tools/preflight.sh [--fast | --e2e | --help]
  --fast  Ruff, pytest, frontend tests, temporary Vite build and secret scan (default).
  --e2e   Also start an isolated SQLite backend and preview, then run Playwright.
HELP
}

mode=${1:---fast}
if (( $# > 1 )); then usage >&2; exit 2; fi
case "$mode" in
  --help|-h) usage; exit 0 ;;
  --fast|--e2e) ;;
  *) usage >&2; exit 2 ;;
esac

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$root"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/travel-preflight.XXXXXXXX")
tmp=$(cd "$tmp" && pwd -P)
backend_pid=''
frontend_pid=''
cleanup() {
  local pid
  for pid in "$frontend_pid" "$backend_pid"; do
    if [[ -n "$pid" ]]; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

export PATH="$root/server/.venv/bin:$PATH"
export RUFF_CACHE_DIR="$tmp/ruff"
export APP_ENV=development JWT_SECRET=local-preflight-only JWT_ALGORITHM=HS256
export JWT_EXPIRE_MINUTES=10080 GEMINI_API_KEY=''
export DATABASE_URL="sqlite+aiosqlite:///$tmp/tests.db"
vite="$root/client/node_modules/.bin/vite"
failures=0
steps=0
SECONDS=0

step() {
  local label=$1 start=$SECONDS rc
  shift
  steps=$((steps + 1))
  if "$@"; then
    printf '✔ %s (%ss)\n' "$label" "$((SECONDS - start))"
  else
    rc=$?
    failures=$((failures + 1))
    printf '✘ %s (%ss, exit %s)\n' "$label" "$((SECONDS - start))" "$rc" >&2
    return "$rc"
  fi
}

in_dir() (cd "$1" && shift && exec "$@")
build_client() {
  in_dir client "$vite" build --configLoader native --outDir "$tmp/dist" --emptyOutDir
}

step 'Ruff lint' in_dir server ruff check app main.py scripts || :
step 'Ruff format' in_dir server ruff format --check app/tests scripts || :
step 'Smoke API redaction' in_dir server python -m doctest scripts/smoke_api.py || :
step 'pytest' in_dir server python -m pytest -q || :
# Giống job CI "Scan changed Python and React code" (lỗi gốc T-228 12/12: text(f"...") chỉ lộ ở CI).
if command -v semgrep >/dev/null 2>&1; then
  step 'Semgrep (diff với origin/main)' semgrep scan --config p/owasp-top-ten --config p/python --config p/react \
    --metrics=off --quiet --baseline-commit "$(git merge-base HEAD origin/main)" --error server/app client/src || :
fi
step 'Frontend tests' in_dir client npm test || :
step 'Vite build' build_client || :
step 'Bundle budget and static imports' env BUNDLE_BUDGET_BYTES=152000 node client/scripts/check-bundle.mjs "$tmp/dist" || :
if command -v gitleaks >/dev/null 2>&1; then
  step 'Gitleaks (staged)' gitleaks git --staged --config .gitleaks.toml --redact || :
  step 'Gitleaks (commit local)' gitleaks git --log-opts='HEAD --not --remotes=origin' \
    --config .gitleaks.toml --redact || :
else
  printf '⚠ Gitleaks chưa được cài. Bỏ qua bước quét secret local.\n' >&2
fi

choose_ports() {
  local ports
  ports=$(python - <<'PY'
import socket

with socket.socket() as backend, socket.socket() as frontend:
    backend.bind(("127.0.0.1", 0))
    frontend.bind(("127.0.0.1", 0))
    print(backend.getsockname()[1], frontend.getsockname()[1])
PY
  ) || return 1
  read -r backend_port frontend_port <<< "$ports"
  api="http://127.0.0.1:$backend_port"
  preview="http://127.0.0.1:$frontend_port"
}

wait_ready() {
  local pid=$1 url=$2 check=$3 deadline=$((SECONDS + 60))
  while (( SECONDS < deadline )) && kill -0 "$pid" 2>/dev/null; do
    if curl -fs --connect-timeout 1 --max-time 3 "$url" > "$tmp/response" &&
      python -c "$check" < "$tmp/response" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  printf 'Dịch vụ chưa sẵn sàng tại %s\n' "$url" >&2
  return 1
}

start_backend() {
  # Key AI rỗng như CI (e2e.yml): biến môi trường thắng server/.env, E2E không gọi AI thật tốn phí.
  (cd server && CORS_ORIGINS="$preview" DATABASE_URL="sqlite+aiosqlite:///$tmp/e2e.db" \
    AI_PROVIDER=gemini AI_API_KEY="" GEMINI_API_KEY="" \
    exec python -m uvicorn main:app --host 127.0.0.1 --port "$backend_port") &
  backend_pid=$!
  wait_ready "$backend_pid" "$api/health" \
    'import json, sys; assert json.load(sys.stdin)["status"] == "healthy"' || return 1
  wait_ready "$backend_pid" "$api/api/v1/places/search?limit=1" \
    'import json, sys; d = json.load(sys.stdin); assert d["total"] >= 1 and d["results"][0]["id"]'
}

start_preview() {
  # T-227: web gọi /api cùng origin; preview proxy /api sang backend E2E (cookie httpOnly first-party).
  (cd client && API_PROXY_TARGET="$api" exec "$vite" preview --configLoader native --outDir "$tmp/dist" \
    --host 127.0.0.1 --port "$frontend_port" --strictPort) &
  frontend_pid=$!
  wait_ready "$frontend_pid" "$preview/" 'import sys; assert "<div id=\"root\">" in sys.stdin.read()' || return 1
  # T-227: /api trên origin preview phải tới backend (JSON), không rơi vào index.html của SPA.
  wait_ready "$frontend_pid" "$preview/api/v1/places/search?limit=1" \
    'import json, sys; assert json.load(sys.stdin)["total"] >= 1'
}

run_playwright() {
  if [[ ! -x e2e/node_modules/.bin/playwright ]]; then
    # Worktree mới chưa có e2e/node_modules: tự cài đúng lockfile thay vì dừng (lỗi vặt PR #61).
    [[ -L e2e/node_modules ]] && rm e2e/node_modules
    printf 'Chưa có Playwright, đang cài theo e2e/package-lock.json…\n' >&2
    in_dir e2e npm ci --no-audit --no-fund >&2 || return 1
    in_dir e2e npx --no-install playwright install chromium >&2 || return 1
  fi
  # T-216/PR #140: a test that only passes on retry hid a real 404 (CI went red). Flaky = fail here.
  # T-220: spec gọi API trực tiếp đọc E2E_API_URL (mặc định :8000 = CI); preflight dùng cổng ngẫu nhiên.
  CI=1 VITE_GOOGLE_CLIENT_ID="${VITE_GOOGLE_CLIENT_ID:-e2e-google-client.apps.googleusercontent.com}" E2E_BASE_URL="$preview" E2E_API_URL="$api" in_dir e2e npx --no-install playwright test --fail-on-flaky-tests || {
    printf 'Báo cáo: %s/e2e/playwright-report/  |  Trace: %s/e2e/test-results/\n' "$root" "$root" >&2
    return 1
  }
}

# Máy tải nặng (phiên khác cũng chạy test) làm E2E nhạy thời gian đỏ giả: chờ tải 1 phút ≤ ngưỡng, tối đa 10 phút.
wait_low_load() {
  local max=${PREFLIGHT_MAX_LOAD:-$(getconf _NPROCESSORS_ONLN)} deadline=$((SECONDS + 600)) load
  while load=$(uptime | awk -F'load averages?: ' '{split($2, a, /[, ]+/); print a[1]}') &&
    awk -v l="$load" -v m="$max" 'BEGIN { exit !(l > m) }' && (( SECONDS < deadline )); do
    printf '⏳ Tải máy %s > %s, chờ 30s rồi đo lại…\n' "$load" "$max" >&2; sleep 30
  done
  printf 'Tải máy trước E2E: %s (ngưỡng %s)\n' "$load" "$max"
}

if [[ "$mode" == --e2e ]]; then
  wait_low_load
  if step 'Cổng E2E' choose_ports &&
    step 'Backend E2E' start_backend &&
    VITE_USE_BACKEND=true VITE_GOOGLE_CLIENT_ID="${VITE_GOOGLE_CLIENT_ID:-e2e-google-client.apps.googleusercontent.com}" step 'Vite build E2E' build_client &&
    step 'Vite preview' start_preview; then
    step 'Playwright' run_playwright || :
  fi
fi

printf 'Preflight %s: %s/%s bước đạt (%ss)\n' "$mode" "$((steps - failures))" "$steps" "$SECONDS"
(( failures == 0 ))
