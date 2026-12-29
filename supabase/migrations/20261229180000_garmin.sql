-- Zugang zu Garmin je Nutzer. Den Schlüssel liest und schreibt nur die Funktion garmin-sync.
create table public.health_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  api_key text not null,
  synced jsonb not null default '{}'::jsonb,   -- je Datenart der letzte vollständig abgerufene Tag
  synced_at timestamptz,
  key_error boolean not null default false,    -- Garmin nimmt den Schlüssel nicht mehr an
  connected_at timestamptz not null default now()
);
alter table public.health_connections enable row level security;
revoke all on public.health_connections from anon, authenticated;
grant select (user_id, synced_at, key_error, connected_at) on public.health_connections to authenticated;
grant all on public.health_connections to service_role;
create policy "Eigene Verbindung lesen" on public.health_connections
  for select to authenticated using ((select auth.uid()) = user_id);

-- Messwerte. data enthält die Felder für die App, raw die unveränderte Antwort von Garmin.
create table public.health_data (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('activity','sleep','hrv','steps','stress')),
  id text not null,                            -- Aktivitäts-ID, sonst das Datum
  day date not null,
  data jsonb not null,
  raw jsonb,
  primary key (user_id, kind, id)
);
alter table public.health_data enable row level security;
revoke all on public.health_data from anon, authenticated;
grant select on public.health_data to authenticated;
grant all on public.health_data to service_role;
create policy "Eigene Messwerte lesen" on public.health_data
  for select to authenticated using ((select auth.uid()) = user_id);
