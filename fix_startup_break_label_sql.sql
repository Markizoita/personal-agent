-- get_dashboard_home's break field returned a raw resume_at timestamptz; the client has no
-- timezone-formatting of its own (every other time on this app is formatted server-side, e.g.
-- startup_clock()). Add a resume_label ("2:45pm") so the UI just displays it.
-- Safe to re-run.
begin;

create or replace function get_dashboard_home() returns jsonb language plpgsql stable as $$
declare v_today date := startup_today();
declare v_submit date := startup_submit_date();
declare v_state jsonb := get_game_state();
begin
  return jsonb_build_object(
    'date', v_today,
    'date_label', to_char(v_today, 'Dy Mon FMDD'),
    'session', get_startup_open_session(),
    'break', (select jsonb_build_object('project', project, 'resume_at', resume_at, 'resume_label', startup_clock(resume_at))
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

commit;
