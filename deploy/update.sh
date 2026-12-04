#!/usr/bin/env bash
# Run on the VPS as root to pull the latest code from GitHub and restart.
set -euo pipefail
cd /opt/installation-tracker
git pull --ff-only
.venv/bin/pip install -r requirements.txt -q
systemctl restart tracker
echo "Updated and restarted."
