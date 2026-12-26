import os

import pytest

from app import db

TEST_DB = os.getenv("TEST_DATABASE_URL", "postgresql://sp:sp@localhost:5432/sp")


@pytest.fixture(autouse=True)
def clean_db(monkeypatch):
    """WARNING: wipes TEST_DATABASE_URL; never point it at real data."""
    monkeypatch.setenv("DATABASE_URL", TEST_DB)
    db.query("TRUNCATE tasks, seen, history, docs, drafts, events, plans, profiles, sprints, buddies, contacts, callers RESTART IDENTITY")