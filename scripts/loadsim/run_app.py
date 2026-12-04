"""Run a HamChat checkout against the fake Bot API.
usage: run_app.py <repo_dir> <database_url> <port> [extra ENV=VALUE ...]"""
import os
import sys

repo, db_url, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
os.chdir(repo)
sys.path.insert(0, repo)
os.environ.update({
    "DATABASE_URL": db_url,
    "TELEGRAM_BOT_TOKEN": "111:SIMTG",
    "BALE_BOT_TOKEN": "222:SIMBALE",
    "PUBLIC_URL": "https://sim.example.com",
    "WEBHOOK_SECRET": "sim-webhook-secret-0123456789",
    "ENCRYPTION_KEY": "sim-encryption-key-0123456789abcdef",
    "BACKUP_PASSWORD": "Sim-Backup-Pass-1234567890",
    "ADMIN_TELEGRAM_IDS": "1",
    "ADMIN_BALE_IDS": "1",
    "ADMIN_PANEL_USERNAME": "simadmin",
    "ADMIN_PANEL_PASSWORD": "Sim-Admin-Password-123456",
})
for kv in sys.argv[4:]:
    k, _, v = kv.partition("=")
    os.environ[k] = v

import app.platform as P  # noqa: E402

FAKE = "http://127.0.0.1:9100"


def patch(cls, token):
    orig = cls.__init__

    def init(self, *a, **kw):
        orig(self, *a, **kw)
        self.api_base = f"{FAKE}/bot{token}/"
        self.file_base = f"{FAKE}/file/bot{token}/"
    cls.__init__ = init


patch(P.TelegramAdapter, "111:SIMTG")
patch(P.BaleAdapter, "222:SIMBALE")

import uvicorn  # noqa: E402
uvicorn.run("app.main:app", host="127.0.0.1", port=port, log_level="warning")
