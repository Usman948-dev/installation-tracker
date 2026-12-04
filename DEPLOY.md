# Deploy from GitHub to a VPS

For a VPS where Caddy already runs in Docker on ports 80/443.
Replace `YOUR_USER` and `tracker.example.com` with your own values.

## 1. Domain
Point a new name at the VPS IP: a new DuckDNS name, or an A record on a domain you own
(if the DNS is on Cloudflare, set it to "DNS only").

## 2. Push to GitHub (on your computer)
Create an empty **private** repository `installation-tracker` on github.com (no README), then:

    cd installation-tracker
    git init
    git add .
    git commit -m "Installation tracker"
    git branch -M main
    git remote add origin https://github.com/YOUR_USER/installation-tracker.git
    git push -u origin main

## 3. Give the VPS read access (SSH to the VPS as root)

    ssh-keygen -t ed25519 -f /root/.ssh/tracker_deploy -N ""
    cat /root/.ssh/tracker_deploy.pub

Copy that line to GitHub: repository > Settings > Deploy keys > Add deploy key.
Leave "Allow write access" off.

## 4. Clone and set up (VPS)

    GIT_SSH_COMMAND="ssh -i /root/.ssh/tracker_deploy" git clone git@github.com:YOUR_USER/installation-tracker.git /opt/installation-tracker
    git -C /opt/installation-tracker config core.sshCommand "ssh -i /root/.ssh/tracker_deploy"
    cd /opt/installation-tracker
    bash deploy/setup.sh

It asks for the admin password, then prints a Caddy block with the right IP and port.

## 5. Add it to Caddy (VPS)

    cp /root/ERP-Deploy/Caddyfile /root/Caddyfile.bak
    nano /root/ERP-Deploy/Caddyfile

Paste the printed block at the END, with your domain. Leave the other blocks as they are. Then
(use the container name setup.sh printed):

    docker exec CADDY_NAME caddy validate --config /etc/caddy/Caddyfile
    docker exec CADDY_NAME caddy reload --config /etc/caddy/Caddyfile

Reload only if validate succeeds. Open https://tracker.example.com and sign in as `admin`.
Add your people under **People**.

## Update later
On your computer: `git add . && git commit -m "change" && git push`. Then on the VPS:

    bash /opt/installation-tracker/deploy/update.sh

## Useful
    systemctl status tracker
    journalctl -u tracker -f
    # backup (safe while the app is running)
    python3 -c "import sqlite3; s=sqlite3.connect('/opt/installation-tracker/data/tracker.db'); d=sqlite3.connect('/root/tracker-backup.db'); s.backup(d); d.close()"

If you ever recreate the Docker network (`docker compose down` then `up`) and the site shows
502, run `bash deploy/setup.sh` again and update the IP in the Caddyfile if it changed.

If the site shows 502 and `ufw status` says active, allow Docker to reach the app:
`ufw allow from 172.16.0.0/12 to any port 8091 proto tcp`

## Without Docker (a fresh VPS)
`setup.sh` makes the app listen on 127.0.0.1:8091. Install Caddy from your distribution
(`apt install caddy`), add the same block to /etc/caddy/Caddyfile using `127.0.0.1:8091`,
then `systemctl reload caddy`.
