-- Operational rollback AFTER an approved installation. Never run automatically.
-- Stops new module calls; keeps all queues, pauses, audit and HUB/Auth data.
-- Previously admitted requests can finish: drain them before exporting a backup.
-- Missing objects abort the transaction: do not guess at another installed version.
begin;

revoke execute on function public.roleta_bot_dashboard(bigint),
 public.roleta_bot_apply(text,bigint,uuid,text,text)
 from public, anon, authenticated;
revoke execute on function roleta_bot_private.dashboard(bigint),
 roleta_bot_private.apply_operation(text,bigint,uuid,text,text)
 from public, anon, authenticated;
revoke usage on schema roleta_bot_private from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
