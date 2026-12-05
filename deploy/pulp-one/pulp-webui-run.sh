#!/usr/bin/bash
set -euo pipefail

cd /opt/pulp-webui

# If WEBUI_PULP_PASSWORD was supplied without PULP_DEFAULT_ADMIN_PASSWORD,
# ensure Pulp's admin user exists with that password before starting WebUI.
if [ -n "${WEBUI_PULP_PASSWORD:-}" ]; then
  export PULP_SETTINGS=/etc/pulp/settings.py
  export DJANGO_SETTINGS_MODULE=pulpcore.app.settings
  export _TARGET_USER="${WEBUI_PULP_USERNAME:-admin}"
  export _NEW_PASS="${WEBUI_PULP_PASSWORD}"
  su -m pulp -s /bin/bash -c '/usr/local/bin/pulpcore-manager shell' <<'PY' || true
import os
from django.contrib.auth import get_user_model

U = get_user_model()
username = os.environ["_TARGET_USER"]
if not U.objects.filter(username=username).exists():
    u = U.objects.create_superuser(username=username, email="", password=os.environ["_NEW_PASS"])
    u.save()
PY
  unset _TARGET_USER _NEW_PASS
fi

exec /opt/pulp-webui/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8088
