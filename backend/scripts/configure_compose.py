"""Generate separate random PostgreSQL/JWT credentials in the ignored root .env."""
import argparse
import secrets
from pathlib import Path

from dotenv import dotenv_values, set_key

from app.core.config import ROOT_ENV_FILE


def configure(destination):
    values = dotenv_values(destination) if destination.exists() else {}
    destination.touch(exist_ok=True)
    for key in ("SLOTSYNC_DB_PASSWORD", "SLOTSYNC_API_DB_PASSWORD", "SLOTSYNC_WORKER_DB_PASSWORD", "SLOTSYNC_JWT_SECRET"):
        if not values.get(key):
            set_key(str(destination), key, secrets.token_urlsafe(48))
    print("Compose credentials are ready in the ignored environment file; values were not printed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, default=ROOT_ENV_FILE)
    configure(parser.parse_args().env_file.resolve())
