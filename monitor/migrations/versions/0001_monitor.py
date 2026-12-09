"""Initial monitoring database, including existing development installations."""

from alembic import op
import sqlalchemy as sa

revision = "0001_monitor"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    schema = sa.MetaData()
    sa.Table(
        "samples",
        schema,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("mode", sa.String, index=True),
        sa.Column("seq", sa.BigInteger),
        sa.Column("time", sa.Float, index=True),
        sa.Column("data", sa.JSON),
        sa.UniqueConstraint("mode", "seq"),
    )
    sa.Table(
        "alerts",
        schema,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("mode", sa.String, index=True),
        sa.Column("time", sa.Float),
        sa.Column("signal", sa.String),
        sa.Column("level", sa.String),
        sa.Column("status", sa.String),
    )
    sa.Table(
        "config",
        schema,
        sa.Column("key", sa.String, primary_key=True),
        sa.Column("value", sa.JSON),
    )
    schema.create_all(op.get_bind())


def downgrade():
    for name in ("alerts", "samples", "config"):
        op.drop_table(name)
