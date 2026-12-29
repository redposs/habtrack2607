-- Historische Vorstufe: explizite Rollenrechte entfernen.
-- Die zusätzliche Sperre auf PUBLIC folgt in der nächsten Migration.
revoke execute on function public.rls_auto_enable() from anon, authenticated;
