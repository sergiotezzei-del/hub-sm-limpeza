-- READ ONLY. Run against dtdepfpkyiqtnsjztjit with an authorized SQL connection.
-- No passwords, token/session IDs, full metadata, or business RPCs are returned.
begin read only;

select current_database() as database_name,
       current_setting('server_version') as postgres_version,
       current_user as installation_role,
       has_database_privilege(current_user, current_database(), 'CREATE') as can_create_schema,
       has_schema_privilege(current_user, 'public', 'CREATE') as can_create_public_functions,
       to_regprocedure('auth.uid()') is not null as auth_uid_exists,
       to_regprocedure('auth.jwt()') is not null as auth_jwt_exists,
       exists(select 1 from pg_roles where rolname = 'anon') as anon_exists,
       exists(select 1 from pg_roles where rolname = 'authenticated') as authenticated_exists,
       exists(select 1 from pg_language where lanname = 'plpgsql') as plpgsql_exists,
       to_regnamespace('roleta_bot_private') is null as private_schema_available;

-- All 11 required columns must exist with these types; ID collation must be deterministic.
with required(schema_name, table_name, column_name, expected_type) as (values
 ('public','managed_users','id','text'),
 ('public','managed_users','name','text'),
 ('public','managed_users','active','boolean'),
 ('auth','users','id','uuid'),
 ('auth','users','raw_app_meta_data','jsonb'),
 ('auth','users','deleted_at','timestamp with time zone'),
 ('auth','users','is_anonymous','boolean'),
 ('auth','users','banned_until','timestamp with time zone'),
 ('auth','sessions','id','uuid'),
 ('auth','sessions','user_id','uuid'),
 ('auth','sessions','not_after','timestamp with time zone')
)
select r.*, format_type(a.atttypid, a.atttypmod) as actual_type,
       coalesce(format_type(a.atttypid, a.atttypmod) = r.expected_type, false) as type_matches,
       col.collisdeterministic as deterministic_collation
from required r
left join pg_namespace n on n.nspname = r.schema_name
left join pg_class c on c.relnamespace = n.oid and c.relname = r.table_name
left join pg_attribute a on a.attrelid = c.oid and a.attname = r.column_name
                        and a.attnum > 0 and not a.attisdropped
left join pg_collation col on col.oid = a.attcollation
order by r.schema_name, r.table_name, r.column_name;

-- Any row is a collision: stop rather than overwrite/reinstall.
select p.oid::regprocedure::text as existing_roleta_function
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and starts_with(p.proname, 'roleta_bot_');

select id, name, active,
       convert_to(id, 'UTF8') = convert_to('tezzei', 'UTF8') as exact_id
from public.managed_users
where lower(id) = 'tezzei' or name ilike '%tezzei%';

select id, email,
       id = '60e24e89-0a8c-42a6-8987-a7c15cb2b938'::uuid as expected_uuid,
       raw_app_meta_data ->> 'managed_user_id' as managed_user_id,
       convert_to(raw_app_meta_data ->> 'managed_user_id', 'UTF8') =
         convert_to('tezzei', 'UTF8') as exact_binding,
       deleted_at is null as not_deleted,
       is_anonymous is not true as not_anonymous,
       banned_until is null or banned_until <= now() as not_banned,
       (select count(*) from auth.sessions s where s.user_id = a.id
         and (s.not_after is null or s.not_after > now())) as existing_auth_sessions
from auth.users a
where a.id = '60e24e89-0a8c-42a6-8987-a7c15cb2b938'::uuid
   or lower(a.email) = 'admin@hubsm.local';

select count(*) as active_tezzei_bindings
from auth.users
where deleted_at is null and raw_app_meta_data ->> 'managed_user_id' = 'tezzei';

select has_table_privilege(current_user, 'public.managed_users', 'SELECT') as can_read_managed_users,
       has_table_privilege(current_user, 'auth.users', 'SELECT') as can_read_auth_users,
       has_table_privilege(current_user, 'auth.sessions', 'SELECT') as can_read_auth_sessions;

-- Only the API schema setting is selected, never other role/database settings.
-- Absence is UNKNOWN: verify exposed schemas in the project's Data API settings.
select 'current_connection' as source, current_setting('pgrst.db_schemas', true) as exposed_schemas
union all
select r.rolname || ':role', substring(setting from length('pgrst.db_schemas=') + 1)
from pg_roles r cross join lateral unnest(r.rolconfig) as setting
where r.rolname = 'authenticator' and starts_with(setting, 'pgrst.db_schemas=')
union all
select coalesce(r.rolname, '*') || ':database', substring(setting from length('pgrst.db_schemas=') + 1)
from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole
cross join lateral unnest(s.setconfig) as setting
where (s.setdatabase = 0 or s.setdatabase = (select oid from pg_database where datname = current_database()))
  and (s.setrole = 0 or r.rolname = 'authenticator')
  and starts_with(setting, 'pgrst.db_schemas=');

-- DDL hooks can affect installation behavior; review any nonstandard project hook.
select e.evtname, e.evtevent, e.evtenabled, e.evtfoid::regprocedure::text as handler
from pg_event_trigger e
order by e.evtname;

rollback;
