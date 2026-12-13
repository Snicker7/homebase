-- supabase/cron-remind.sql
-- Run once in the Supabase SQL editor, after the remind function is deployed.
-- Schedules the five-minute clock for rock reminders. It copies the address
-- and secret from the homebase-dispatch job that cron.sql set up, so there is
-- nothing to fill in. Running it again replaces the job.
do $$
declare
  dispatch text := (select command from cron.job where jobname = 'homebase-dispatch');
begin
  if dispatch is null or position('/functions/v1/dispatch' in dispatch) = 0 then
    raise exception 'homebase-dispatch is not scheduled; run cron.sql first';
  end if;
  perform cron.unschedule('homebase-remind') where exists (select 1 from cron.job where jobname = 'homebase-remind');
  perform cron.schedule('homebase-remind', '*/5 * * * *', replace(dispatch, '/functions/v1/dispatch', '/functions/v1/remind'));
end $$;

select jobname, schedule from cron.job where jobname = 'homebase-remind';
-- Check it fired: select status, start_time from cron.job_run_details
--   where jobid = (select jobid from cron.job where jobname = 'homebase-remind') order by start_time desc limit 5;
