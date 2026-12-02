-- Fixing work-timer times (plan: plans/timer-assistant.md, step 1).
-- * start/stop take an optional "at" time in Eastern.
-- * Sessions can be edited, added (time you forgot to log) and deleted, with checks:
--   stop after start, nothing in the future, no overlap.
-- * Hour points follow their session: the hour_worked row carries ref = 'session:<id>'. A change marks
--   the old row undone (its ref becomes 'session:<id>:undone:<row id>') and logs a fresh one through log_game_task.
-- * A submitted day gets its minutes / result / XP recalculated (Off stays Off, proof keeps it a Win).
-- * check_startup_break_due() no longer starts the timer; the assistant asks instead.
-- Every time here is America/New_York. Safe to re-run.
begin;

alter table startup_sessions add column if not exists points_legacy boolean not null default false;
comment on column startup_sessions.points_legacy is
  'true = this session''s hours were merged into one points row by an old rebuild, so edits leave its points alone';

-- ---------------------------------------------------------------- reading a time
-- Accepts '2026-12-01 15:30' (Eastern), an ISO time with an offset, '15:30', '3:30pm', '3:30', '3pm', 'now'.
-- A bare clock time picks the matching moment (day before / same / after, am or pm when not said) closest to
-- p_near, never more than 2 minutes in the future. p_near = now() means "the most recent 3:30".
create or replace function startup_parse_at(p_text text, p_near timestamptz default now())
returns timestamptz language plpgsql stable as $$
declare v text := lower(nullif(nullif(trim(coalesce(p_text, '')), ''), 'null'));
declare v_c text;
declare m text[];
declare h int;
declare mi int;
declare ap text;
declare v_hours int[];
declare v_near_et timestamp := coalesce(p_near, now()) at time zone 'America/New_York';
declare v_limit timestamptz := now() + interval '2 minutes';
declare v_best timestamptz;
declare v_any timestamptz;
declare v_cand timestamptz;
declare d int;
declare hh int;
begin
  if v is null then return null; end if;
  if v = 'now' then return now(); end if;
  begin
    if v ~ '^\d{4}-\d{2}-\d{2}' then
      if v ~ '(z|[+-]\d{2}(:?\d{2})?)$' then return v::timestamptz; end if;
      return v::timestamp at time zone 'America/New_York';
    end if;
  exception when others then return null;
  end;
  v_c := replace(replace(v, '.', ''), ' ', '');
  m := regexp_match(v_c, '^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$');
  if m is null then return null; end if;
  h := m[1]::int; mi := coalesce(m[2], '0')::int; ap := m[3];
  if mi > 59 then return null; end if;
  if ap is not null then
    if h < 1 or h > 12 then return null; end if;
    v_hours := array[(h % 12) + case when ap like 'p%' then 12 else 0 end];
  elsif h between 1 and 12 then
    v_hours := array[h % 12, (h % 12) + 12];
  elsif h between 0 and 23 then
    v_hours := array[h];
  else
    return null;
  end if;
  -- Prefer a moment that isn't in the future and is within 16h of p_near; otherwise the closest one
  -- (which the caller then refuses as "in the future" instead of silently moving it a day back).
  foreach hh in array v_hours loop
    for d in -1..1 loop
      v_cand := ((v_near_et::date + d) + make_time(hh, mi, 0)) at time zone 'America/New_York';
      if v_cand <= v_limit and abs(extract(epoch from v_cand - p_near)) <= 16 * 3600
         and (v_best is null or abs(extract(epoch from v_cand - p_near)) < abs(extract(epoch from v_best - p_near))) then
        v_best := v_cand;
      end if;
      if v_any is null or abs(extract(epoch from v_cand - p_near)) < abs(extract(epoch from v_any - p_near)) then
        v_any := v_cand;
      end if;
    end loop;
  end loop;
  return coalesce(v_best, v_any);
end;
$$;

-- ---------------------------------------------------------------- checks
-- Returns null when the times are fine, else a plain-words reason. p_id = the session being edited (null for a new one).
create or replace function startup_session_problem(p_id bigint, p_start timestamptz, p_stop timestamptz)
returns text language plpgsql stable as $$
declare v_other record;
begin
  if p_start is null then return 'start time missing'; end if;
  if p_start > now() then return 'start time ' || startup_clock(p_start) || ' is in the future'; end if;
  if p_stop is not null and p_stop > now() then return 'stop time ' || startup_clock(p_stop) || ' is in the future'; end if;
  if p_stop is not null and p_stop <= p_start then
    return 'stop (' || startup_clock(p_stop) || ') has to be after start (' || startup_clock(p_start) || ')';
  end if;
  select * into v_other from startup_sessions
   where id is distinct from p_id
     and start_at < coalesce(p_stop, now())
     and coalesce(stop_at, now()) > p_start
   order by start_at limit 1;
  if v_other.id is not null then
    return 'overlaps session ' || v_other.id || ' (' || v_other.project || ' ' || startup_clock(v_other.start_at) || '-' ||
           coalesce(startup_clock(v_other.stop_at), 'still running') || ' on ' ||
           to_char((v_other.start_at at time zone 'America/New_York')::date, 'Dy Mon FMDD') || ')';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------- a submitted day follows the change
create or replace function startup_refresh_day(p_day date)
returns void language plpgsql as $$
declare v_min int := round(startup_day_minutes(p_day));
begin
  if p_day is null then return; end if;
  update startup_daily_results set
    minutes = v_min,
    result = case when result = 'Off' then 'Off'
                  when exists(select 1 from startup_proof where log_date = p_day) then 'Win'
                  when v_min >= 10 then 'Showed up'
                  else 'Miss' end,
    xp = round(game_day_xp(p_day))
  where log_date = p_day and result is not null;
  update startup_daily_results set level = game_level(game_total_xp())
   where log_date = (select max(log_date) from startup_daily_results);
end;
$$;

-- ---------------------------------------------------------------- points follow the session
-- Makes the session's hour_worked row match its current times. Works after an edit and after a delete.
create or replace function startup_session_points(p_id bigint)
returns jsonb language plpgsql as $$
declare v_ref text := 'session:' || p_id;
declare v_s startup_sessions;
declare v_old game_task_log;
declare v_minutes int;
declare v_hours numeric;
declare v_day date;
declare v_game jsonb;
begin
  select * into v_s from startup_sessions where id = p_id;
  select * into v_old from game_task_log where task_key = 'hour_worked' and ref = v_ref and undone_at is null limit 1;
  if v_s.id is not null and v_s.points_legacy and v_old.id is null then
    return jsonb_build_object('changed', false, 'note', 'old session: its points were merged in a rebuild, left as they are');
  end if;
  if v_s.id is not null and v_s.stop_at is not null then
    v_minutes := round(extract(epoch from (v_s.stop_at - v_s.start_at)) / 60.0);
    v_day := (v_s.start_at at time zone 'America/New_York')::date;
    if v_minutes >= 1 then v_hours := round(v_minutes / 60.0, 4); end if;
  end if;

  if v_old.id is null and v_hours is null then
    return jsonb_build_object('changed', false, 'note', case when v_s.stop_at is null then 'still running: points come when it stops' end);
  end if;
  if v_old.id is not null and v_hours is not null and v_old.quantity = v_hours
     and v_old.log_date = v_day and v_old.project is not distinct from v_s.project then
    return jsonb_build_object('changed', false, 'hours', v_hours, 'xp', v_old.xp);
  end if;

  if v_old.id is not null then
    update game_task_log set undone_at = now(), ref = v_ref || ':undone:' || id where id = v_old.id;
  end if;
  if v_hours is not null then
    v_game := log_game_task('hour_worked', v_hours::text, null, 'timer', v_s.project);
    update game_task_log set log_date = v_day, ref = v_ref where id = (v_game->>'id')::bigint;
  end if;
  if v_old.id is not null and v_old.log_date is distinct from v_day then perform startup_refresh_day(v_old.log_date); end if;
  perform startup_refresh_day(v_day);
  return jsonb_build_object('changed', true,
    'hours_before', v_old.quantity, 'xp_before', v_old.xp,
    'hours', v_hours, 'xp', (v_game->>'xp')::numeric, 'game', v_game);
end;
$$;

-- ---------------------------------------------------------------- session lookup ('last' = the most recent real one)
create or replace function startup_find_session(p_id text)
returns bigint language sql stable as $$
  select case
    when lower(coalesce(nullif(nullif(trim(coalesce(p_id, '')), ''), 'null'), 'last')) in ('last', 'latest', 'current', 'open')
      then (select id from startup_sessions                -- skip 0-minute clicks (e.g. a project switch right before a break)
            where stop_at is null or stop_at - start_at >= interval '1 minute' order by start_at desc limit 1)
    else (select id from startup_sessions where id = nullif(regexp_replace(p_id, '[^0-9]', '', 'g'), '')::bigint)
  end
$$;

create or replace function startup_session_json(p_id bigint)
returns jsonb language sql stable as $$
  select jsonb_build_object('id', id, 'project', project,
    'day', to_char((start_at at time zone 'America/New_York')::date, 'Dy Mon FMDD'),
    'start', startup_clock(start_at), 'stop', coalesce(startup_clock(stop_at), 'running'),
    'minutes', round(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 60))
  from startup_sessions where id = p_id
$$;

-- ---------------------------------------------------------------- stop (optionally "I stopped at 3:30")
drop function if exists stop_startup_session();
create or replace function stop_startup_session(p_at text default null)
returns jsonb language plpgsql as $$
declare v_session startup_sessions;
declare v_at timestamptz;
declare v_minutes int;
declare v_points jsonb;
begin
  select * into v_session from startup_sessions where stop_at is null order by start_at desc limit 1;
  if v_session.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no open session');
  end if;
  if nullif(nullif(trim(coalesce(p_at, '')), ''), 'null') is null then
    v_at := now();
  else
    v_at := startup_parse_at(p_at, now());
    if v_at is null then return jsonb_build_object('ok', false, 'reason', 'could not read the time "' || p_at || '"'); end if;
    if v_at > now() + interval '2 minutes' then
      return jsonb_build_object('ok', false, 'reason', 'stop time ' || startup_clock(v_at) || ' is in the future');
    end if;
    v_at := least(v_at, now());
    if v_at <= v_session.start_at then
      return jsonb_build_object('ok', false, 'reason', 'stop (' || startup_clock(v_at) || ') has to be after start (' ||
        startup_clock(v_session.start_at) || ')', 'session', startup_session_json(v_session.id));
    end if;
  end if;
  update startup_sessions set stop_at = v_at where id = v_session.id;
  v_minutes := round(extract(epoch from (v_at - v_session.start_at)) / 60.0);
  v_points := startup_session_points(v_session.id);
  return jsonb_build_object('ok', true, 'id', v_session.id, 'project', v_session.project, 'minutes', v_minutes,
    'start', startup_clock(v_session.start_at), 'stop', startup_clock(v_at),
    'game', v_points->'game', 'today_minutes', round(startup_day_minutes(startup_today())));
end;
$$;

-- ---------------------------------------------------------------- start (optionally "started at 5")
drop function if exists start_startup_session(text, text);
create or replace function start_startup_session(p_project text default null, p_kind text default 'build', p_at text default null)
returns jsonb language plpgsql as $$
declare v_project text := nullif(nullif(trim(coalesce(p_project, '')), ''), 'null');
declare v_kind text := coalesce(nullif(nullif(trim(coalesce(p_kind, '')), ''), 'null'), 'build');
declare v_at timestamptz;
declare v_open startup_sessions;
declare v_id bigint;
declare v_stopped jsonb;
declare v_problem text;
begin
  if nullif(nullif(trim(coalesce(p_at, '')), ''), 'null') is null then
    v_at := now();
  else
    v_at := startup_parse_at(p_at, now());
    if v_at is null then return jsonb_build_object('ok', false, 'reason', 'could not read the time "' || p_at || '"'); end if;
    if v_at > now() + interval '2 minutes' then
      return jsonb_build_object('ok', false, 'reason', 'start time ' || startup_clock(v_at) || ' is in the future');
    end if;
    v_at := least(v_at, now());
  end if;
  if v_project is null then  -- back from a break: that break's project; else the latest real session's
    select project into v_project from startup_breaks where not resumed order by started_at desc limit 1;
    if v_project is null then
      select project into v_project from startup_sessions
       where stop_at is null or stop_at - start_at >= interval '1 minute' order by start_at desc limit 1;
    end if;
    v_project := coalesce(v_project, 'Personal agent');
  end if;
  select * into v_open from startup_sessions where stop_at is null order by start_at desc limit 1;
  if v_open.id is not null then
    if v_at <= v_open.start_at then
      return jsonb_build_object('ok', false, 'reason', 'the timer is already on since ' || startup_clock(v_open.start_at) ||
        ' (' || v_open.project || '); fix that session instead', 'session', startup_session_json(v_open.id));
    end if;
    v_stopped := stop_startup_session(to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    if not coalesce((v_stopped->>'ok')::boolean, false) then return v_stopped; end if;
  end if;
  v_problem := startup_session_problem(null, v_at, null);
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem, 'stopped_previous', v_stopped); end if;
  insert into startup_sessions (project, kind, start_at) values (v_project, v_kind, v_at) returning id into v_id;
  update startup_breaks set resumed = true, resumed_at = now() where not resumed;
  return jsonb_build_object('ok', true, 'id', v_id, 'project', v_project, 'start_at', v_at, 'start', startup_clock(v_at),
    'stopped_previous', v_stopped, 'today_minutes', round(startup_day_minutes(startup_today())));
end;
$$;

-- ---------------------------------------------------------------- edit / add / delete
create or replace function edit_startup_session(p_id text default 'last', p_start text default null, p_stop text default null,
                                                p_project text default null)
returns jsonb language plpgsql as $$
declare v_id bigint := startup_find_session(p_id);
declare v_s startup_sessions;
declare v_start timestamptz;
declare v_stop timestamptz;
declare v_project text := nullif(nullif(trim(coalesce(p_project, '')), ''), 'null');
declare v_before jsonb;
declare v_problem text;
declare v_points jsonb;
begin
  select * into v_s from startup_sessions where id = v_id;
  if v_s.id is null then return jsonb_build_object('ok', false, 'reason', 'no session ' || coalesce(p_id, '')); end if;
  v_before := startup_session_json(v_s.id);
  v_start := v_s.start_at;
  v_stop := v_s.stop_at;
  if nullif(nullif(trim(coalesce(p_start, '')), ''), 'null') is not null then
    v_start := startup_parse_at(p_start, v_s.start_at);
    if v_start is null then return jsonb_build_object('ok', false, 'reason', 'could not read the time "' || p_start || '"'); end if;
  end if;
  if nullif(nullif(trim(coalesce(p_stop, '')), ''), 'null') is not null then
    v_stop := startup_parse_at(p_stop, coalesce(v_s.stop_at, now()));
    if v_stop is null then return jsonb_build_object('ok', false, 'reason', 'could not read the time "' || p_stop || '"'); end if;
    if v_stop > now() and v_stop <= now() + interval '2 minutes' then v_stop := now(); end if;
  end if;
  if v_project is not null then
    select name into v_project from startup_projects where lower(name) = lower(v_project) or name ilike v_project || '%' order by id limit 1;
    if v_project is null then return jsonb_build_object('ok', false, 'reason', 'unknown project "' || p_project || '"'); end if;
  end if;
  v_problem := startup_session_problem(v_s.id, v_start, v_stop);
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem, 'session', v_before); end if;
  update startup_sessions set start_at = v_start, stop_at = v_stop, project = coalesce(v_project, project) where id = v_s.id;
  v_points := startup_session_points(v_s.id);
  return jsonb_build_object('ok', true, 'before', v_before, 'after', startup_session_json(v_s.id),
    'points', v_points - 'game', 'day_minutes', round(startup_day_minutes((v_start at time zone 'America/New_York')::date)));
end;
$$;

create or replace function add_startup_session(p_project text, p_start text, p_stop text)
returns jsonb language plpgsql as $$
declare v_project text := nullif(nullif(trim(coalesce(p_project, '')), ''), 'null');
declare v_start timestamptz := startup_parse_at(p_start, now());
declare v_stop timestamptz;
declare v_problem text;
declare v_id bigint;
declare v_points jsonb;
begin
  if v_start is null then return jsonb_build_object('ok', false, 'reason', 'could not read the start time "' || coalesce(p_start, '') || '"'); end if;
  v_stop := startup_parse_at(p_stop, greatest(v_start, now()));
  if v_stop is null then return jsonb_build_object('ok', false, 'reason', 'could not read the stop time "' || coalesce(p_stop, '') || '"'); end if;
  if v_stop > now() and v_stop <= now() + interval '2 minutes' then v_stop := now(); end if;
  if v_project is null then
    select project into v_project from startup_sessions order by start_at desc limit 1;
  else
    select name into v_project from startup_projects where lower(name) = lower(v_project) or name ilike v_project || '%' order by id limit 1;
    if v_project is null then return jsonb_build_object('ok', false, 'reason', 'unknown project "' || p_project || '"'); end if;
  end if;
  v_problem := startup_session_problem(null, v_start, v_stop);
  if v_problem is not null then return jsonb_build_object('ok', false, 'reason', v_problem); end if;
  insert into startup_sessions (project, start_at, stop_at, source) values (coalesce(v_project, 'Personal agent'), v_start, v_stop, 'added')
  returning id into v_id;
  v_points := startup_session_points(v_id);
  return jsonb_build_object('ok', true, 'session', startup_session_json(v_id), 'points', v_points - 'game',
    'day_minutes', round(startup_day_minutes((v_start at time zone 'America/New_York')::date)));
end;
$$;

create or replace function delete_startup_session(p_id text)
returns jsonb language plpgsql as $$
declare v_id bigint := nullif(regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g'), '')::bigint;
declare v_before jsonb := startup_session_json(v_id);
declare v_day date;
declare v_points jsonb;
begin
  if v_before is null then return jsonb_build_object('ok', false, 'reason', 'no session ' || coalesce(p_id, '')); end if;
  select (start_at at time zone 'America/New_York')::date into v_day from startup_sessions where id = v_id;
  delete from startup_sessions where id = v_id;
  v_points := startup_session_points(v_id);
  perform startup_refresh_day(v_day);
  return jsonb_build_object('ok', true, 'deleted', v_before, 'points', v_points - 'game',
    'day_minutes', round(startup_day_minutes(v_day)));
end;
$$;

-- ---------------------------------------------------------------- status (for the bot)
create or replace function get_timer_status()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'now', to_char(now() at time zone 'America/New_York', 'Dy Mon FMDD, FMHH12:MI am'),
    'running', (select startup_session_json(id) from startup_sessions where stop_at is null order by start_at desc limit 1),
    'break', (select jsonb_build_object('project', project, 'started', startup_clock(started_at), 'ends', startup_clock(resume_at),
                'over', resume_at <= now())
              from startup_breaks where not resumed order by started_at desc limit 1),
    'today_minutes', round(startup_day_minutes(startup_today())),
    'today_sessions', coalesce((select jsonb_agg(startup_session_json(id) order by start_at) from startup_sessions
                                where (start_at at time zone 'America/New_York')::date = startup_today()
                                  and coalesce(stop_at, now()) - start_at >= interval '1 minute'), '[]'::jsonb),
    'yesterday_sessions', coalesce((select jsonb_agg(startup_session_json(id) order by start_at) from startup_sessions
                                where (start_at at time zone 'America/New_York')::date = startup_today() - 1
                                  and coalesce(stop_at, now()) - start_at >= interval '1 minute'), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------- breaks no longer restart the timer
create or replace function check_startup_break_due()
returns jsonb language sql as $$
  select jsonb_build_object('due', false)  -- the timer assistant (get_timer_watch) asks instead of restarting
$$;

-- ---------------------------------------------------------------- one-time backfill: tag existing points rows
-- A session and an untagged hour_worked row match on day + project + hours (one to one only).
with s as (
  select id, project, (start_at at time zone 'America/New_York')::date d,
         round(round(extract(epoch from stop_at - start_at) / 60.0) / 60.0, 4) hours
  from startup_sessions where stop_at is not null and stop_at - start_at >= interval '30 seconds'),
pairs as (
  select s.id sid, r.id rid from s join game_task_log r
    on r.task_key = 'hour_worked' and r.undone_at is null and r.ref is null
   and r.log_date = s.d and r.project is not distinct from s.project and abs(r.quantity - s.hours) < 0.001),
uniq as (
  select sid, rid from pairs p
  where (select count(*) from pairs where sid = p.sid) = 1 and (select count(*) from pairs where rid = p.rid) = 1)
update game_task_log g set ref = 'session:' || u.sid from uniq u
 where g.id = u.rid and not exists(select 1 from game_task_log x where x.task_key = 'hour_worked' and x.ref = 'session:' || u.sid);

update startup_sessions s set points_legacy = true
 where stop_at is not null and round(extract(epoch from stop_at - start_at) / 60.0) >= 1
   and not exists(select 1 from game_task_log g where g.task_key = 'hour_worked' and g.ref = 'session:' || s.id);

-- ---------------------------------------------------------------- locked to the server (lesson 13)
do $$
declare f text;
begin
  foreach f in array array[
    'startup_parse_at(text, timestamptz)', 'startup_session_problem(bigint, timestamptz, timestamptz)',
    'startup_refresh_day(date)', 'startup_session_points(bigint)', 'startup_find_session(text)',
    'startup_session_json(bigint)', 'stop_startup_session(text)', 'start_startup_session(text, text, text)',
    'edit_startup_session(text, text, text, text)', 'add_startup_session(text, text, text)',
    'delete_startup_session(text)', 'get_timer_status()', 'check_startup_break_due()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
