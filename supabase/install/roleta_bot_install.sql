-- HUB Santa Maria / ROLETA BOT: one-time installation in the EXISTING project.
-- SQL Editor target: dtdepfpkyiqtnsjztjit. Run this WHOLE file once, as postgres.
-- No passwords, new users, Auth sessions, shared-table updates, or other migrations.
-- Any exception aborts this transaction. Never bypass a failed check.
-- Reviewed migration SHA256: f9afde5184174b4a05a74c38c99a09803d8b890c74d82e52756531a55bab5de9
begin;
set local search_path = pg_catalog;
set local lock_timeout = '10s';
set local statement_timeout = '60s';

do $roleta_preflight$
declare
  r record;
  actual_type text;
  schemas text;
  api_schemas text[];
begin
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'ROLETA_INSTALL_VERSION: PostgreSQL 15 ou superior necessário';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon')
     or not exists(select 1 from pg_roles where rolname='authenticated') then
    raise exception 'ROLETA_INSTALL_ROLES: papéis Supabase anon/authenticated ausentes';
  end if;
  if not has_database_privilege(current_user,current_database(),'CREATE')
     or not has_schema_privilege(current_user,'public','CREATE')
     or not has_schema_privilege(current_user,'public','USAGE') then
    raise exception 'ROLETA_INSTALL_PRIVILEGES: execute com o papel postgres autorizado do SQL Editor';
  end if;
  if to_regnamespace('roleta_bot_private') is not null
     or exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and starts_with(p.proname,'roleta_bot_')) then
    raise exception 'ROLETA_INSTALL_ALREADY_EXISTS: instalação/objetos Roleta já existem; nada será sobrescrito';
  end if;

  for r in select * from (values
    ('public','managed_users','id','text'),
    ('public','managed_users','name','text'),
    ('public','managed_users','active','boolean'),
    ('auth','users','id','uuid'),
    ('auth','users','email','text/varchar'),
    ('auth','users','raw_app_meta_data','jsonb'),
    ('auth','users','deleted_at','timestamp with time zone'),
    ('auth','users','is_anonymous','boolean'),
    ('auth','users','banned_until','timestamp with time zone'),
    ('auth','sessions','id','uuid'),
    ('auth','sessions','user_id','uuid'),
    ('auth','sessions','not_after','timestamp with time zone')
  ) as required(schema_name,table_name,column_name,expected_type)
  loop
    select format_type(a.atttypid,a.atttypmod) into actual_type
      from pg_namespace n join pg_class c on c.relnamespace=n.oid
      join pg_attribute a on a.attrelid=c.oid
      where n.nspname=r.schema_name and c.relname=r.table_name
        and c.relkind in ('r','p') and a.attname=r.column_name
        and a.attnum>0 and not a.attisdropped;
    if (r.expected_type='text/varchar' and not coalesce(actual_type='text' or actual_type ~ '^character varying(\([0-9]+\))?$',false))
       or (r.expected_type<>'text/varchar' and actual_type is distinct from r.expected_type) then
      raise exception 'ROLETA_INSTALL_COLUMN: %.%.% deve ser %, encontrado %',
        r.schema_name,r.table_name,r.column_name,r.expected_type,coalesce(actual_type,'ausente');
    end if;
  end loop;
  if exists(select 1 from pg_namespace n join pg_class c on c.relnamespace=n.oid
      join pg_attribute a on a.attrelid=c.oid join pg_collation col on col.oid=a.attcollation
      where n.nspname='public' and c.relname='managed_users' and a.attname='id'
        and not col.collisdeterministic) then
    raise exception 'ROLETA_INSTALL_COLLATION: ID gerenciado precisa distinguir a capitalização';
  end if;
  if to_regprocedure('auth.uid()') is null or to_regprocedure('auth.jwt()') is null then
    raise exception 'ROLETA_INSTALL_AUTH: auth.uid()/auth.jwt() ausentes';
  end if;
  if (select prorettype from pg_proc where oid='auth.uid()'::regprocedure) <> 'uuid'::regtype
     or (select prorettype from pg_proc where oid='auth.jwt()'::regprocedure) <> 'jsonb'::regtype then
    raise exception 'ROLETA_INSTALL_AUTH: contrato auth.uid()/auth.jwt() incompatível';
  end if;
  if not has_schema_privilege(current_user,'auth','USAGE')
     or not has_table_privilege(current_user,'public.managed_users','SELECT')
     or not has_table_privilege(current_user,'auth.users','SELECT')
     or not has_table_privilege(current_user,'auth.sessions','SELECT')
     or not has_function_privilege(current_user,'auth.uid()','EXECUTE')
     or not has_function_privilege(current_user,'auth.jwt()','EXECUTE') then
    raise exception 'ROLETA_INSTALL_PRIVILEGES: instalador sem leitura do catálogo HUB/Auth';
  end if;
  if not exists(select 1 from public.managed_users
      where convert_to(id,'UTF8')=convert_to('tezzei','UTF8') and active is true) then
    raise exception 'ROLETA_INSTALL_ADMIN: cadastro exato tezzei ausente ou inativo';
  end if;
  if not exists(select 1 from auth.users
      where id='60e24e89-0a8c-42a6-8987-a7c15cb2b938'::uuid
        and convert_to(email,'UTF8')=convert_to('admin@hubsm.local','UTF8')
        and convert_to(raw_app_meta_data->>'managed_user_id','UTF8')=convert_to('tezzei','UTF8')
        and deleted_at is null and is_anonymous is not true
        and (banned_until is null or banned_until<=now())) then
    raise exception 'ROLETA_INSTALL_BINDING: UUID/email/vínculo tezzei inválido ou conta indisponível';
  end if;
  if (select count(*) from auth.users where deleted_at is null
      and convert_to(raw_app_meta_data->>'managed_user_id','UTF8')=convert_to('tezzei','UTF8')) <> 1 then
    raise exception 'ROLETA_INSTALL_BINDING: deve existir exatamente uma conta vinculada a tezzei';
  end if;

  -- Inspect available PostgREST role/database settings without changing any of them.
  -- A missing setting can mean environment/pre-config configuration; it is NOT
  -- proof of an error. Public wrappers + closed helpers keep authorization intact.
  select substring(setting from length('pgrst.db_schemas=')+1) into schemas
    from pg_db_role_setting s cross join lateral unnest(s.setconfig) as setting
    where (s.setdatabase=0 or s.setdatabase=(select oid from pg_database where datname=current_database()))
      and (s.setrole=0 or s.setrole=(select oid from pg_roles where rolname='authenticator'))
      and starts_with(setting,'pgrst.db_schemas=')
    order by (s.setrole<>0) desc,(s.setdatabase<>0) desc limit 1;
  if schemas is null then schemas:=nullif(current_setting('pgrst.db_schemas',true),''); end if;
  if schemas is not null then
    select array_agg(btrim(item,' "')) into api_schemas from unnest(string_to_array(schemas,',')) as item;
    if 'roleta_bot_private'=any(api_schemas) then
      raise exception 'ROLETA_INSTALL_API: roleta_bot_private não pode estar nos schemas expostos';
    end if;
    if not ('public'=any(api_schemas)) then
      raise exception 'ROLETA_INSTALL_API: public não aparece na configuração disponível da Data API';
    end if;
  else
    raise notice 'ROLETA_INSTALL_API_INFO: configuração Data API externa ao SQL; mantida sem alterações';
  end if;
end;
$roleta_preflight$;

-- BEGIN REVIEWED MIGRATION BODY (kept verbatim; no nested BEGIN/COMMIT)
create schema roleta_bot_private;
revoke all on schema roleta_bot_private from public, anon, authenticated;

create table roleta_bot_private.categories (
  id text primary key check (id in ('locacao', 'vendas', 'locacao_10k')),
  label text not null,
  last_position integer not null default 0 check (last_position >= 0),
  revision bigint not null default 0 check (revision >= 0)
);
create table roleta_bot_private.brokers (
  id text primary key,
  category_id text not null references roleta_bot_private.categories(id),
  name text not null,
  position integer not null check (position > 0),
  paused boolean not null default false,
  unique (category_id, position)
);
create table roleta_bot_private.events (
  id bigint generated always as identity primary key,
  operation_id uuid not null unique,
  category_id text not null references roleta_bot_private.categories(id),
  broker_id text not null references roleta_bot_private.brokers(id),
  broker_name text not null,
  actor_id text not null,
  actor_name text not null,
  action text not null check (action in ('transferencia', 'pausa', 'despausa')),
  revision bigint not null,
  occurred_at timestamptz not null default clock_timestamp(),
  unique (category_id, revision)
);
-- Actor/broker names are snapshots: user deletion or renaming cannot erase the audit.
create index roleta_bot_events_category on roleta_bot_private.events(category_id, id desc);
alter table roleta_bot_private.categories enable row level security;
alter table roleta_bot_private.brokers enable row level security;
alter table roleta_bot_private.events enable row level security;
revoke all on all tables in schema roleta_bot_private from public, anon, authenticated;
revoke all on all sequences in schema roleta_bot_private from public, anon, authenticated;

insert into roleta_bot_private.categories(id, label) values
 ('locacao', 'Locação — até R$ 10.000'), ('vendas', 'Vendas'), ('locacao_10k', 'Locação acima de R$ 10.000');
insert into roleta_bot_private.brokers(id, category_id, position, name) values
 ('locacao-1','locacao',1,'Rayssa'), ('locacao-2','locacao',2,'Dayse'),
 ('locacao-3','locacao',3,'Barbara'), ('locacao-4','locacao',4,'Patricia'),
 ('locacao-5','locacao',5,'Elih Padilha'), ('locacao-6','locacao',6,'Maria Clara'),
 ('locacao-7','locacao',7,'Bruna'), ('locacao-8','locacao',8,'Deividy'),
 ('vendas-1','vendas',1,'Fernando'), ('vendas-2','vendas',2,'Fabio'),
 ('vendas-3','vendas',3,'Angela'), ('vendas-4','vendas',4,'Perez'),
 ('vendas-5','vendas',5,'Cacilda'), ('vendas-6','vendas',6,'Andreia'),
 ('locacao_10k-1','locacao_10k',1,'Ramzy');

create function roleta_bot_private.immutable_event() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'ROLETA_AUDIT_IMMUTABLE'; end;
$$;
create trigger roleta_bot_immutable_audit before update or delete on roleta_bot_private.events
for each row execute function roleta_bot_private.immutable_event();

-- Supabase verifies the bearer JWT before PostgREST calls these functions.
-- Identify Tezzei from the verified uid and current SERVER-MANAGED Auth record,
-- never from request parameters, editable user_metadata, or generic admin permissions.
-- A missing/ambiguous binding fails closed; no account is linked automatically.
create function roleta_bot_private.resolve_actor()
returns table(user_id text, user_name text)
language sql stable security definer set search_path = '' as $$
 select u.id, u.name
 from public.managed_users u
 join auth.users a on a.id = (select auth.uid())
 join auth.sessions s on s.user_id = a.id
   and s.id::text = (select auth.jwt() ->> 'session_id')
 where u.id = 'tezzei' and u.active is true
   and a.raw_app_meta_data ->> 'managed_user_id' = u.id
   and (select count(*) from auth.users bound
        where bound.raw_app_meta_data ->> 'managed_user_id' = 'tezzei'
          and bound.deleted_at is null) = 1
   and a.deleted_at is null and a.is_anonymous is not true
   and (a.banned_until is null or a.banned_until <= now())
   and (s.not_after is null or s.not_after > now());
$$;

create function roleta_bot_private.event_json(e roleta_bot_private.events)
returns jsonb language sql immutable set search_path = '' as $$
 select jsonb_build_object('id',e.id::text,'operationId',e.operation_id,'categoryId',e.category_id,
 'brokerId',e.broker_id,'brokerName',e.broker_name,'actorId',e.actor_id,'actorName',e.actor_name,
 'action',e.action,'occurredAt',e.occurred_at);
$$;
create function roleta_bot_private.snapshot(p_before bigint default null)
returns jsonb language sql stable set search_path = '' as $$
 with history as (
   select e.* from roleta_bot_private.events e where p_before is null or e.id < p_before order by e.id desc limit 51
 ), visible as (select * from history order by id desc limit 50)
 select jsonb_build_object(
  'generatedAt',clock_timestamp(),
  'categories',(select jsonb_agg(jsonb_build_object('id',c.id,'label',c.label,'revision',c.revision::text,
     'nextBrokerId',(select b.id from roleta_bot_private.brokers b where b.category_id=c.id and not b.paused
       order by case when b.position > c.last_position then 0 else 1 end,b.position limit 1)) order by c.id)
     from roleta_bot_private.categories c),
  'brokers',(select jsonb_agg(jsonb_build_object('id',b.id,'categoryId',b.category_id,'name',b.name,'position',b.position,'paused',b.paused)
     order by b.category_id,b.position) from roleta_bot_private.brokers b),
  'history',coalesce((select jsonb_agg(roleta_bot_private.event_json(e) order by e.id desc) from visible e),'[]'::jsonb),
  'historyCursor',case when (select count(*) from history)>50 then (select min(id)::text from visible) else null end
 );
$$;
create function roleta_bot_private.dashboard(p_before bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
 if not exists(select 1 from roleta_bot_private.resolve_actor()) then
   raise exception 'ROLETA_ACCESS_DENIED' using errcode = '42501';
 end if;
 return roleta_bot_private.snapshot(p_before);
end;
$$;

create function roleta_bot_private.apply_operation(
 p_category text, p_expected_revision bigint, p_operation_id uuid, p_action text, p_broker_id text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
 v_actor record; v_category roleta_bot_private.categories%rowtype;
 v_broker roleta_bot_private.brokers%rowtype; v_event roleta_bot_private.events%rowtype;
 v_next text;
begin
 select * into v_actor from roleta_bot_private.resolve_actor();
 if v_actor.user_id is null then raise exception 'ROLETA_ACCESS_DENIED' using errcode = '42501'; end if;
 if p_operation_id is null or p_expected_revision is null or p_action is null or p_action not in ('transferencia','pausa','despausa') then
   raise exception 'ROLETA_INVALID_OPERATION' using errcode = '22023';
 end if;
 -- Every mutation in a category takes the same row lock. Separate categories remain independent.
 select * into v_category from roleta_bot_private.categories where id = p_category for update;
 if not found then raise exception 'ROLETA_INVALID_CATEGORY' using errcode = '22023'; end if;
 select * into v_event from roleta_bot_private.events where operation_id = p_operation_id;
 if found then
   if v_event.actor_id is distinct from v_actor.user_id or v_event.category_id is distinct from p_category or v_event.action is distinct from p_action or v_event.broker_id is distinct from p_broker_id then
     raise exception 'ROLETA_OPERATION_MISMATCH' using errcode = '22023';
   end if;
   -- Replay before revision check: a timeout/retry returns the committed operation without advancing.
   return roleta_bot_private.snapshot() || jsonb_build_object('resultEvent',roleta_bot_private.event_json(v_event));
 end if;
 if v_category.revision <> p_expected_revision then
   raise exception 'ROLETA_STALE_REVISION' using errcode = '40001';
 end if;
 select * into v_broker from roleta_bot_private.brokers where id=p_broker_id and category_id=p_category;
 if not found then raise exception 'ROLETA_INVALID_BROKER' using errcode = '22023'; end if;
 if p_action = 'transferencia' then
   select b.id into v_next from roleta_bot_private.brokers b where b.category_id=p_category and not b.paused
     order by case when b.position > v_category.last_position then 0 else 1 end,b.position limit 1;
   if v_next is null then raise exception 'ROLETA_ALL_PAUSED' using errcode = '22023'; end if;
   if v_next <> p_broker_id then raise exception 'ROLETA_NOT_NEXT' using errcode = '22023'; end if;
   update roleta_bot_private.categories set last_position=v_broker.position where id=p_category;
 else
   if v_broker.paused = (p_action='pausa') then raise exception 'ROLETA_STATE_UNCHANGED' using errcode = '22023'; end if;
   update roleta_bot_private.brokers set paused=(p_action='pausa') where id=p_broker_id;
 end if;
 update roleta_bot_private.categories set revision=revision+1 where id=p_category returning * into v_category;
 insert into roleta_bot_private.events(operation_id,category_id,broker_id,broker_name,actor_id,actor_name,action,revision)
 values(p_operation_id,p_category,p_broker_id,v_broker.name,v_actor.user_id,v_actor.user_name,p_action,v_category.revision)
 returning * into v_event;
 return roleta_bot_private.snapshot() || jsonb_build_object('resultEvent',roleta_bot_private.event_json(v_event));
end;
$$;

-- Only the two authorized entry points can be called by signed-in users.
-- Helpers/tables are inaccessible even with a valid JWT; no anon/PUBLIC access.
revoke all on all functions in schema roleta_bot_private from public, anon, authenticated;
grant usage on schema roleta_bot_private to authenticated;
grant execute on function roleta_bot_private.dashboard(bigint),
 roleta_bot_private.apply_operation(text,bigint,uuid,text,text) to authenticated;

create function public.roleta_bot_dashboard(p_before bigint default null)
returns jsonb language sql security invoker set search_path = '' as $$
 select roleta_bot_private.dashboard(p_before);
$$;
create function public.roleta_bot_apply(p_category text, p_expected_revision bigint,
 p_operation_id uuid, p_action text, p_broker_id text)
returns jsonb language sql security invoker set search_path = '' as $$
 select roleta_bot_private.apply_operation(p_category,p_expected_revision,p_operation_id,p_action,p_broker_id);
$$;
revoke all on function public.roleta_bot_dashboard(bigint),
 public.roleta_bot_apply(text,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function public.roleta_bot_dashboard(bigint),
 public.roleta_bot_apply(text,bigint,uuid,text,text) to authenticated;
notify pgrst, 'reload schema';
-- END REVIEWED MIGRATION BODY

-- Check actual privileges AFTER DDL hooks/default grants, before committing.
do $roleta_verify$
declare
  r record;
  allowed boolean;
begin
  if (select count(*) from roleta_bot_private.categories)<>3
     or (select count(*) from roleta_bot_private.brokers)<>15
     or (select count(*) from roleta_bot_private.events)<>0 then
    raise exception 'ROLETA_INSTALL_SEED: categorias/corretores/histórico inicial inconsistentes';
  end if;
  if (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='roleta_bot_private' and c.relkind='r' and c.relrowsecurity)<>3 then
    raise exception 'ROLETA_INSTALL_RLS: proteção das três tabelas não confirmada';
  end if;
  if has_schema_privilege('anon','roleta_bot_private','USAGE,CREATE')
     or has_schema_privilege('authenticated','roleta_bot_private','CREATE')
     or not has_schema_privilege('authenticated','roleta_bot_private','USAGE') then
    raise exception 'ROLETA_INSTALL_GRANTS: privilégios de schema inesperados';
  end if;
  for r in select c.oid,c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='roleta_bot_private' and c.relkind in ('r','S')
  loop
    if r.relkind='r' then
      if has_table_privilege('anon',r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         or has_table_privilege('authenticated',r.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
        raise exception 'ROLETA_INSTALL_GRANTS: acesso direto às tabelas foi concedido';
      end if;
    elsif has_sequence_privilege('anon',r.oid,'USAGE,SELECT,UPDATE')
       or has_sequence_privilege('authenticated',r.oid,'USAGE,SELECT,UPDATE') then
      raise exception 'ROLETA_INSTALL_GRANTS: acesso direto à sequência foi concedido';
    end if;
  end loop;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='roleta_bot_private')<>6 then
    raise exception 'ROLETA_INSTALL_FUNCTIONS: conjunto privado de funções inesperado';
  end if;
  for r in select p.oid,p.proname,p.proowner,p.proacl,n.nspname
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='roleta_bot_private'
         or (n.nspname='public' and p.proname in ('roleta_bot_dashboard','roleta_bot_apply'))
  loop
    allowed:=(r.nspname='public' or r.proname in ('dashboard','apply_operation'));
    if has_function_privilege('anon',r.oid,'EXECUTE')
       or has_function_privilege('authenticated',r.oid,'EXECUTE') is distinct from allowed
       or exists(select 1 from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) a
                 where a.grantee=0 and a.privilege_type='EXECUTE') then
      raise exception 'ROLETA_INSTALL_GRANTS: EXECUTE inesperado em %.%',r.nspname,r.proname;
    end if;
  end loop;
end;
$roleta_verify$;
commit;

-- Success output only after the whole installation has committed.
select 'ROLETA_BOT_INSTALLED' as status,
       (select count(*) from roleta_bot_private.categories) as categories,
       (select count(*) from roleta_bot_private.brokers) as brokers,
       (select count(*) from roleta_bot_private.events) as history_rows;
