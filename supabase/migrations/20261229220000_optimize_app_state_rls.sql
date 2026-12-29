-- Optimize auth.uid() evaluation for app_state RLS.
-- Apply this migration to the linked Supabase project.

drop policy if exists "Users can manage their own data" on public.app_state;

create policy "Users can manage their own data"
on public.app_state
for all
to public
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);
