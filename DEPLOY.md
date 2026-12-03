# Deploy to a VPS (Ubuntu/Debian) from GitHub

Needs a domain or subdomain pointing to the VPS IP (HTTPS is required for PWA install).

## 1. Push to GitHub (on your computer)
    cd installation-tracker
    git init && git add . && git commit -m "Installation tracker"
    git branch -M main
    git remote add origin https://github.com/YOUR_USER/YOUR_REPO.git
    git push -u origin main

## 2. First-time setup (on the VPS)
    sudo apt update && sudo apt install -y python3-venv git nginx certbot python3-certbot-nginx
    sudo mkdir -p /opt/installation-tracker && sudo chown $USER:$USER /opt/installation-tracker
    git clone https://github.com/YOUR_USER/YOUR_REPO.git /opt/installation-tracker
    cd /opt/installation-tracker
    python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
    cp .env.example .env && nano .env      # set SECRET_KEY, ADMIN_USERNAME, ADMIN_PASSWORD
    chmod 600 .env

    sed "s/__USER__/$USER/" deploy/tracker.service | sudo tee /etc/systemd/system/tracker.service
    sudo systemctl daemon-reload && sudo systemctl enable --now tracker

    sed "s/__DOMAIN__/tracker.yourdomain.com/" deploy/nginx.conf | sudo tee /etc/nginx/sites-available/tracker
    sudo ln -s /etc/nginx/sites-available/tracker /etc/nginx/sites-enabled/tracker
    sudo nginx -t && sudo systemctl reload nginx
    sudo certbot --nginx -d tracker.yourdomain.com

## 3. Update later
    ssh you@vps "/opt/installation-tracker/deploy/update.sh"

## Useful
    sudo systemctl status tracker
    journalctl -u tracker -f
    cp /opt/installation-tracker/data/tracker.db ~/tracker-backup.db   # backup
