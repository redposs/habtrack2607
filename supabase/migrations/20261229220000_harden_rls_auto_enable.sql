-- Die Event-Trigger-Funktion wird intern von Postgres ausgeführt.
-- Sie soll nicht als RPC-Endpunkt für Clients aufrufbar sein.
revoke execute on function public.rls_auto_enable() from anon, authenticated;
