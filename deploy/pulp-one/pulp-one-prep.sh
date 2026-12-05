#!/usr/bin/bash
set -euo pipefail

mkdir -p /etc/pulp /import /data

if [ ! -f /etc/pulp/settings.py ]; then
  echo "[oneshot] pulp-one-prep: generating default /etc/pulp/settings.py"
  python3 - <<'PY'
import os
import pathlib
import secrets

origin = (os.environ.get("PULP_CONTENT_ORIGIN") or "http://127.0.0.1:80").strip()
secret_key = secrets.token_hex(32)
content = (
    f"CONTENT_ORIGIN = {origin!r}\n"
    f"ANSIBLE_API_HOSTNAME = {origin!r}\n"
    f"ANSIBLE_CONTENT_HOSTNAME = {origin.rstrip('/') + '/pulp/content'!r}\n"
    "TOKEN_AUTH_DISABLED = True\n"
    f"SECRET_KEY = {secret_key!r}\n"
)
pathlib.Path("/etc/pulp/settings.py").write_text(content, encoding="utf-8")
PY
  chown pulp:pulp /etc/pulp/settings.py || true
  chmod 644 /etc/pulp/settings.py
fi
