# Installation Timer (PWA)

Users sign in, press **Start installation**, then **Finish installation**. The server records
the start and finish times, so the duration is correct even if the phone sleeps or the page reloads.
Admins see time per person, every record, who is running right now, and can export CSV.

- Backend: FastAPI + SQLite (single file DB in `data/`)
- Frontend: plain HTML/CSS/JS PWA (installable, works over HTTPS)
- Roles: `admin` (dashboard, manage people) and `user` (timer)

## Run locally
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # set ADMIN_PASSWORD
set -a; source .env; set +a
uvicorn app.main:app --reload
# open http://localhost:8000
```

## Deploy
See DEPLOY.md.

## Tests
```bash
pip install pytest httpx
pytest -q
```
