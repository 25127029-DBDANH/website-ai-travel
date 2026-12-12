"""Generate app/db/schema.sql deterministically from ORM metadata (PostgreSQL dialect)."""

from __future__ import annotations

import sys
from pathlib import Path

from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from app.db.models import Base  # noqa: E402

SCHEMA_PATH = SERVER_DIR / "app" / "db" / "schema.sql"
HEADER_COMMENT = (
    "-- File sinh tự động từ app/db/models.py bằng scripts/dump_schema.py. Không sửa tay."
)


def render_schema_sql() -> str:
    """Compile CreateTable and CreateIndex DDL for all ORM models in stable dependency order."""
    dialect = postgresql.dialect()
    statements: list[str] = [HEADER_COMMENT]

    for table in Base.metadata.sorted_tables:
        table_ddl = str(CreateTable(table).compile(dialect=dialect)).strip()
        statements.append(f"{table_ddl};")
        for index in sorted(table.indexes, key=lambda idx: idx.name or ""):
            index_ddl = str(CreateIndex(index).compile(dialect=dialect)).strip()
            statements.append(f"{index_ddl};")

    return "\n\n".join(statements) + "\n"


def main() -> None:
    sql = render_schema_sql()
    if not SCHEMA_PATH.is_file() or SCHEMA_PATH.read_text(encoding="utf-8") != sql:
        SCHEMA_PATH.write_text(sql, encoding="utf-8")


if __name__ == "__main__":
    main()
