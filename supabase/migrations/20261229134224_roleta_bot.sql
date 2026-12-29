-- PREPARED ONLY. Apply to the existing Supabase project only after explicit approval.
-- Reuses the existing HUB Supabase Auth session. Only the server-bound Tezzei can operate.
-- Unapplied migration: no previously deployed tables or audit records are removed.
begin;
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
commit;
