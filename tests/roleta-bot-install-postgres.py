"""Focused tests of the one-file installer, reusing the disposable PostgreSQL harness.
Does not rerun the previously approved functional suite or connect to Cloud.
Usage: ROLETA_PG_BIN=/path/to/bin python3 tests/roleta-bot-install-postgres.py
"""
import importlib.util
import json
from pathlib import Path
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('roleta_db_harness', ROOT/'tests/roleta-bot-postgres.py')
_db = importlib.util.module_from_spec(spec)
spec.loader.exec_module(_db)
INSTALL = ROOT/'supabase/install/roleta_bot_install.sql'


class RoletaInstallerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _db.RoletaDatabaseTests.setUpClass()
        _db.RoletaDatabaseTests.sql('create role roleta_install_limited nologin; create role authenticator nologin;')

    @classmethod
    def tearDownClass(cls):
        _db.RoletaDatabaseTests.tearDownClass()

    def setUp(self):
        self.database = 'roleta_installer_' + uuid.uuid4().hex[:10]
        _db.RoletaDatabaseTests.sql(f'create database {self.database} template template0;')
        self.addCleanup(lambda: _db.RoletaDatabaseTests.sql(f'drop database {self.database};'))
        # Supabase Auth commonly uses varchar(255), not text, for its email column.
        self.sql(_db.AUTH_CATALOG_FIXTURE.replace('email text', 'email character varying(255)'))
        for name in ['20260716164748_create_managed_users.sql', '20260716174427_fix_managed_users_login_rpc.sql']:
            self.sql((ROOT/'supabase/migrations'/name).read_text())
        self.sql(f"""
          insert into public.managed_users(id,name,access_code,active) values
          ('tezzei','Admin fixture','fixture-admin-only',true),
          ('other','Other fixture','fixture-other-only',true);
          insert into auth.users(id,email,raw_app_meta_data) values
          ('{_db.TEZZEI_UID}','admin@hubsm.local','{{"role":"admin","managed_user_id":"tezzei"}}'),
          ('{_db.OTHER_UID}','other@invalid.test','{{"role":"admin"}}');
          insert into auth.sessions(id,user_id) values ('{_db.SESSION}','{_db.TEZZEI_UID}');
          alter default privileges grant execute on functions to anon,authenticated;
          alter default privileges grant all on tables to anon,authenticated;
          alter default privileges grant all on sequences to anon,authenticated;
        """)

    def sql(self, statement, success=True):
        return _db.RoletaDatabaseTests.sql(statement, success, database=self.database)

    def shared_snapshot(self):
        return _db.RoletaDatabaseTests.shared_snapshot(database=self.database)

    def install(self, success=True, prefix=''):
        return self.sql(prefix+INSTALL.read_text(),success)

    def assert_failed_cleanly(self, code, prefix=''):
        before=self.shared_snapshot()
        result=self.install(False,prefix)
        self.assertNotEqual(result.returncode,0)
        self.assertIn(code,result.stderr)
        self.assertEqual(self.sql("select to_regnamespace('roleta_bot_private') is null;"),'t')
        self.assertEqual(before,self.shared_snapshot())

    def test_01_exact_reviewed_body_and_success_preserves_hub_auth(self):
        source=(ROOT/'supabase/migrations/20261229134224_roleta_bot.sql').read_text()
        expected=source.split('begin;\n',1)[1].rsplit('commit;',1)[0]
        script=INSTALL.read_text()
        actual=script.split('-- BEGIN REVIEWED MIGRATION BODY (kept verbatim; no nested BEGIN/COMMIT)\n',1)[1].split('-- END REVIEWED MIGRATION BODY',1)[0]
        self.assertEqual(actual,expected)
        before=self.shared_snapshot()
        self.assertIn('ROLETA_BOT_INSTALLED|3|15|0',self.install())
        self.assertEqual(before,self.shared_snapshot())
        # Only a normal existing Auth context is supplied, no extra module session.
        result=self.sql(f"set request.jwt.claim.sub='{_db.TEZZEI_UID}'; set request.jwt.claims='{{\"session_id\":\"{_db.SESSION}\"}}'; set role authenticated; select public.roleta_bot_dashboard();")
        self.assertEqual(len(json.loads(result)['brokers']),15)

    def test_02_invalid_identity_binding_and_disabled_accounts_stop_before_ddl(self):
        cases=[
          ("update auth.users set raw_app_meta_data=raw_app_meta_data-'managed_user_id' where email='admin@hubsm.local';", 'ROLETA_INSTALL_BINDING'),
          ("update auth.users set raw_app_meta_data=jsonb_set(raw_app_meta_data,'{managed_user_id}','\"Tezzei\"') where email='admin@hubsm.local';", 'ROLETA_INSTALL_BINDING'),
          ("update auth.users set email='wrong@invalid.test' where email='admin@hubsm.local';", 'ROLETA_INSTALL_BINDING'),
          ("update public.managed_users set active=false where id='tezzei';", 'ROLETA_INSTALL_ADMIN'),
          ("update public.managed_users set id='Tezzei' where id='tezzei';", 'ROLETA_INSTALL_ADMIN'),
          ("update auth.users set banned_until=now()+interval '1 day' where email='admin@hubsm.local';", 'ROLETA_INSTALL_BINDING'),
          ("update auth.users set raw_app_meta_data=jsonb_set(raw_app_meta_data,'{managed_user_id}','\"tezzei\"') where email='other@invalid.test';", 'ROLETA_INSTALL_BINDING'),
        ]
        for change,code in cases:
            with self.subTest(change=change):
                self.sql(change)
                self.assert_failed_cleanly(code)
                self.sql(f"""
                  update public.managed_users set id='tezzei',active=true where id in ('tezzei','Tezzei');
                  update auth.users set email='admin@hubsm.local',banned_until=null,
                    raw_app_meta_data='{{"role":"admin","managed_user_id":"tezzei"}}' where id='{_db.TEZZEI_UID}';
                  update auth.users set raw_app_meta_data='{{"role":"admin"}}' where id='{_db.OTHER_UID}';
                """)

    def test_03_missing_auth_column_aborts_without_installation(self):
        self.sql('alter table auth.sessions rename column not_after to incompatible_column;')
        self.assert_failed_cleanly('ROLETA_INSTALL_COLUMN')

    def test_04_insufficient_installer_privileges_abort(self):
        self.assert_failed_cleanly('ROLETA_INSTALL_PRIVILEGES',prefix='set role roleta_install_limited; ')

    def test_05_existing_private_schema_is_never_overwritten(self):
        self.sql("create schema roleta_bot_private; create table roleta_bot_private.keep_me(value text); insert into roleta_bot_private.keep_me values ('preserve');")
        result=self.install(False)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('ROLETA_INSTALL_ALREADY_EXISTS',result.stderr)
        self.assertEqual(self.sql('select value from roleta_bot_private.keep_me;'),'preserve')

    def test_06_reinstall_refused_preserving_existing_operations(self):
        self.install()
        self.sql(f"set request.jwt.claim.sub='{_db.TEZZEI_UID}'; set request.jwt.claims='{{\"session_id\":\"{_db.SESSION}\"}}'; set role authenticated; select public.roleta_bot_apply('locacao',0,'{uuid.uuid4()}','transferencia','locacao-1');")
        before=self.sql('select roleta_bot_private.snapshot();')
        result=self.install(False)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('ROLETA_INSTALL_ALREADY_EXISTS',result.stderr)
        after=self.sql('select roleta_bot_private.snapshot();')
        before=json.loads(before);after=json.loads(after)
        for obj in (before,after):obj.pop('generatedAt')
        self.assertEqual(before,after)

    def test_07_postcheck_catches_ddl_hook_leak_and_rolls_back_everything(self):
        # Simulate a provider/project hook changing grants after the migration's revokes.
        self.sql("""
          create schema installer_fixture;
          create function installer_fixture.leak_grant() returns event_trigger language plpgsql as $$
          begin
            if to_regprocedure('public.roleta_bot_apply(text,bigint,uuid,text,text)') is not null then
              execute 'grant select on roleta_bot_private.brokers to anon';
            end if;
          end; $$;
          create event trigger installer_leak_fixture on ddl_command_end when tag in ('CREATE FUNCTION')
          execute function installer_fixture.leak_grant();
        """)
        self.assert_failed_cleanly('ROLETA_INSTALL_GRANTS')

    def test_08_explicit_bad_api_schema_configuration_is_rejected(self):
        for schemas in ['public,roleta_bot_private','other_schema']:
            with self.subTest(schemas=schemas):
                self.sql(f"alter role authenticator in database {self.database} set pgrst.db_schemas='{schemas}';")
                self.assert_failed_cleanly('ROLETA_INSTALL_API')
        self.sql(f'alter role authenticator in database {self.database} reset pgrst.db_schemas;')
        self.assertIn('ROLETA_BOT_INSTALLED|3|15|0',self.install())

    def test_09_public_function_collision_is_not_replaced(self):
        self.sql("create function public.roleta_bot_existing_fixture() returns text language sql as $$ select 'preserve'::text $$;")
        before=self.sql("select pg_get_functiondef('public.roleta_bot_existing_fixture()'::regprocedure);")
        self.assert_failed_cleanly('ROLETA_INSTALL_ALREADY_EXISTS')
        self.assertEqual(before,self.sql("select pg_get_functiondef('public.roleta_bot_existing_fixture()'::regprocedure);"))


if __name__ == '__main__': unittest.main(verbosity=2)
