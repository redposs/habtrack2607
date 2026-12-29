-- Schritte, Schlaf und Puls kommen über einen Apple-Kurzbefehl statt über die Withings-Schnittstelle.
delete from public.health_connections where source = 'withings';
alter table public.health_connections drop constraint health_connections_source_check;
alter table public.health_connections add constraint health_connections_source_check check (source in ('garmin','apple'));
alter table public.health_connections add column note text;   -- was zuletzt ankam oder warum nicht
grant select (note) on public.health_connections to authenticated;
