from __future__ import annotations

from swarcraft.core.database import SQLiteDatabase


def test_database_enables_wal_and_busy_timeout(tmp_path):
    database = SQLiteDatabase(tmp_path / "test.sqlite3", busy_timeout_ms=12_345)
    database.initialize()

    connection = database.connect()
    try:
        journal_mode = connection.execute("PRAGMA journal_mode").fetchone()[0]
        busy_timeout = connection.execute("PRAGMA busy_timeout").fetchone()[0]
        foreign_keys = connection.execute("PRAGMA foreign_keys").fetchone()[0]
        migration_table = connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
        ).fetchone()
    finally:
        connection.close()

    assert journal_mode.lower() == "wal"
    assert busy_timeout == 12_345
    assert foreign_keys == 1
    assert migration_table is not None


def test_database_busy_timeout_is_applied_per_connection(tmp_path):
    database = SQLiteDatabase(tmp_path / "second.sqlite3", busy_timeout_ms=7_500)
    database.initialize()
    first = database.connect()
    second = database.connect()
    try:
        assert first.execute("PRAGMA busy_timeout").fetchone()[0] == 7_500
        assert second.execute("PRAGMA busy_timeout").fetchone()[0] == 7_500
    finally:
        first.close()
        second.close()


def test_invalid_busy_timeout_is_rejected(tmp_path):
    try:
        SQLiteDatabase(tmp_path / "invalid.sqlite3", busy_timeout_ms=0)
    except ValueError as exc:
        assert "positive" in str(exc)
    else:
        raise AssertionError("Expected a non-positive timeout to be rejected")


def test_connection_context_closes_handle(tmp_path):
    database = SQLiteDatabase(tmp_path / "closed.sqlite3")
    database.initialize()
    with database.connect() as connection:
        connection.execute("SELECT 1")
    try:
        connection.execute("SELECT 1")
    except Exception as exc:
        assert "closed" in str(exc).lower()
    else:
        raise AssertionError("Connection context manager must close the SQLite handle")
