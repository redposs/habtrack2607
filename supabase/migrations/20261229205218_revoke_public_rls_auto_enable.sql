-- Die Event-Trigger-Funktion soll nicht als RPC-Endpunkt aufrufbar sein.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
