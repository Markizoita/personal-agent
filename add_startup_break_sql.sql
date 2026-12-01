-- A timed break: stops the current session (hours/XP unaffected, same as before) and remembers
-- when to auto-restart it. Starting any session (manually or automatically) cancels any pending
-- break, so the 5-minute poller never double-starts one. New table gets RLS + locked-out anon key.
-- Safe to re-run.
begin;

create table if not exists startup_breaks (
  id bigserial primary key,
  project text not null,
  started_at timestamptz not null default now(),
  resume_at timestamptz not null,
  resumed boolean not null default false,
  resumed_at timestamptz
);
alter table startup_breaks enable row level security;
revoke all on startup_breaks from anon, authenticated;
grant all on startup_breaks to service_role;
grant usage, select on sequence startup_breaks_id_seq to service_role;

create or replace function start_break(p_minutes text default '30')
returns jsonb language plpgsql as $$
declare v_minutes numeric := coalesce(nullif(nullif(trim(coalesce(p_minutes, '')), ''), 'null')::numeric, 30);
declare v_session jsonb := get_startup_open_session();
declare v_project text;
declare v_stop jsonb;
declare v_resume_at timestamptz;
begin
  if not (v_session->>'open')::boolean then
    return jsonb_build_object('ok', false, 'reason', 'no open session');
  end if;
  v_project := v_session->>'project';
  v_stop := stop_startup_session();
  v_resume_at := now() + (v_minutes || ' minutes')::interval;
  insert into startup_breaks (project, resume_at) values (v_project, v_resume_at);
  return jsonb_build_object('ok', true, 'project', v_project, 'resume_at', v_resume_at, 'stopped', v_stop);
end;
$$;

create or replace function dashboard_break(p_token text, p_minutes text default '30')
returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return start_break(p_minutes);
end;
$$;

create or replace function check_startup_break_due()
returns jsonb language plpgsql as $$
declare v_break record;
begin
  select * into v_break from startup_breaks where not resumed and resume_at <= now() order by resume_at limit 1;
  if v_break is null then return jsonb_build_object('due', false); end if;
  if exists(select 1 from startup_sessions where stop_at is null) then
    update startup_breaks set resumed = true, resumed_at = now() where id = v_break.id;
    return jsonb_build_object('due', false);
  end if;
  perform start_startup_session(v_break.project);
  return jsonb_build_object('due', true, 'project', v_break.project);
end;
$$;

create or replace function start_startup_session(p_project text, p_kind text default 'build')
returns jsonb language plpgsql as $$
declare v_project text := nullif(nullif(trim(coalesce(p_project, '')), ''), 'null');
declare v_kind text := coalesce(nullif(nullif(trim(coalesce(p_kind, '')), ''), 'null'), 'build');
declare v_id bigint;
declare v_stopped jsonb;
begin
  if v_project is null then
    select project into v_project from startup_sessions order by start_at desc limit 1;
    v_project := coalesce(v_project, 'Personal agent');
  end if;
  if exists(select 1 from startup_sessions where stop_at is null) then
    v_stopped := stop_startup_session();
  end if;
  insert into startup_sessions (project, kind) values (v_project, v_kind) returning id into v_id;
  update startup_breaks set resumed = true, resumed_at = now() where not resumed;
  return jsonb_build_object('ok', true, 'id', v_id, 'project', v_project, 'start_at', now(), 'stopped_previous', v_stopped);
end;
$$;

create or replace function get_dashboard_home() returns jsonb language plpgsql stable as $$
declare v_today date := startup_today();
declare v_submit date := startup_submit_date();
declare v_state jsonb := get_game_state();
begin
  return jsonb_build_object(
    'date', v_today,
    'date_label', to_char(v_today, 'Dy Mon FMDD'),
    'session', get_startup_open_session(),
    'break', (select jsonb_build_object('project', project, 'resume_at', resume_at)
              from startup_breaks where not resumed order by started_at desc limit 1),
    'minutes_today', round(startup_day_minutes(v_today)),
    'started_at', (select startup_clock(min(start_at)) from startup_sessions where (start_at at time zone 'America/New_York')::date = v_today),
    'projects', coalesce((select jsonb_agg(name order by (status = 'Parked'), id) from startup_projects), '[]'::jsonb),
    'todo_groups', coalesce((
      select jsonb_agg(jsonb_build_object('project', project, 'categories', categories) order by first_id)
      from (select project, min(cat_first) first_id,
                   jsonb_agg(jsonb_build_object('category', category, 'items', items) order by
                     case coalesce(category, '') when 'Technical' then 0 when 'Business' then 1 else 2 end) categories
            from (select project, category, min(id) cat_first,
                         jsonb_agg(jsonb_build_object('id', id, 'text', text, 'done', done) order by done, id) items
                  from startup_todos where day = v_today group by project, category) c
            group by project) g), '[]'::jsonb),
    'backlog', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'project', project, 'text', text, 'day', day, 'category', category) order by project, id)
      from startup_todos where not done and (day is null or day < v_today)), '[]'::jsonb),
    'proof', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'project', project) order by id)
                       from startup_proof where log_date = v_today), '[]'::jsonb),
    'result', startup_day_result(v_today),
    'xp_today', v_state->'today'->'xp',
    'win_waiting', v_state->'today'->'win_waiting',
    'tomorrow', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'project', project, 'text', text) order by id)
                          from startup_todos where day = v_today + 1 and not done), '[]'::jsonb),
    'tomorrow_schedule', coalesce((
      select jsonb_agg(jsonb_build_object('title', title, 'start', start_time, 'end', end_time, 'place', place) order by start_time)
      from schedule_items where log_date = v_today + 1), '[]'::jsonb),
    'submit', jsonb_build_object(
      'date', v_submit, 'label', to_char(v_submit, 'Dy Mon FMDD'),
      'has_work', exists(select 1 from startup_sessions where (start_at at time zone 'America/New_York')::date = v_submit)
        or exists(select 1 from startup_proof where log_date = v_submit)
        or exists(select 1 from startup_todos where day = v_submit and done),
      'done', exists(select 1 from startup_daily_results where log_date = v_submit and submitted_at is not null)),
    'last_breakdown', (select jsonb_build_object('date', log_date, 'label', to_char(log_date, 'Dy Mon FMDD'), 'result', result, 'text', breakdown)
       from startup_daily_results where submitted_at is not null and log_date >= v_today - 1 order by submitted_at desc limit 1)
  );
end;
$$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('start_break', 'dashboard_break', 'check_startup_break_due')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
