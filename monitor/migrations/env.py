from alembic import context
from monitor.app import db, meta

with db.connect() as connection:
    context.configure(
        connection=connection,
        target_metadata=meta,
        render_as_batch=connection.dialect.name == "sqlite",
    )
    with context.begin_transaction():
        context.run_migrations()
