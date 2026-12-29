"""Real PostgreSQL integration tests in a disposable, socket-only cluster.
Usage: ROLETA_PG_BIN=/path/to/postgres/bin python3 tests/roleta-bot-postgres.py
Never reads a connection URL, existing database, .env, Supabase or Docker.
"""
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
PG_BIN = Path(os.environ.get('ROLETA_PG_BIN', '/nonexistent')).resolve()
# Known identity reused only in isolated fixtures, never a connection to Cloud.
TEZZEI_UID = '60e24e89-0a8c-42a6-8987-a7c15cb2b938'
OTHER_UID = '22222222-2222-4222-8222-222222222222'
SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
SECOND_SESSION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

AUTH_CATALOG_FIXTURE = """
create schema extensions; create extension pgcrypto schema extensions;
create schema auth;
-- Minimal catalog fixture: JWT signature/expiry verification belongs to PostgREST.
create table auth.users(id uuid primary key, email text,
  raw_app_meta_data jsonb not null default '{}', raw_user_meta_data jsonb not null default '{}',
  deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean default false);
create table auth.sessions(id uuid primary key, user_id uuid references auth.users(id), not_after timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
"""

class RoletaDatabaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (PG_BIN / 'initdb').exists():
            raise unittest.SkipTest('Set ROLETA_PG_BIN to a local PostgreSQL runtime')
        (ROOT / '.tmp').mkdir(exist_ok=True)
        cls.temp = Path(tempfile.mkdtemp(prefix='roleta-pg-', dir=ROOT / '.tmp'))
        cls.socket = cls.temp / 'socket'
        cls.socket.mkdir(mode=0o700)
        cls.data = cls.temp / 'data'
        cls.pg_env = dict(os.environ, PGHOST=str(cls.socket), PGPORT='55443', PGDATABASE='postgres', PGUSER=os.environ.get('USER', 'user'))
        try:
            subprocess.run([str(PG_BIN/'initdb'), '-D', str(cls.data), '--no-locale', '-E', 'UTF8', '--auth=trust'], env=cls.pg_env, check=True, capture_output=True)
            subprocess.run([str(PG_BIN/'pg_ctl'), '-D', str(cls.data), '-l', str(cls.temp/'server.log'), '-o', f"-k {cls.socket} -h '' -p 55443", '-w', 'start'], env=cls.pg_env, check=True, capture_output=True)
            cls.sql("""
            create role anon nologin; create role authenticated nologin; create role service_role nologin;
            """)
            cls.sql(AUTH_CATALOG_FIXTURE)
            # Execute the REAL existing HUB migrations, including bcrypt validation and its trigger.
            # No copied/mock password checker: this is the contract used by the other modules.
            for name in ['20260716164748_create_managed_users.sql', '20260716174427_fix_managed_users_login_rpc.sql']:
                cls.sql((ROOT/'supabase/migrations'/name).read_text())
            cls.sql("""
            insert into public.managed_users(id,name,access_code,permissions,active) values
             ('operator','Operador teste','fixture-only-operator',array['roleta-bot'],true),
             ('other','Outro operador','fixture-only-other',array['roleta-bot'],true),
             ('unauthorized','Sem acesso','fixture-only-denied',array['marketing'],true),
             ('tezzei','Admin teste','fixture-only-admin','{}',true);
            """)
            # Simulate inherited API defaults too: migration must explicitly revoke them.
            cls.sql("""
              alter default privileges grant execute on functions to anon, authenticated;
              alter default privileges grant all on tables to anon, authenticated;
              alter default privileges grant all on sequences to anon, authenticated;
            """)
            migration = next((ROOT/'supabase/migrations').glob('*_roleta_bot.sql'))
            cls.shared_before_migration = cls.shared_snapshot()
            cls.sql(migration.read_text())
            cls.shared_after_migration = cls.shared_snapshot()
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls,'data') and (cls.data/'postmaster.pid').exists():
            subprocess.run([str(PG_BIN/'pg_ctl'), '-D',str(cls.data),'-m','fast','-w','stop'],env=cls.pg_env,capture_output=True,check=True)
        if hasattr(cls,'temp'): shutil.rmtree(cls.temp)

    @classmethod
    def sql(cls, sql, success=True, database=None):
        command = [str(PG_BIN/'psql'),'-X','-qAt','-v','ON_ERROR_STOP=1']
        if database: command += ['-d', database]
        result = subprocess.run(command,input=sql,env=cls.pg_env,text=True,capture_output=True)
        if success and result.returncode:
            raise AssertionError(result.stderr)  # Fixtures only; no live credentials ever supplied.
        return result.stdout.strip() if success else result

    @classmethod
    def shared_snapshot(cls, database=None):
        # Existing HUB/Auth rows, functions, grants, policies, triggers and table
        # definitions. Exclude only the two newly added public Roleta wrappers.
        return cls.sql("""
          select jsonb_build_object(
            'managed_rows',(select jsonb_agg(to_jsonb(u) order by id) from public.managed_users u),
            'auth_rows',(select jsonb_agg(to_jsonb(u) order by id) from auth.users u),
            'auth_sessions',(select jsonb_agg(to_jsonb(s) order by id) from auth.sessions s),
            'schemas',(select jsonb_agg(jsonb_build_array(nspname,nspacl) order by nspname)
              from pg_namespace where nspname in ('public','auth')),
            'functions',(select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,
                pg_get_functiondef(p.oid),p.proacl) order by p.oid)
              from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('public','auth') and not starts_with(p.proname,'roleta_bot_')),
            'relations',(select jsonb_agg(jsonb_build_array(c.oid,c.relname,c.relacl,c.relrowsecurity)
                order by c.oid)
              from pg_class c join pg_namespace n on n.oid=c.relnamespace
              where n.nspname in ('public','auth')),
            'columns',(select jsonb_agg(jsonb_build_array(a.attrelid,a.attname,a.atttypid,
                a.attnotnull,pg_get_expr(d.adbin,d.adrelid)) order by a.attrelid,a.attnum)
              from pg_attribute a join pg_class c on c.oid=a.attrelid
              join pg_namespace n on n.oid=c.relnamespace
              left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
              where n.nspname in ('public','auth') and a.attnum>0 and not a.attisdropped),
            'policies',(select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p
              join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
              where n.nspname in ('public','auth')),
            'triggers',(select jsonb_agg(jsonb_build_array(t.oid,pg_get_triggerdef(t.oid),t.tgenabled)
                order by t.oid)
              from pg_trigger t join pg_class c on c.oid=t.tgrelid
              join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','auth')),
            'default_grants',(select jsonb_agg(to_jsonb(a) order by oid) from pg_default_acl a)
          );
        """, database=database)

    def module_data(self):
        return self.sql("""select jsonb_build_object(
          'categories',(select jsonb_agg(to_jsonb(c) order by id) from roleta_bot_private.categories c),
          'brokers',(select jsonb_agg(to_jsonb(b) order by id) from roleta_bot_private.brokers b),
          'events',(select jsonb_agg(to_jsonb(e) order by id) from roleta_bot_private.events e)
        );""")

    def setUp(self):
        # Reset ONLY this disposable cluster. Sessions are existing HUB Auth fixtures,
        # not Roleta credentials; two sessions below belong to the same Tezzei account.
        self.sql("truncate roleta_bot_private.events restart identity; update roleta_bot_private.categories set last_position=0,revision=0; update roleta_bot_private.brokers set paused=false; delete from auth.sessions; delete from auth.users; update public.managed_users set active=true;")
        self.sql(f"""
          insert into auth.users(id,email,raw_app_meta_data) values
          ('{TEZZEI_UID}','admin@hubsm.local','{{"managed_user_id":"tezzei","role":"admin"}}'),
          ('{OTHER_UID}','other@invalid.test','{{"managed_user_id":"operator","role":"admin","permissions":["painel-admin","roleta-bot"]}}');
          insert into auth.sessions(id,user_id) values
          ('{SESSION}','{TEZZEI_UID}'),('{SECOND_SESSION}','{TEZZEI_UID}');
        """)

    @staticmethod
    def literal(value):
        return 'null' if value is None else "'" + value.replace("'", "''") + "'"

    def auth(self, who='tezzei', uid=None, session_id=None, claims=None):
        uid = uid or TEZZEI_UID
        session_id = session_id or (SECOND_SESSION if who == 'other' else SESSION)
        payload = dict(claims or {}, sub=uid, session_id=session_id)
        return f"set request.jwt.claim.sub={self.literal(uid)}; set request.jwt.claims={self.literal(json.dumps(payload))}; set role authenticated; "

    def dashboard(self, who='tezzei', before=None):
        cursor='null' if before is None else str(int(before))
        return json.loads(self.sql(self.auth(who)+f"select public.roleta_bot_dashboard({cursor});"))

    def assert_denied(self, prefix=None):
        prefix = self.auth() if prefix is None else prefix
        for suffix in ["select public.roleta_bot_dashboard();",
            f"select public.roleta_bot_apply('locacao',0,'{uuid.uuid4()}','transferencia','locacao-1');"]:
            result=self.sql(prefix+suffix,False)
            self.assertNotEqual(result.returncode,0)
            self.assertTrue('ROLETA_ACCESS_DENIED' in result.stderr or 'permission denied' in result.stderr,result.stderr)

    def category(self, id='locacao'):
        return next(c for c in self.dashboard()['categories'] if c['id']==id)

    def operation_sql(self, category='locacao', action='transferencia', broker=None, revision=None, op=None, who='tezzei'):
        c=self.category(category)
        broker=broker or c['nextBrokerId']
        revision=c['revision'] if revision is None else str(revision)
        op=op or str(uuid.uuid4())
        return self.auth(who)+f"select public.roleta_bot_apply('{category}',{revision},'{op}','{action}','{broker}');"

    def apply(self, **kwargs): return json.loads(self.sql(self.operation_sql(**kwargs)))

    def expect_failure(self, code, **kwargs):
        r=self.sql(self.operation_sql(**kwargs),False)
        self.assertNotEqual(r.returncode,0)
        self.assertIn(code,r.stderr)

    def test_01_fixed_rental_order_and_wrap(self):
        names=[self.apply()['resultEvent']['brokerName'] for _ in range(9)]
        self.assertEqual(names,['Rayssa','Dayse','Barbara','Patricia','Elih Padilha','Maria Clara','Bruna','Deividy','Rayssa'])

    def test_02_sales_order_and_independent_cursor(self):
        names=[self.apply(category='vendas')['resultEvent']['brokerName'] for _ in range(7)]
        self.assertEqual(names,['Fernando','Fabio','Angela','Perez','Cacilda','Andreia','Fernando'])
        self.assertEqual(self.category()['nextBrokerId'],'locacao-1')

    def test_03_ramzy_exclusive_no_other_cursor_change(self):
        for _ in range(3):self.assertEqual(self.apply(category='locacao_10k')['resultEvent']['brokerName'],'Ramzy')
        self.assertEqual(self.category()['revision'],'0')
        self.assertEqual(self.category('vendas')['revision'],'0')

    def test_04_pause_and_resume_original_position_no_compensation(self):
        self.apply(action='pausa',broker='locacao-2')
        self.assertEqual(self.apply()['resultEvent']['brokerName'],'Rayssa')
        self.assertEqual(self.apply()['resultEvent']['brokerName'],'Barbara')
        self.apply(action='despausa',broker='locacao-2')
        self.assertEqual(self.category()['nextBrokerId'],'locacao-4')
        for _ in range(5):self.apply()
        self.assertEqual(self.apply()['resultEvent']['brokerName'],'Rayssa')
        self.assertEqual(self.apply()['resultEvent']['brokerName'],'Dayse')

    def test_05_all_paused_blocks_and_resume_releases(self):
        for pos in range(1,9):self.apply(action='pausa',broker=f'locacao-{pos}')
        self.assertIsNone(self.category()['nextBrokerId'])
        self.expect_failure('ROLETA_ALL_PAUSED',broker='locacao-1')
        self.apply(action='despausa',broker='locacao-4')
        self.assertEqual(self.apply()['resultEvent']['brokerName'],'Patricia')

    def test_06_ramzy_pause_blocks_without_rerouting(self):
        self.apply(category='locacao_10k',action='pausa',broker='locacao_10k-1')
        self.expect_failure('ROLETA_ALL_PAUSED',category='locacao_10k',broker='locacao_10k-1')
        self.assertEqual(self.category()['nextBrokerId'],'locacao-1')

    def test_07_cannot_skip_active_or_forge_category(self):
        self.expect_failure('ROLETA_NOT_NEXT',broker='locacao-2')
        self.expect_failure('ROLETA_INVALID_BROKER',category='vendas',broker='locacao-1')
        self.assertEqual(self.dashboard()['history'],[])

    def test_08_retry_same_id_advances_only_once(self):
        op=str(uuid.uuid4());sql=self.operation_sql(op=op)
        a=json.loads(self.sql(sql));b=json.loads(self.sql(sql))
        self.assertEqual(a['resultEvent']['id'],b['resultEvent']['id'])
        self.assertEqual(self.category()['revision'],'1')
        self.assertEqual(len(self.dashboard()['history']),1)

    def test_09_simultaneous_tezzei_sessions_one_slot_only(self):
        # Two separate psql connections contend on the actual PostgreSQL row lock.
        sql1="begin; "+self.operation_sql(revision=0)+" select pg_sleep(0.2); commit;"
        sql2=self.operation_sql(revision=0,who='other')
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results=list(pool.map(lambda s:self.sql(s,False),[sql1,sql2]))
        self.assertEqual(sum(r.returncode==0 for r in results),1)
        self.assertTrue(any('ROLETA_STALE_REVISION' in r.stderr for r in results))
        self.assertEqual(len(self.dashboard()['history']),1)
        self.assertEqual(self.category()['nextBrokerId'],'locacao-2')

    def test_10_simultaneous_same_id_is_idempotent(self):
        sql=self.operation_sql(revision=0,op=str(uuid.uuid4()))
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results=list(pool.map(lambda _:self.sql(sql,False),range(2)))
        self.assertTrue(all(r.returncode==0 for r in results))
        self.assertEqual(len(self.dashboard()['history']),1)

    def test_11_stale_pause_also_rejected(self):
        self.apply()
        self.expect_failure('ROLETA_STALE_REVISION',action='pausa',broker='locacao-3',revision=0)

    def test_12_same_id_changed_payload_rejected(self):
        op=str(uuid.uuid4());self.apply(op=op)
        self.expect_failure('ROLETA_OPERATION_MISMATCH',op=op,broker='locacao-1',action='pausa')

    def test_13_server_actor_time_and_persistent_history(self):
        e=self.apply()['resultEvent']
        self.assertEqual(e['actorId'],'tezzei');self.assertEqual(e['actorName'],'Admin teste')
        self.assertTrue(e['occurredAt']);self.assertEqual(self.dashboard('other')['history'][0]['id'],e['id'])
        self.assertEqual(self.dashboard()['categories'],self.dashboard('other')['categories'])

    def test_14_pause_resume_audit_and_noop_rejected(self):
        self.apply(action='pausa',broker='locacao-3')
        self.expect_failure('ROLETA_STATE_UNCHANGED',action='pausa',broker='locacao-3')
        self.apply(action='despausa',broker='locacao-3')
        self.assertEqual([e['action'] for e in self.dashboard()['history']],['despausa','pausa'])

    def test_15_anon_and_no_verified_uid_cannot_read_or_write(self):
        self.assert_denied('set role anon; ')
        self.assert_denied('set role authenticated; ')
        self.assertEqual(self.dashboard()['history'],[])

    def test_16_other_admin_is_not_tezzei_even_with_roleta_permission(self):
        self.sql(f"insert into auth.sessions(id,user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','{OTHER_UID}');")
        self.assert_denied(self.auth(uid=OTHER_UID,session_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc'))

    def test_17_inactive_tezzei_blocked_immediately(self):
        self.sql("update public.managed_users set active=false where id='tezzei';")
        self.assert_denied()

    def test_18_auth_logout_and_session_expiry_block_read_write_and_replay(self):
        op=self.operation_sql();self.sql(op)
        for change in [f"update auth.sessions set not_after=now()-interval '1 second' where id='{SESSION}';",
                       f"delete from auth.sessions where id='{SESSION}';"]:
            self.sql(change);self.assert_denied()
            self.assertIn('ROLETA_ACCESS_DENIED',self.sql(op,False).stderr)
        self.assertEqual(len(self.dashboard('other')['history']),1)

    def test_19_private_tables_and_helpers_not_accessible(self):
        for role in ['anon','authenticated']:
            for table in ['events','categories','brokers']:
                r=self.sql(f"set role {role}; select * from roleta_bot_private.{table};",False)
                self.assertNotEqual(r.returncode,0)
            for call in ['snapshot()','resolve_actor()']:
                self.assertNotEqual(self.sql(f"set role {role}; select roleta_bot_private.{call};",False).returncode,0)
        self.assertEqual(self.sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='roleta_bot_private' and c.relkind='r' and c.relrowsecurity;"),'3')

    def test_20_audit_immutable_even_for_accidental_owner_update(self):
        self.apply()
        for sql in ["update roleta_bot_private.events set actor_name='changed';","delete from roleta_bot_private.events;"]:
            self.assertIn('ROLETA_AUDIT_IMMUTABLE',self.sql(sql,False).stderr)

    def test_21_pagination_recent_first_without_duplicates(self):
        for _ in range(53):self.apply()
        first=self.dashboard();second=self.dashboard(before=first['historyCursor'])
        self.assertEqual(len(first['history']),50);self.assertEqual(len(second['history']),3)
        ids=[int(e['id']) for e in first['history']+second['history']]
        self.assertEqual(ids,sorted(set(ids),reverse=True))
        self.assertIsNone(second['historyCursor'])

    def test_22_editable_metadata_cannot_impersonate_tezzei(self):
        self.sql(f"update auth.users set raw_user_meta_data='{{\"managed_user_id\":\"tezzei\"}}' where id='{OTHER_UID}';")
        self.sql(f"insert into auth.sessions(id,user_id) values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','{OTHER_UID}');")
        self.assert_denied(self.auth(uid=OTHER_UID,session_id='cccccccc-cccc-4ccc-8ccc-cccccccccccc',claims={'user_metadata':{'managed_user_id':'tezzei'},'app_metadata':{'managed_user_id':'tezzei'}}))

    def test_23_existing_hub_auth_works_without_roleta_permission(self):
        self.assertEqual(self.sql("select permissions from public.managed_users where id='tezzei';"),'{}')
        self.assertEqual(len(self.dashboard()['brokers']),15)

    def test_24_missing_server_binding_fails_closed_even_with_old_admin_claim(self):
        self.sql(f"update auth.users set raw_app_meta_data='{{\"role\":\"admin\"}}' where id='{TEZZEI_UID}';")
        self.assert_denied(self.auth(claims={'app_metadata':{'role':'tezzei','managed_user_id':'tezzei'}}))

    def test_25_wrong_or_missing_auth_session_does_not_use_client_identity(self):
        self.assert_denied(self.auth(session_id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'))
        self.assert_denied(f"set request.jwt.claim.sub='{TEZZEI_UID}'; set request.jwt.claims='{{}}'; set role authenticated; ")
        self.assert_denied(self.auth(uid=OTHER_UID,session_id=SESSION))

    def test_26_duplicate_server_binding_fails_closed(self):
        self.sql(f"update auth.users set raw_app_meta_data='{{\"managed_user_id\":\"tezzei\"}}' where id='{OTHER_UID}';")
        self.assert_denied()

    def test_27_deleted_banned_and_anonymous_auth_users_denied(self):
        for column,value in [('deleted_at','now()'),('banned_until',"now()+interval '1 day'"),('is_anonymous','true')]:
            self.sql(f"update auth.users set {column}={value} where id='{TEZZEI_UID}';")
            self.assert_denied()
            self.sql(f"update auth.users set {column}="+('false' if column=='is_anonymous' else 'null')+f" where id='{TEZZEI_UID}';")

    def test_28_no_roleta_session_table_or_login_rpc(self):
        self.assertEqual(self.sql("select to_regclass('roleta_bot_private.sessions') is null;"),'t')
        for signature in ['public.roleta_bot_start_session(text,text)','public.roleta_bot_end_session(text)',
                          'roleta_bot_private.start_session(text,text)','public.roleta_bot_dashboard(text,bigint)',
                          'public.roleta_bot_apply(text,text,bigint,uuid,text,text)']:
            self.assertEqual(self.sql(f"select to_regprocedure('{signature}') is null;"),'t')

    def test_29_execute_privileges_public_anon_authenticated(self):
        # ACL expansion checks PUBLIC explicitly; has_function_privilege covers inherited grants.
        names=["public.roleta_bot_dashboard(bigint)","public.roleta_bot_apply(text,bigint,uuid,text,text)",
               "roleta_bot_private.dashboard(bigint)","roleta_bot_private.apply_operation(text,bigint,uuid,text,text)"]
        for name in names:
            self.assertEqual(self.sql(f"select has_function_privilege('anon','{name}','EXECUTE');"),'f')
            self.assertEqual(self.sql(f"select has_function_privilege('authenticated','{name}','EXECUTE');"),'t')
            self.assertEqual(self.sql(f"select count(*) from pg_proc p, lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where p.oid='{name}'::regprocedure and a.grantee=0 and a.privilege_type='EXECUTE';"),'0')
        self.assert_denied('set role anon; ')
        # Private schema entry points have the same authorization checks, even if exposed accidentally.
        self.assertIn('ROLETA_ACCESS_DENIED',self.sql("set role authenticated; select roleta_bot_private.dashboard();",False).stderr)

    def test_30_server_time_and_names_cannot_be_supplied_by_browser(self):
        before=self.sql("select extract(epoch from clock_timestamp());")
        event=self.apply()['resultEvent']
        after=self.sql("select extract(epoch from clock_timestamp());")
        epoch=self.sql(f"select extract(epoch from {self.literal(event['occurredAt'])}::timestamptz);")
        self.assertLessEqual(float(before),float(epoch));self.assertLessEqual(float(epoch),float(after))
        self.sql("update public.managed_users set name='Changed name' where id='tezzei';")
        try:self.assertEqual(self.dashboard()['history'][0]['actorName'],'Admin teste')
        finally:self.sql("update public.managed_users set name='Admin teste' where id='tezzei';")

    def test_31_existing_hub_login_and_verifier_are_unchanged(self):
        self.assertEqual(self.sql("set role anon; select id from public.login_managed_user('fixture-only-operator');"),'operator')
        self.assertEqual(self.sql("set role anon; select count(*) from public.login_managed_user('wrong-fixture');"),'0')
        self.assertEqual(self.sql("set role anon; select count(*) from public.login_managed_user('');"),'0')
        self.assertEqual(self.sql("select count(*) from pg_trigger where tgrelid='public.managed_users'::regclass and tgname like 'roleta%';"),'0')

    def test_32_fresh_connection_reads_persisted_pauses_cursor_and_history(self):
        self.apply();self.apply(action='pausa',broker='locacao-2')
        snapshot=self.dashboard('other')  # Independent connection and existing HUB session.
        self.assertEqual(snapshot['categories'],self.dashboard()['categories'])
        self.assertEqual(next(c for c in snapshot['categories'] if c['id']=='locacao')['nextBrokerId'],'locacao-3')
        self.assertTrue(next(b for b in snapshot['brokers'] if b['id']=='locacao-2')['paused'])
        self.assertEqual(len(snapshot['history']),2)

    def test_33_rollback_transaction_leaves_queue_and_history_intact(self):
        before=self.dashboard()
        self.sql('begin; '+self.operation_sql()+ ' rollback;')
        after=self.dashboard()
        self.assertEqual(before['categories'],after['categories']);self.assertEqual(before['history'],after['history'])
        self.assertEqual(before['brokers'],after['brokers'])

    def test_34_simultaneous_pause_and_transfer_have_one_revision_winner(self):
        sql1='begin; '+self.operation_sql(action='pausa',broker='locacao-1',revision=0)+' select pg_sleep(0.2); commit;'
        sql2=self.operation_sql(revision=0,broker='locacao-1',who='other')
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results=list(pool.map(lambda sql:self.sql(sql,False),[sql1,sql2]))
        self.assertEqual(sum(r.returncode==0 for r in results),1)
        self.assertTrue(any('ROLETA_STALE_REVISION' in r.stderr for r in results))
        self.assertEqual(len(self.dashboard()['history']),1)

    def test_35_binding_requires_exact_lowercase_tezzei(self):
        for value in ['Tezzei', 'TEZZEI', 'tezzei ', ' tezzei']:
            self.sql(f"update auth.users set raw_app_meta_data=jsonb_set(raw_app_meta_data,'{{managed_user_id}}',to_jsonb({self.literal(value)}::text)) where id='{TEZZEI_UID}';")
            self.assert_denied()
        self.sql(f"update auth.users set raw_app_meta_data=jsonb_set(raw_app_meta_data,'{{managed_user_id}}','\"tezzei\"') where id='{TEZZEI_UID}';")
        self.assertEqual(self.apply()['resultEvent']['actorId'],'tezzei')

    def test_36_managed_id_capitalization_is_not_inferred_from_name(self):
        self.sql("update public.managed_users set id='Tezzei' where id='tezzei';")
        try:
            self.assert_denied()
        finally:
            self.sql("update public.managed_users set id='tezzei' where id='Tezzei';")
        self.assertTrue(self.dashboard()['categories'])

    def test_37_installation_preserves_existing_hub_auth_data_and_catalog(self):
        self.assertEqual(self.shared_before_migration,self.shared_after_migration)

    def test_38_operational_rollback_blocks_calls_preserves_data_and_is_repeatable(self):
        self.apply();self.apply(action='pausa',broker='locacao-2')
        before=self.module_data();shared_before=self.shared_snapshot()
        script=(ROOT/'supabase/rollback/roleta_bot_disable.sql').read_text()
        try:
            self.sql(script)
            self.sql(script)  # Same procedure is safe to repeat after installation.
            self.assert_denied()
            for role in ['anon','authenticated']:
                for name in ['public.roleta_bot_dashboard(bigint)',
                             'public.roleta_bot_apply(text,bigint,uuid,text,text)',
                             'roleta_bot_private.dashboard(bigint)',
                             'roleta_bot_private.apply_operation(text,bigint,uuid,text,text)']:
                    self.assertEqual(self.sql(f"select has_function_privilege('{role}','{name}','EXECUTE');"),'f')
            self.assertEqual(self.module_data(),before)
            self.assertEqual(self.shared_snapshot(),shared_before)
            self.assertEqual(self.sql("set role anon; select id from public.login_managed_user('fixture-only-operator');"),'operator')
        finally:
            # Restore the fixture's original grants only, never re-enable legacy login RPCs.
            self.sql("""grant usage on schema roleta_bot_private to authenticated;
              grant execute on function public.roleta_bot_dashboard(bigint),
                public.roleta_bot_apply(text,bigint,uuid,text,text),
                roleta_bot_private.dashboard(bigint),
                roleta_bot_private.apply_operation(text,bigint,uuid,text,text) to authenticated;""")
        self.assertEqual(len(self.dashboard()['history']),2)
        self.assertEqual(self.category()['nextBrokerId'],'locacao-3')
        self.assert_denied('set role anon; ')
        self.assert_denied(self.auth(uid=OTHER_UID))

    def test_39_preflight_read_only_and_failed_install_rolls_back_entire_migration(self):
        # A second DB exists only inside this disposable socket-only test cluster.
        name='roleta_install_check'
        self.sql(f'create database {name} template template0;')
        try:
            self.sql(AUTH_CATALOG_FIXTURE,database=name)
            for file in ['20260716164748_create_managed_users.sql','20260716174427_fix_managed_users_login_rpc.sql']:
                self.sql((ROOT/'supabase/migrations'/file).read_text(),database=name)
            before=self.shared_snapshot(database=name)
            self.sql((ROOT/'supabase/diagnostics/roleta_bot_preflight.sql').read_text(),database=name)
            self.assertEqual(before,self.shared_snapshot(database=name))
            migration=(ROOT/'supabase/migrations/20261229134224_roleta_bot.sql').read_text()
            # Execute every DDL/seed/grant statement; inject a failure immediately
            # before the actual final COMMIT. No source migration is changed.
            self.assertTrue(migration.rstrip().endswith('commit;'))
            failed=migration.rsplit('commit;',1)[0]+'select 1/0;\ncommit;'
            result=self.sql(failed,False,database=name)
            self.assertNotEqual(result.returncode,0)
            self.assertIn('division by zero',result.stderr)
            self.assertEqual(self.sql("select to_regnamespace('roleta_bot_private') is null;",database=name),'t')
            self.assertEqual(self.sql("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and starts_with(p.proname,'roleta_bot_');",database=name),'0')
            self.assertEqual(before,self.shared_snapshot(database=name))
            # The unchanged migration installs successfully after that rollback.
            self.sql(migration,database=name)
            self.assertEqual(self.sql('select count(*) from roleta_bot_private.brokers;',database=name),'15')
            self.assertEqual(before,self.shared_snapshot(database=name))
        finally:
            self.sql(f'drop database {name};')

if __name__ == '__main__': unittest.main(verbosity=2)
