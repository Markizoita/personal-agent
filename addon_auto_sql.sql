-- #154: the day stays current after Submit (plans/submit-and-untimed-work.md, step B).
-- * Claude Code notes written after the last submit count as new work (so an add-on is due).
-- * startup_wrapup_day(): which day the 4-9 AM wrap-up should close (yesterday), and how:
--     submit  = never submitted, has real work (10+ min timer, proof, or a done to-do)
--     addon   = already submitted, new work since
--     retry   = submitted but the breakdown write failed
--   Never while a timer is running (nothing stops it by itself), never an Off day, never a day with no work.
-- * auto_wrapup_start / auto_wrapup_finish: the same two steps the app's Submit takes, without a login token
--   (only the server role can call them). The n8n schedule runs them hourly 4-9 AM Eastern.
-- * startup_wrapups: what it did, so the 7 AM watcher run can tell Mark. Every time is America/New_York.
-- Safe to re-run.
begin;

create or replace function startup_has_new_work(p_day date, p_since timestamptz)
returns boolean language sql stable as $$
  select exists(select 1 from startup_sessions where (start_at at time zone 'America/New_York')::date = p_day
                 and coalesce(stop_at, now()) - greatest(start_at, p_since) >= interval '1 minute')
      or exists(select 1 from startup_proof where log_date = p_day and created_at > p_since)
      or exists(select 1 from startup_todos where day = p_day and done and done_at > p_since)
      or exists(select 1 from game_task_log where log_date = p_day and undone_at is null and created_at > p_since
                 and task_key not in ('hour_worked', 'win_day'))
      -- Claude Code notes ("- HH:MM text") written after the last submit, on that same day
      or exists(select 1 from claude_sessions c cross join lateral regexp_split_to_table(c.summary, E'\n') l
                 where c.day = p_day and l ~ '^- [0-9]{2}:[0-9]{2} '
                   and (p_since < p_day::timestamp at time zone 'America/New_York'
                        or ((p_since at time zone 'America/New_York')::date = p_day
                            and substr(l, 3, 5) > to_char(p_since at time zone 'America/New_York', 'HH24:MI'))))
$$;

create table if not exists startup_wrapups (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  log_date date not null,
  part int,
  mode text not null,             -- submit | addon | retry
  result text,
  minutes int,
  reported boolean not null default false
);
alter table startup_wrapups enable row level security;
revoke all on startup_wrapups from public, anon, authenticated;
grant all on startup_wrapups to service_role;

-- p_day is only for tests; the schedule calls it with no argument (= yesterday).
create or replace function startup_wrapup_day(p_day date default null)
returns jsonb language plpgsql stable as $$
declare v_day date := coalesce(p_day, startup_today() - 1);
declare v_res startup_daily_results;
declare v_last startup_submissions;
declare v_work boolean;
begin
  if exists(select 1 from startup_sessions where stop_at is null) then
    return jsonb_build_object('due', false, 'why', 'timer running');
  end if;
  select * into v_res from startup_daily_results where log_date = v_day;
  if v_res.result = 'Off' then return jsonb_build_object('due', false, 'why', 'off day'); end if;
  select * into v_last from startup_submissions where log_date = v_day order by part desc limit 1;
  if v_last.part is null then
    if v_res.submitted_at is not null then return jsonb_build_object('due', false, 'why', 'submitted before parts existed'); end if;
    v_work := startup_day_minutes(v_day) >= 10
           or exists(select 1 from startup_proof where log_date = v_day)
           or exists(select 1 from startup_todos where day = v_day and done);
    if not v_work then return jsonb_build_object('due', false, 'why', 'no work'); end if;
    return jsonb_build_object('due', true, 'mode', 'submit', 'date', v_day);
  end if;
  if v_last.breakdown is null then return jsonb_build_object('due', true, 'mode', 'retry', 'date', v_day); end if;
  if startup_has_new_work(v_day, v_last.submitted_at) then
    return jsonb_build_object('due', true, 'mode', 'addon', 'date', v_day);
  end if;
  return jsonb_build_object('due', false, 'why', 'nothing new');
end;
$$;

-- Step 1 of a wrap-up: record the day and hand back the facts (same as dashboard_submit, minus the login).
create or replace function auto_wrapup_start(p_date text default null)
returns jsonb language plpgsql as $$
declare v_due jsonb := startup_wrapup_day(nullif(nullif(trim(coalesce(p_date, '')), ''), 'null')::date);
declare v_res jsonb;
begin
  if not coalesce((v_due->>'due')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', coalesce(v_due->>'why', 'not due'));
  end if;
  v_res := startup_submit_day(v_due->>'date', '[]'::jsonb);
  return v_res || jsonb_build_object('mode', v_due->>'mode', 'points', startup_points_context((v_res->>'date')::date));
end;
$$;

-- Step 2: save the breakdown, add the points, and note what happened for the morning report.
create or replace function auto_wrapup_finish(p_date text, p_text text, p_actions jsonb default '[]'::jsonb,
                                              p_checked jsonb default '[]'::jsonb, p_mode text default 'submit')
returns jsonb language plpgsql as $$
declare v_res jsonb;
declare v_day date := p_date::date;
begin
  v_res := save_startup_breakdown(p_date, p_text);
  if (v_res->>'ok')::boolean and nullif(trim(coalesce(p_text, '')), '') is not null then
    v_res := v_res || jsonb_build_object('points', startup_apply_points(v_day, p_actions, p_checked));
    insert into startup_wrapups (log_date, part, mode, result, minutes)
    values (v_day, (select max(part) from startup_submissions where log_date = v_day), coalesce(nullif(p_mode, ''), 'submit'),
            (select result from startup_daily_results where log_date = v_day), round(startup_day_minutes(v_day)));
  end if;
  return v_res;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['startup_has_new_work(date, timestamptz)', 'startup_wrapup_day(date)', 'auto_wrapup_start(text)',
                           'auto_wrapup_finish(text, text, jsonb, jsonb, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
