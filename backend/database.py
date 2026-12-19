import os
import re
from collections.abc import Generator, Mapping
from typing import Any

import bcrypt
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, URL, make_url
from sqlmodel import Session as SQLModelSession

from models import SQLModel


def build_database_url() -> str | URL:
    database_url = os.getenv("DATABASE_URL")
    if database_url:
        if make_url(database_url).get_backend_name() == "sqlite":
            raise ValueError("SQLite is not supported. Configure a MySQL or MariaDB DATABASE_URL.")
        return database_url
    return URL.create(
        "mysql+pymysql",
        username=os.getenv("DB_USER", "charoensup_app"),
        password=os.getenv("DB_PASSWORD", ""),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "3306")),
        database=os.getenv("DB_NAME", "charoensup"),
        query={"charset": "utf8mb4"},
    )


DATABASE_URL = build_database_url()
engine = create_engine(DATABASE_URL, pool_pre_ping=True)


class AppSession(SQLModelSession):
    def execute(
        self,
        statement: Any,
        params: Any = None,
        *,
        execution_options: Any = None,
        bind_arguments: Any = None,
        **kwargs: Any,
    ):
        if isinstance(statement, str):
            positional = () if params is None else params
            if isinstance(positional, Mapping):
                parameters = positional
            else:
                values = tuple(positional)
                count = statement.count("?")
                if count != len(values):
                    raise ValueError("SQL placeholder count does not match the provided parameters.")
                parts = statement.split("?")
                statement = "".join(
                    part + (f":p{index}" if index < count else "")
                    for index, part in enumerate(parts)
                )
                parameters = {f"p{index}": value for index, value in enumerate(values)}
            statement = text(statement)
            params = parameters

        options = dict(kwargs)
        if execution_options is not None:
            options["execution_options"] = execution_options
        if bind_arguments is not None:
            options["bind_arguments"] = bind_arguments
        return super().execute(statement, params, **options)


def get_db() -> Generator[AppSession, None, None]:
    with AppSession(engine) as session:
        yield session


def init_db(database_engine: Engine | None = None):
    SQLModel.metadata.create_all(database_engine if database_engine is not None else engine)


def ensure_admin(session: AppSession):
    user_count = session.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if user_count == 0:
        username = os.getenv("ADMIN_USERNAME", "").strip()
        password = os.getenv("ADMIN_PASSWORD", "")
        minimum_password_length = 5 if os.getenv("ALLOW_WEAK_ADMIN_PASSWORD") == "true" else 12
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,64}", username):
            raise RuntimeError("First run requires a valid ADMIN_USERNAME (3-64 letters, numbers, dots, underscores, or hyphens).")
        if len(password) < minimum_password_length or len(password) > 256:
            raise RuntimeError(
                "First run requires ADMIN_PASSWORD with at least "
                f"{minimum_password_length} characters and no more than 256 characters."
            )
        password_hash = bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=12)).decode()
        session.execute(
            "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, 'admin')",
            (username, "ผู้ดูแลระบบ", password_hash),
        )
        session.commit()

    active_admins = session.execute(
        "SELECT COUNT(*) FROM users WHERE role='admin' AND active=1"
    ).fetchone()[0]
    if active_admins == 0:
        raise RuntimeError("No active Admin account exists. Restore an Admin account before starting the server.")


def initialize_database():
    init_db()
    with AppSession(engine) as session:
        ensure_admin(session)
