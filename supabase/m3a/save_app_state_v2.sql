-- M3a CANDIDATE. Only staged by the isolated CI migration generator.
-- Not a production migration. No data rewrite or live cutover in this package.
-- Preconditions: public.app_state baseline, owner RLS, uuid PK, FK to auth.users.
do $$
begin
  if not exists (select 1 from pg_class where oid='public.app_state'::regclass and relrowsecurity and relkind='r')
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='app_state')<>3
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='app_state' and is_nullable='NO'
      and ((column_name='user_id' and data_type='uuid' and column_default is null)
        or (column_name='data' and data_type='jsonb' and column_default='''{}''::jsonb')
        or (column_name='updated_at' and data_type='timestamp with time zone' and column_default in ('now()','CURRENT_TIMESTAMP'))))<>3
    or (select count(*) from pg_constraint where conrelid='public.app_state'::regclass)<>2
    or not exists (select 1 from pg_constraint where conrelid='public.app_state'::regclass and contype='p' and pg_get_constraintdef(oid)='PRIMARY KEY (user_id)')
    or not exists (select 1 from pg_constraint where conrelid='public.app_state'::regclass and contype='f' and pg_get_constraintdef(oid)='FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE')
    or (select count(*) from pg_policies where schemaname='public' and tablename='app_state')<>1
    or not exists (select 1 from pg_policies where schemaname='public' and tablename='app_state' and cmd='ALL'
      and permissive='PERMISSIVE' and roles=array['public']::name[]
      and qual in ('(( SELECT auth.uid() AS uid) = user_id)','(auth.uid() = user_id)','(( SELECT auth.uid() AS uid) = app_state.user_id)')
      and with_check in ('(( SELECT auth.uid() AS uid) = user_id)','(auth.uid() = user_id)','(( SELECT auth.uid() AS uid) = app_state.user_id)'))
    or exists (select 1 from pg_trigger where tgrelid='public.app_state'::regclass and not tgisinternal)
    or exists (select 1 from pg_depend d join pg_rewrite rw on rw.oid=d.objid where d.refobjid='public.app_state'::regclass and d.classid='pg_rewrite'::regclass)
    then raise exception 'M3A_BASELINE_MISMATCH';
  end if;
end $$;

alter table public.app_state
  add column server_revision bigint not null default 0
    check (server_revision between 0 and 9007199254740991),
  add column last_request_id uuid,
  add column last_expected_revision bigint;
-- Legacy rows remain unchanged in JSON; their initial server revision is zero.
-- No authenticated direct writes, including delete and truncate (RLS does not guard truncate).
revoke all privileges on table public.app_state from public, anon, authenticated, service_role;
revoke all privileges (user_id, data, updated_at, server_revision, last_request_id, last_expected_revision)
  on table public.app_state from public, anon, authenticated, service_role;
grant select (user_id, data, updated_at, server_revision) on public.app_state to authenticated;

-- A dedicated least-privilege invoker of table RLS, never postgres/service_role.
create role app_state_writer_v2 nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
-- PG17 CREATEROLE is not superuser: temporarily allow the migration owner SET ROLE.
grant app_state_writer_v2 to current_user with set true, inherit false;
create schema app_state_internal;
revoke all on schema app_state_internal from public, anon, authenticated, service_role;
grant usage on schema public, app_state_internal to app_state_writer_v2;
-- auth.uid() is already referenced by the owner policy. Its schema is owned by
-- Supabase Auth, so do not depend on the migration role being able to grant USAGE.
do $$ begin
  if not has_function_privilege('app_state_writer_v2','auth.uid()','EXECUTE') then
    raise exception 'M3A_AUTH_UID_EXECUTE_REQUIRED';
  end if;
end $$;
grant select, insert, update on public.app_state to app_state_writer_v2;
-- Existing policy allows only auth.uid() = user_id, also for the dedicated role.
grant create on schema app_state_internal to app_state_writer_v2;

-- Core server-side structural checks. Unknown extension fields are preserved.
create function app_state_internal.safe_json(v jsonb)
returns boolean language plpgsql immutable security invoker set search_path=''
as $$
declare item record; child jsonb;
begin
  if jsonb_typeof(v)='object' then
    for item in select key,value from jsonb_each(v) loop
      if item.key in ('__proto__','prototype','constructor') or not app_state_internal.safe_json(item.value) then return false; end if;
    end loop;
  elsif jsonb_typeof(v)='array' then
    for child in select value from jsonb_array_elements(v) loop
      if not app_state_internal.safe_json(child) then return false; end if;
    end loop;
  elsif jsonb_typeof(v)='number' then
    if abs((v#>>'{}')::numeric)>1.7976931348623157e308::numeric then return false; end if;
  end if;
  return true;
end $$;

create function app_state_internal.nonblank(v jsonb)
returns boolean language sql immutable security invoker set search_path=''
as $$ select coalesce(jsonb_typeof(v)='string' and length(btrim(v#>>'{}',
  chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||chr(160)||chr(5760)||
  chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||
  chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279)))>0,false) $$;

create function app_state_internal.valid_id(v jsonb)
returns boolean language sql immutable security invoker set search_path=''
as $$ select coalesce(app_state_internal.nonblank(v) and (v#>>'{}') not in ('__proto__','prototype','constructor'),false) $$;

create function app_state_internal.valid_day(v text)
returns boolean language plpgsql immutable security invoker set search_path=''
as $$
begin
  return coalesce(v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and to_char(v::date,'YYYY-MM-DD')=v,false);
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;

create function app_state_internal.valid_v2_shape(s jsonb)
returns boolean language plpgsql immutable security invoker set search_path=''
as $$
declare
  h jsonb; o jsonb; hist jsonb; last_day text; d record; e record; v jsonb; k text; label text;
  abs_total numeric := 0;
  ids text[] := array[]::text[]; opts text[]; catalog jsonb := '{}'::jsonb;
  null_ids text[] := array[]::text[]; media_ids text[] := array[]::text[];
begin
  if not app_state_internal.safe_json(s) then return false; end if;
  for h in select value from jsonb_array_elements(s->'habits') loop
    if jsonb_typeof(h) is distinct from 'object' or not app_state_internal.valid_id(h->'id')
       or not app_state_internal.nonblank(h->'name')
       or coalesce(h->>'status','') not in ('active','archived')
       or jsonb_typeof(h->'options') is distinct from 'array'
       or (h ? 'archivedOn' and not app_state_internal.valid_day(h->>'archivedOn'))
       or (h->>'id')=any(ids) then return false; end if;
    ids:=array_append(ids,h->>'id'); opts:=array[]::text[];
    for o in select value from jsonb_array_elements(h->'options') loop
      if jsonb_typeof(o) is distinct from 'object' or not app_state_internal.valid_id(o->'id')
         or not app_state_internal.nonblank(o->'label') or jsonb_typeof(o->'points') is distinct from 'number'
         or coalesce(o->>'status','') not in ('active','archived')
         or (o ? 'archivedOn' and not app_state_internal.valid_day(o->>'archivedOn'))
         or (o->>'id')=any(opts) then return false; end if;
      if o ? 'pointsHistory' and o->'pointsHistory' is distinct from 'null'::jsonb then
        if jsonb_typeof(o->'pointsHistory') is distinct from 'array' then return false; end if;
        last_day:='';
        for hist in select value from jsonb_array_elements(o->'pointsHistory') loop
          if jsonb_typeof(hist) is distinct from 'object' or not app_state_internal.valid_day(hist->>'before')
             or (hist->>'before')<=last_day or jsonb_typeof(hist->'points') is distinct from 'number' then return false; end if;
          last_day:=hist->>'before';
        end loop;
      end if;
      opts:=array_append(opts,o->>'id');
    end loop;
    catalog:=catalog || jsonb_build_object(h->>'id',to_jsonb(opts));
  end loop;
  for d in select key,value from jsonb_each(s->'entries') loop
    if not app_state_internal.valid_day(d.key) or jsonb_typeof(d.value) is distinct from 'object' then return false; end if;
    for e in select key,value from jsonb_each(d.value) loop
      v:=e.value;
      if not app_state_internal.valid_id(to_jsonb(e.key)) or jsonb_typeof(v) is distinct from 'object'
         or v->'day' is distinct from to_jsonb(d.key) or v->'habitId' is distinct from to_jsonb(e.key)
         or not app_state_internal.valid_id(v->'optionId')
         or coalesce(jsonb_typeof(v->'pointsSnapshot'),'missing') not in ('number','null')
         or jsonb_typeof(v->'provenance') is distinct from 'object'
         or jsonb_typeof(v->'issues') is distinct from 'array'
         or coalesce(v->>'source','') not in ('manual','import','legacy_unknown')
         or coalesce(jsonb_typeof(v->'optionRevision'),'missing') not in ('number','null')
         or coalesce(jsonb_typeof(v->'capturedAt'),'missing') not in ('string','null')
         then return false; end if;
      if exists(select 1 from jsonb_array_elements(v->'issues') i where not app_state_internal.nonblank(i)) then return false; end if;
      if jsonb_typeof(v->'optionRevision')='number' and
        ((v->>'optionRevision')::numeric<1 or (v->>'optionRevision')::numeric>9007199254740991 or trunc((v->>'optionRevision')::numeric)<>(v->>'optionRevision')::numeric) then return false; end if;
      if jsonb_typeof(v->'capturedAt')='string' and
        (v->>'capturedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,3})?Z$'
         or not app_state_internal.valid_day(left(v->>'capturedAt',10))) then return false; end if;
      foreach k in array array['habitName','optionLabel','category'] loop
        label:=k||'Snapshot';
        if coalesce(jsonb_typeof(v->label),'missing') not in ('null','string')
           or (jsonb_typeof(v->label)='string' and not app_state_internal.nonblank(v->label))
           or (jsonb_typeof(v->label)='null' and v->'provenance'->>k is distinct from 'unknown')
           or (jsonb_typeof(v->label)='string' and coalesce(v->'provenance'->>k,'') not in ('captured','current_catalog')) then return false; end if;
      end loop;
      if jsonb_typeof(v->'pointsSnapshot')='number' then
        abs_total:=abs_total+abs((v->>'pointsSnapshot')::numeric);
        if abs_total>1.7976931348623157e308::numeric then return false; end if;
      end if;
      if jsonb_typeof(v->'pointsSnapshot')='null' then
        if v->'provenance'->>'points' is distinct from 'unknown'
          or not (v->'issues' ?| array['MISSING_HABIT','MISSING_OPTION','INVALID_HISTORY','UNKNOWN_POINTS']) then return false; end if;
      elsif coalesce(v->'provenance'->>'points','') not in ('captured','reconstructed') then return false;
      end if;
      if v->>'source'<>'legacy_unknown' and (
        jsonb_typeof(v->'pointsSnapshot')='null' or jsonb_typeof(v->'habitNameSnapshot')='null'
        or jsonb_typeof(v->'optionLabelSnapshot')='null' or jsonb_typeof(v->'optionRevision')='null'
        or jsonb_typeof(v->'capturedAt')='null' or v->'provenance'->>'points' is distinct from 'captured'
        or v->'provenance'->>'habitName' is distinct from 'captured'
        or v->'provenance'->>'optionLabel' is distinct from 'captured'
        or (jsonb_typeof(v->'categorySnapshot')='string' and v->'provenance'->>'category' is distinct from 'captured')
        ) then return false; end if;
      if not coalesce(catalog->e.key ? (v->>'optionId'),false) and not
        (v->>'source'='legacy_unknown' and jsonb_typeof(v->'pointsSnapshot')='null'
         and v->'issues' ?| array['MISSING_HABIT','MISSING_OPTION']) then return false; end if;
    end loop;
  end loop;
  for v in select value from jsonb_array_elements(s->'migration'->'unobservedEntries') loop
    if jsonb_typeof(v) is distinct from 'object' or not app_state_internal.valid_day(v->>'day')
       or not app_state_internal.valid_id(v->'habitId') or v->'value' is distinct from 'null'::jsonb
       or coalesce(s->'entries'->(v->>'day') ? (v->>'habitId'),false) then return false; end if;
    k:=jsonb_build_array(v->>'day',v->>'habitId')::text;
    if k=any(null_ids) then return false; end if;
    null_ids:=array_append(null_ids,k);
  end loop;
  if s ? 'happiness' then
    if jsonb_typeof(s->'happiness') is distinct from 'object' then return false; end if;
    for d in select key,value from jsonb_each(s->'happiness') loop
      if not app_state_internal.valid_day(d.key) or coalesce(jsonb_typeof(d.value),'missing') not in ('number','null') then return false; end if;
      if jsonb_typeof(d.value)='number' and ((d.value#>>'{}')::numeric not between 1 and 10 or trunc((d.value#>>'{}')::numeric)<>(d.value#>>'{}')::numeric) then return false; end if;
    end loop;
  end if;
  if s ? 'media' then
    if jsonb_typeof(s->'media') is distinct from 'array' then return false; end if;
    for v in select value from jsonb_array_elements(s->'media') loop
      if jsonb_typeof(v) is distinct from 'object' or not app_state_internal.valid_id(v->'id') or (v->>'id')=any(media_ids) then return false; end if;
      media_ids:=array_append(media_ids,v->>'id');
    end loop;
  end if;
  if s ? 'mediaLog' then
    if jsonb_typeof(s->'mediaLog') is distinct from 'object' then return false; end if;
    for d in select key,value from jsonb_each(s->'mediaLog') loop
      if not app_state_internal.valid_day(d.key) or jsonb_typeof(d.value) is distinct from 'object' then return false; end if;
      for e in select key,value from jsonb_each(d.value) loop
        if not app_state_internal.valid_id(to_jsonb(e.key)) or not app_state_internal.valid_id(e.value) then return false; end if;
      end loop;
    end loop;
  end if;
  return true;
end $$;
revoke all on function app_state_internal.safe_json(jsonb), app_state_internal.nonblank(jsonb), app_state_internal.valid_id(jsonb),
  app_state_internal.valid_day(text), app_state_internal.valid_v2_shape(jsonb) from public, anon, authenticated, service_role;
grant execute on function app_state_internal.safe_json(jsonb), app_state_internal.nonblank(jsonb), app_state_internal.valid_id(jsonb),
  app_state_internal.valid_day(text), app_state_internal.valid_v2_shape(jsonb) to app_state_writer_v2;

create function app_state_internal.save_v2(p_expected_revision bigint, p_request_id uuid, p_state jsonb)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  -- Same verified request subject as auth.uid(); the existing RLS policy independently
  -- enforces auth.uid() = user_id. No caller-supplied owner or user_metadata.
  actor uuid := coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid;
  oldrow public.app_state%rowtype;
  next_revision bigint;
  proposed jsonb;
  present boolean;
begin
  if actor is null then raise exception using errcode='42501', message='AUTH_REQUIRED'; end if;
  if p_request_id is null or (p_expected_revision is not null and
      (p_expected_revision < 0 or p_expected_revision >= 9007199254740991)) then
    raise exception using errcode='22023', message='INVALID_SAVE_PRECONDITION';
  end if;
  -- Server enforces version, revision and top-level contract independently of JS.
  if jsonb_typeof(p_state) is distinct from 'object'
    or p_state->'schemaVersion' is distinct from '2'::jsonb
    or p_state->'revision' is distinct from coalesce(to_jsonb(p_expected_revision),'null'::jsonb)
    or jsonb_typeof(p_state->'habits') is distinct from 'array'
    or jsonb_typeof(p_state->'entries') is distinct from 'object'
    or jsonb_typeof(p_state->'migration') is distinct from 'object'
    or p_state->'migration'->'fromVersion' is distinct from '1'::jsonb
    or jsonb_typeof(p_state->'migration'->'unobservedEntries') is distinct from 'array' then
    raise exception using errcode='22023', message='INVALID_STATE_ENVELOPE';
  end if;
  if not app_state_internal.valid_v2_shape(p_state) then
    raise exception using errcode='22023', message='INVALID_STATE_STRUCTURE';
  end if;
  -- Transaction-scoped lock serializes even first saves (no row exists to lock yet).
  -- Hash collisions can delay other users, never authorize access or mix rows.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text, 713482));
  select * into oldrow from public.app_state where user_id=actor for update;
  present := found;
  next_revision := coalesce(p_expected_revision,0)+1;
  proposed := jsonb_set(p_state,'{revision}',to_jsonb(next_revision),false);
  if present then
    -- A retry is acknowledged only if the most recent request and exact resulting document match.
    if oldrow.last_request_id=p_request_id then
      if oldrow.server_revision=next_revision and oldrow.last_expected_revision is not distinct from p_expected_revision and oldrow.data=proposed then
        return jsonb_build_object('status','saved','revision',oldrow.server_revision);
      end if;
      return jsonb_build_object('status','conflict','revision',oldrow.server_revision);
    end if;
    if p_expected_revision is null or oldrow.server_revision<>p_expected_revision then
      return jsonb_build_object('status','conflict','revision',oldrow.server_revision);
    end if;
    -- Unknown or inconsistent existing schema cannot be overwritten by this RPC.
    if oldrow.server_revision=0 then
      if jsonb_typeof(oldrow.data) is distinct from 'object'
          or (oldrow.data ? 'schemaVersion' and oldrow.data->'schemaVersion' is distinct from '1'::jsonb)
          or jsonb_typeof(oldrow.data->'habits') is distinct from 'array'
          or jsonb_typeof(oldrow.data->'entries') is distinct from 'object' then
        raise exception using errcode='22023', message='UNSUPPORTED_STORED_STATE';
      end if;
    elsif oldrow.data->'schemaVersion' is distinct from '2'::jsonb
       or oldrow.data->'revision' is distinct from to_jsonb(oldrow.server_revision) then
      raise exception using errcode='22023', message='UNSUPPORTED_STORED_STATE';
    end if;
    update public.app_state set data=proposed, server_revision=next_revision,
      last_request_id=p_request_id, last_expected_revision=p_expected_revision, updated_at=clock_timestamp()
      where user_id=actor and server_revision=p_expected_revision;
    if not found then raise exception using errcode='40001', message='CAS_WRITE_FAILED'; end if;
  else
    if p_expected_revision is not null then
      return jsonb_build_object('status','conflict','revision',null);
    end if;
    insert into public.app_state(user_id,data,server_revision,last_request_id,last_expected_revision,updated_at)
      values(actor,proposed,next_revision,p_request_id,p_expected_revision,clock_timestamp());
  end if;
  return jsonb_build_object('status','saved','revision',next_revision);
end $$;
revoke all on function app_state_internal.save_v2(bigint,uuid,jsonb) from public, anon, authenticated, service_role;
grant usage on schema app_state_internal to authenticated;
grant execute on function app_state_internal.save_v2(bigint,uuid,jsonb) to authenticated;
alter function app_state_internal.save_v2(bigint,uuid,jsonb) owner to app_state_writer_v2;
revoke create on schema app_state_internal from app_state_writer_v2;
revoke set option for app_state_writer_v2 from current_user;

-- Public RPC wrapper is SECURITY INVOKER; private schema is not exposed by Data API.
create function public.save_app_state_v2(p_expected_revision bigint, p_request_id uuid, p_state jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select app_state_internal.save_v2(p_expected_revision,p_request_id,p_state) $$;
revoke all on function public.save_app_state_v2(bigint,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_app_state_v2(bigint,uuid,jsonb) to authenticated;
