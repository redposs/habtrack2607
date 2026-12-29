-- Zugang zu Garmin und Withings je Nutzer. secrets lesen und schreiben nur die Funktionen garmin-sync und withings-sync.
create table public.health_connections (
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('garmin','withings')),
  secrets jsonb not null,
  synced_to date,                              -- letzter vollständig abgerufener Tag
  synced_at timestamptz,
  key_error boolean not null default false,    -- Zugang wird nicht mehr angenommen oder ist noch nicht bestätigt
  connected_at timestamptz,                    -- leer, solange die Anmeldung bei Withings noch aussteht
  primary key (user_id, source)
);
alter table public.health_connections enable row level security;
revoke all on public.health_connections from anon, authenticated;
grant select (user_id, source, synced_at, key_error, connected_at) on public.health_connections to authenticated;
grant all on public.health_connections to service_role;
create policy "Eigene Verbindung lesen" on public.health_connections
  for select to authenticated using ((select auth.uid()) = user_id);

-- Messwerte. data enthält die Felder für die App, raw die unveränderte Antwort der Quelle.
create table public.health_data (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('activity','sleep','day')),   -- activity aus Garmin, sleep und day aus Withings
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
