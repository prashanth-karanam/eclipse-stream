#!/usr/bin/env bash
set -e

REPO_URL="https://github.com/prashanth-karanam/eclipse-stream.git"
INSTALL_DIR="${HOME}/.eclipse-stream"

for cmd in git node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[Eclipse Stream] Error: '$cmd' is required but was not found in PATH." >&2
    exit 1
  fi
done

if [ -d "${INSTALL_DIR}/.git" ]; then
  echo "[Eclipse Stream] Updating existing installation in ${INSTALL_DIR}..."
  git -C "${INSTALL_DIR}" pull --ff-only || echo "[Eclipse Stream] Warning: git pull skipped."
else
  echo "[Eclipse Stream] Cloning repository to ${INSTALL_DIR}..."
  git clone "${REPO_URL}" "${INSTALL_DIR}"
fi

cd "${INSTALL_DIR}"

echo "[Eclipse Stream] Installing dependencies..."
npm install --no-audit --no-fund

(
  for _ in $(seq 1 30); do
    if (echo >/dev/tcp/127.0.0.1/3000) 2>/dev/null; then
      if command -v xdg-open >/dev/null 2>&1; then
        xdg-open "http://127.0.0.1:3000" >/dev/null 2>&1 || true
      elif command -v open >/dev/null 2>&1; then
        open "http://127.0.0.1:3000" >/dev/null 2>&1 || true
      fi
      break
    fi
    sleep 0.5
  done
) &

echo "[Eclipse Stream] Starting server at http://127.0.0.1:3000"
exec npm run dev
