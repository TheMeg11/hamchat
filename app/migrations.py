"""Forward-only, versioned, idempotent migrations under a Postgres DDL lock.

Existing legacy additive migrations run first. Never drop business tables.
"""
from sqlalchemy import text

# Canonical, ordered list of every version this codebase records in
# ``schema_migrations``.  Forward-only: versions are never removed, because a
# deployed database keeps its row forever and older application images must
# keep working against the schema they already migrated.
MIGRATION_VERSIONS: tuple[str, ...] = (
    "20261128_commerce_v2",
    "20261209_overhaul_v1",
    "20261209_overhaul_v2",
    "20261128_hardening_v1",
    "20261210_anon_history",
    "20261210_live_balances",
    "20261211_anon_dm",
    "20261214_anon_envelope",
)

INDEXES = [
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_message_source ON chat_messages (source_key) WHERE source_key IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS ix_queue_fifo ON queue_entries (created_at, id)",
    "CREATE INDEX IF NOT EXISTS ix_chats_status_activity ON chats (status, last_activity_at)",
    "CREATE INDEX IF NOT EXISTS ix_chats_ended ON chats (ended_at)",
    "CREATE INDEX IF NOT EXISTS ix_bans_status_expiry ON bans (status, expires_at)",
    "CREATE INDEX IF NOT EXISTS ix_users_status_seen ON users (status, last_seen_at)",
    "CREATE INDEX IF NOT EXISTS ix_broadcast_status_schedule ON broadcasts (status, scheduled_for)",
    "CREATE INDEX IF NOT EXISTS ix_updates_created ON processed_updates (created_at)",
    "CREATE INDEX IF NOT EXISTS ix_recent_ended ON recent_pairs (ended_at)",
]

# 20261209_overhaul_v1: new columns on existing tables (added idempotently —
# checked against the live schema before every ALTER).
OVERHAUL_COLUMNS = (
    ("users", "pending_friend_invite", "VARCHAR(32)"),
    ("member_profiles", "name_emoji", "VARCHAR(16) DEFAULT ''"),
    ("member_profiles", "show_coin_gifts", "BOOLEAN DEFAULT TRUE"),
    ("member_profiles", "notify_games", "BOOLEAN DEFAULT TRUE"),
    ("member_profiles", "notify_friends", "BOOLEAN DEFAULT TRUE"),
    ("member_profiles", "notify_gifts", "BOOLEAN DEFAULT TRUE"),
    ("member_profiles", "notify_anon", "BOOLEAN DEFAULT TRUE"),
    ("user_pins", "admin_id", "INTEGER DEFAULT 0"),
    ("user_pins", "note", "TEXT DEFAULT ''"),
)


async def _overhaul_columns(conn, pg: bool) -> None:
    existing: dict[str, set[str]] = {}
    if pg:
        rows = await conn.execute(text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_name IN ('users', 'member_profiles', 'user_pins')"))
        for t, c in rows:
            existing.setdefault(t, set()).add(c)
    else:
        for table in ("users", "member_profiles", "user_pins"):
            rows = await conn.execute(text(f"PRAGMA table_info({table})"))
            existing[table] = {r[1] for r in rows}
    for table, column, ddl in OVERHAUL_COLUMNS:
        if column not in existing.get(table, set()):
            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


async def migrate(engine):
    async with engine.begin() as conn:
        pg = engine.dialect.name == "postgresql"
        if pg:
            await conn.execute(text("SELECT pg_advisory_xact_lock(71389203)"))
        await conn.execute(text("CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(64) PRIMARY KEY)"))
        applied = set((await conn.execute(text("SELECT version FROM schema_migrations"))).scalars())
        if "20261210_live_balances" not in applied:
            from . import db as _db_live
            columns = await conn.run_sync(_db_live._sync_columns, "chats")
            for name in ("balance_message_a", "balance_message_b"):
                if name not in columns:
                    await conn.execute(text(f"ALTER TABLE chats ADD COLUMN {name} BIGINT"))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_chat_latest_received ON chat_messages (chat_id, sender_id, id)"))
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261210_live_balances')"))
        if "20261210_anon_history" not in applied:
            from . import db as _db_anon
            await conn.run_sync(lambda sync: _db_anon.Base.metadata.create_all(
                sync, tables=[_db_anon.AnonMessage.__table__]))
            # Historical threads retained only the latest incoming text. Do not
            # invent older content or attribute replies to the original sender.
            # v2.18: the table carries msg_type/media_file_id now — the legacy
            # snapshot rows are text, so they are inserted with msg_type='text'.
            await conn.execute(text("""
                INSERT INTO anon_messages
                (thread_id, sender_id, recipient_id, text, msg_type, media_file_id,
                 status, is_reply, legacy_snapshot, created_at)
                SELECT t.id, t.sender_id, t.owner_id, t.last_text, 'text', NULL,
                       'legacy_snapshot', false, true, t.updated_at
                FROM anon_threads t WHERE t.last_text IS NOT NULL AND t.last_text <> ''
                AND NOT EXISTS (SELECT 1 FROM anon_messages m WHERE m.thread_id = t.id)
            """))
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261210_anon_history')"))
        if "20261211_anon_dm" not in applied:
            # v2.18: anonymous messages gained media support — the message kind
            # and the source-platform file id are kept with every record
            # (idempotent add-column, like the live_balances block above).
            # Runs AFTER the anon_history block so the table always exists.
            from . import db as _db_dm
            columns = await conn.run_sync(_db_dm._sync_columns, "anon_messages")
            for name, ddl in (("msg_type", "VARCHAR(16) NOT NULL DEFAULT 'text'"),
                              ("media_file_id", "VARCHAR(256)")):
                if name not in columns:
                    await conn.execute(text(f"ALTER TABLE anon_messages ADD COLUMN {name} {ddl}"))
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261211_anon_dm')"))
        if "20261214_anon_envelope" not in applied:
            from . import db as _db_envelope
            columns = await conn.run_sync(_db_envelope._sync_columns, "anon_messages")
            for name, ddl in (("opened_at", "TIMESTAMP"), ("media_payload", "JSON"),
                              ("confirmation_message_id", "BIGINT")):
                if name not in columns:
                    await conn.execute(text(f"ALTER TABLE anon_messages ADD COLUMN {name} {ddl}"))
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261214_anon_envelope')"))
        if "20261128_commerce_v2" not in applied:
            from . import db
            tables = [db.MemberProfile.__table__,db.ShopQuote.__table__,db.MemberGrant.__table__,
                db.PromoCode.__table__,db.PromoUse.__table__,db.TopicLink.__table__,
                db.ReconnectRequest.__table__,db.SocialGame.__table__]
            await conn.run_sync(lambda sync: db.Base.metadata.create_all(sync,tables=tables))
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261128_commerce_v2')"))
        if "20261209_overhaul_v1" not in applied:
            from . import db as _db_ov
            tables = [
                _db_ov.GiftEvent.__table__, _db_ov.FriendshipInvite.__table__,
                _db_ov.ReferralReward.__table__, _db_ov.ChatRequestPref.__table__,
                _db_ov.ChatQuestionLog.__table__, _db_ov.AdminNote.__table__,
                _db_ov.AdminTag.__table__, _db_ov.UserPin.__table__,
                _db_ov.LogExport.__table__, _db_ov.RetiredRefund.__table__,
            ]
            await conn.run_sync(lambda sync: _db_ov.Base.metadata.create_all(sync, tables=tables))
            await _overhaul_columns(conn, pg)
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261209_overhaul_v1')"))
        if "20261209_overhaul_v2" not in applied:
            # §35: user_pins gained admin_id/note (idempotent add-column).
            await _overhaul_columns(conn, pg)
            await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261209_overhaul_v2')"))
        if "20261128_hardening_v1" in applied:
            return
        for statement in INDEXES:
            await conn.execute(text(statement))
        if pg:
            # NOT VALID tolerates legacy rows; every NEW wallet write is checked.
            await conn.execute(text("""DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ck_user_nonnegative_balance') THEN
                    ALTER TABLE users ADD CONSTRAINT ck_user_nonnegative_balance CHECK (coin_balance >= 0) NOT VALID;
                END IF; END $$"""))
            # Separate a/b unique indexes don't prevent A in one chat and B in another.
            await conn.execute(text("""CREATE OR REPLACE FUNCTION guard_active_chat() RETURNS trigger AS $$
                BEGIN
                    PERFORM pg_advisory_xact_lock(71389, LEAST(NEW.user_a_id, NEW.user_b_id));
                    PERFORM pg_advisory_xact_lock(71389, GREATEST(NEW.user_a_id, NEW.user_b_id));
                    IF NEW.user_a_id = NEW.user_b_id OR EXISTS (
                        SELECT 1 FROM chats WHERE status='active' AND id <> COALESCE(NEW.id, -1)
                        AND (user_a_id IN (NEW.user_a_id, NEW.user_b_id) OR user_b_id IN (NEW.user_a_id, NEW.user_b_id))
                    ) THEN RAISE EXCEPTION 'user already has an active chat' USING ERRCODE='23505'; END IF;
                    RETURN NEW;
                END; $$ LANGUAGE plpgsql"""))
            await conn.execute(text("DROP TRIGGER IF EXISTS trg_active_chat ON chats"))
            await conn.execute(text("""CREATE TRIGGER trg_active_chat BEFORE INSERT OR UPDATE OF status,user_a_id,user_b_id ON chats
                FOR EACH ROW WHEN (NEW.status='active') EXECUTE FUNCTION guard_active_chat()"""))
        await conn.execute(text("INSERT INTO schema_migrations(version) VALUES ('20261128_hardening_v1')"))
