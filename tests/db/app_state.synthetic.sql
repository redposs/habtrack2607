-- NON-PRODUCTION DRAFT FIXTURE, NOT a Supabase migration.
-- Shape inferred only from the public client's select/upsert fields.
-- Does not establish the real schema, ownership, grants, RLS or constraints.
-- Run only in an authorized disposable test database. TEMP table, no live target.
create temporary table app_state_fixture (
    user_id uuid primary key,
    data jsonb not null,
    updated_at timestamptz not null
);
-- No production-compatible rewrite, auth policy, or persistence code in M0/M1.
