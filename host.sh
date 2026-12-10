#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/prashanth-karanam/eclipse-stream.git"
INSTALL_DIR="${HOME}/.eclipse-stream"
TOOLS_DIR="${HOME}/.eclipse-stream-tools"
DATA_DIR="${ECLIPSE_DATA_DIR:-${HOME}/.eclipse-stream-data}"
BASE_PORT="${PORT:-3000}"

mkdir -p "${DATA_DIR}"

if [ -d "${TOOLS_DIR}/node/bin" ]; then
  export PATH="${TOOLS_DIR}/node/bin:${PATH}"
fi

if ! command -v git >/dev/null 2>&1; then
  echo "[Eclipse Stream] Git not found; attempting automatic install..."
  if command -v brew >/dev/null 2>&1; then
    brew install git
  elif command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y git curl
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y git curl
  elif command -v pacman >/dev/null 2>&1; then
    sudo pacman -Sy --noconfirm git curl
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache git curl bash
  fi
  if ! command -v git >/dev/null 2>&1; then
    echo "[Eclipse Stream] Error: could not install 'git' automatically. Please install Git and retry." >&2
    exit 1
  fi
fi

NEED_NODE=1
if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "${NODE_MAJOR}" -ge 20 ]; then
    NEED_NODE=0
  fi
fi

if [ "${NEED_NODE}" -eq 1 ]; then
  echo "[Eclipse Stream] Node.js 20+ not found; downloading portable Node.js LTS..."
  OS_NAME="$(uname -s)"
  ARCH_NAME="$(uname -m)"
  case "${OS_NAME}" in
    Darwin) OS_TAG="darwin" ;;
    Linux)  OS_TAG="linux" ;;
    *) echo "[Eclipse Stream] Error: unsupported OS '${OS_NAME}'. Install Node.js 20+ manually." >&2; exit 1 ;;
  esac
  case "${ARCH_NAME}" in
    x86_64|amd64) ARCH_TAG="x64" ;;
    arm64|aarch64) ARCH_TAG="arm64" ;;
    *) echo "[Eclipse Stream] Error: unsupported CPU arch '${ARCH_NAME}'. Install Node.js 20+ manually." >&2; exit 1 ;;
  esac

  NODE_VER="$(curl -fsSL https://nodejs.org/dist/index.json | grep -oE '"version":"v2[24]\.[0-9]+\.[0-9]+"' | head -n 1 | cut -d'"' -f4)"
  if [ -z "${NODE_VER}" ]; then
    NODE_VER="$(curl -fsSL https://nodejs.org/dist/index.json | grep -oE '"version":"v2[0-9]\.[0-9]+\.[0-9]+"' | head -n 1 | cut -d'"' -f4)"
  fi
  if [ -z "${NODE_VER}" ]; then
    echo "[Eclipse Stream] Error: could not determine Node.js LTS download URL." >&2
    exit 1
  fi

  mkdir -p "${TOOLS_DIR}"
  TMP_TGZ="$(mktemp)"
  curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-${OS_TAG}-${ARCH_TAG}.tar.gz" -o "${TMP_TGZ}"
  rm -rf "${TOOLS_DIR}/node-tmp" "${TOOLS_DIR}/node"
  mkdir -p "${TOOLS_DIR}/node-tmp"
  tar -xzf "${TMP_TGZ}" -C "${TOOLS_DIR}/node-tmp"
  rm -f "${TMP_TGZ}"
  mv "${TOOLS_DIR}/node-tmp/node-${NODE_VER}-${OS_TAG}-${ARCH_TAG}" "${TOOLS_DIR}/node"
  rm -rf "${TOOLS_DIR}/node-tmp"
  export PATH="${TOOLS_DIR}/node/bin:${PATH}"
fi

REPO_UPDATED=0

if [ -d "${INSTALL_DIR}" ] && [ ! -d "${INSTALL_DIR}/.git" ]; then
  echo "[Eclipse Stream] Cleaning incomplete directory ${INSTALL_DIR}..."
  rm -rf "${INSTALL_DIR}"
fi

if [ ! -d "${INSTALL_DIR}" ]; then
  echo "[Eclipse Stream] Cloning Eclipse Stream..."
  git clone --depth 1 --single-branch --branch main "${REPO_URL}" "${INSTALL_DIR}"
  REPO_UPDATED=1
elif [ "${ECLIPSE_FAST_LAUNCH:-0}" = "1" ] && [ -f "${INSTALL_DIR}/node_modules/tsx/dist/cli.mjs" ] && [ -f "${INSTALL_DIR}/dist/index.html" ]; then
  :
else
  echo "[Eclipse Stream] Checking for updates..."
  HEAD_BEFORE="$(git -C "${INSTALL_DIR}" rev-parse HEAD 2>/dev/null || true)"
  if git -C "${INSTALL_DIR}" fetch --depth 1 origin main >/dev/null 2>&1; then
    HEAD_AFTER="$(git -C "${INSTALL_DIR}" rev-parse origin/main 2>/dev/null || true)"
    if [ "${HEAD_BEFORE}" != "${HEAD_AFTER}" ]; then
      git -C "${INSTALL_DIR}" reset --hard origin/main
      REPO_UPDATED=1
    fi
  else
    if [ -f "${INSTALL_DIR}/node_modules/tsx/dist/cli.mjs" ] && [ -f "${INSTALL_DIR}/dist/index.html" ]; then
      echo "[Eclipse Stream] Offline or update check failed; using local copy."
    else
      echo "[Eclipse Stream] Error: network error and no complete local install exists." >&2
      exit 1
    fi
  fi
fi

cd "${INSTALL_DIR}"

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    node -e "const fs=require('fs'),c=require('crypto');console.log(c.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'))" "$1"
  fi
}

PKG_HASH="$(hash_file package.json)"
INSTALL_MARKER="node_modules/.eclipse-install-hash"
NEED_INSTALL=0
if [ ! -f "node_modules/tsx/dist/cli.mjs" ] || [ ! -f "node_modules/vite/bin/vite.js" ] || [ ! -f "${INSTALL_MARKER}" ]; then
  NEED_INSTALL=1
elif [ "$(cat "${INSTALL_MARKER}" 2>/dev/null || true)" != "${PKG_HASH}" ]; then
  NEED_INSTALL=1
fi

if [ "${NEED_INSTALL}" -eq 1 ]; then
  echo "[Eclipse Stream] Installing dependencies..."
  if ! npm install --no-audit --no-fund --no-package-lock || [ ! -f "node_modules/tsx/dist/cli.mjs" ]; then
    echo "[Eclipse Stream] Retrying clean dependency install..."
    rm -rf node_modules
    npm install --no-audit --no-fund --no-package-lock
  fi
  printf '%s' "${PKG_HASH}" > "${INSTALL_MARKER}"
fi

HEAD_SHA="$(git -C "${INSTALL_DIR}" rev-parse HEAD 2>/dev/null || true)"
BUILD_MARKER="dist/.eclipse-build-sha"
if [ ! -f "dist/index.html" ] || [ ! -f "dist/favicon.ico" ] || [ ! -f "${BUILD_MARKER}" ] || [ "$(cat "${BUILD_MARKER}" 2>/dev/null || true)" != "${HEAD_SHA}" ]; then
  echo "[Eclipse Stream] Building app bundle..."
  npm run build
  if [ -n "${HEAD_SHA}" ]; then
    printf '%s' "${HEAD_SHA}" > "${BUILD_MARKER}"
  fi
fi

is_eclipse_running() {
  node -e "fetch('http://127.0.0.1:'+process.argv[1]+'/api/health').then(r=>r.json()).then(d=>process.exit(d&&d.ok&&d.app==='eclipse-stream'?0:1)).catch(()=>process.exit(1))" "$1" >/dev/null 2>&1
}

is_port_busy() {
  node -e "const net=require('net');const s=net.createConnection({host:'127.0.0.1',port:+process.argv[1]});s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),300)" "$1" >/dev/null 2>&1
}

open_app_window() {
  local url="http://127.0.0.1:$1"
  for b in google-chrome chromium chromium-browser brave-browser microsoft-edge; do
    if command -v "$b" >/dev/null 2>&1; then
      nohup "$b" --app="$url" >/dev/null 2>&1 &
      return 0
    fi
  done
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open -a "Google Chrome" --args --app="$url" >/dev/null 2>&1 || open "$url" >/dev/null 2>&1 || true
  fi
}

PID_FILE="${DATA_DIR}/server.pid"
TARGET_PORT=""

for p in $(seq "${BASE_PORT}" $((BASE_PORT + 20))); do
  if is_eclipse_running "$p"; then
    if [ "${REPO_UPDATED}" -eq 1 ] && [ -f "${PID_FILE}" ]; then
      OLD_PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
      if [ -n "${OLD_PID}" ]; then
        kill "${OLD_PID}" >/dev/null 2>&1 || true
        sleep 1
      fi
      if ! is_port_busy "$p"; then
        TARGET_PORT="$p"
        break
      fi
    else
      echo "[Eclipse Stream] Already running at http://127.0.0.1:${p}"
      open_app_window "$p"
      exit 0
    fi
  elif ! is_port_busy "$p"; then
    TARGET_PORT="$p"
    break
  fi
done

if [ -z "${TARGET_PORT}" ]; then
  echo "[Eclipse Stream] Error: no free port between ${BASE_PORT} and $((BASE_PORT + 20))." >&2
  exit 1
fi

echo "[Eclipse Stream] Starting server at http://127.0.0.1:${TARGET_PORT}..."
PORT="${TARGET_PORT}" HOST="0.0.0.0" NODE_ENV="production" \
  nohup node node_modules/tsx/dist/cli.mjs server.ts > "${DATA_DIR}/server.out.log" 2> "${DATA_DIR}/server.err.log" &
SERVER_PID=$!
printf '%s' "${SERVER_PID}" > "${PID_FILE}"

for _ in $(seq 1 80); do
  if ! kill -0 "${SERVER_PID}" >/dev/null 2>&1; then
    echo "[Eclipse Stream] Server exited unexpectedly:" >&2
    tail -n 15 "${DATA_DIR}/server.err.log" >&2 || true
    exit 1
  fi
  if is_eclipse_running "${TARGET_PORT}"; then
    echo "[Eclipse Stream] Running at http://127.0.0.1:${TARGET_PORT}"
    open_app_window "${TARGET_PORT}"
    exit 0
  fi
  sleep 0.25
done

echo "[Eclipse Stream] Error: server did not respond in time." >&2
exit 1
