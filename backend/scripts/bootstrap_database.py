"""Docker one-shot migration and runtime-login provisioning; no seed on startup."""
import os

from alembic import command
from alembic.config import Config

from app.core.config import get_settings
from scripts.provision_runtime import provision


def main():
    api_password = os.environ["SLOTSYNC_API_DB_PASSWORD"]
    worker_password = os.environ["SLOTSYNC_WORKER_DB_PASSWORD"]
    command.upgrade(Config("alembic.ini"), "head")
    provision(get_settings().maintenance_database_url, api_password, worker_password)
    print("Migrations and non-owner runtime logins are ready")


if __name__ == "__main__":
    main()
