-- Synthetic reconstruction of metadata only, never actual app_state rows.
create table public.app_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.app_state enable row level security;
create policy "Users can manage their own data" on public.app_state for all to public
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.app_state from public, anon, authenticated, service_role;
grant all on public.app_state to authenticated;
grant truncate on public.app_state to anon, service_role;
