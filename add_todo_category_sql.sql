-- Gives to-dos a category (Technical / Business) so a project's list can be split in two.
-- Old rows stay null (shown as "Uncategorized" in the app until re-tagged). Safe to re-run; apply after todos_sql.sql.
begin;

alter table startup_todos add column if not exists category text;

create or replace function add_startup_todo(p_project text, p_text text, p_day text default 'today', p_tag text default 'new', p_category text default 'Technical')
returns jsonb language plpgsql as $$
declare v_project text := coalesce(nullif(nullif(trim(coalesce(p_project, '')), ''), 'null'), 'Personal agent');
declare v_text text := nullif(nullif(trim(coalesce(p_text, '')), ''), 'null');
declare v_tag text := coalesce(nullif(nullif(trim(coalesce(p_tag, '')), ''), 'null'), 'new');
declare v_category text := case when lower(coalesce(trim(p_category), '')) like 'business%' or lower(coalesce(trim(p_category), '')) like 'biz%' then 'Business' else 'Technical' end;
declare v_id bigint;
begin
  if v_text is null then return jsonb_build_object('ok', false, 'reason', 'text required'); end if;
  insert into startup_projects (name) values (v_project) on conflict (name) do nothing;
  insert into startup_todos (project, text, day, tag, category) values (v_project, v_text, startup_parse_day(p_day), v_tag, v_category)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function dashboard_add_todo(p_token text, p_project text, p_text text, p_day text default 'today', p_tag text default 'new', p_category text default 'Technical')
returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return add_startup_todo(p_project, p_text, p_day, p_tag, p_category);
end;
$$;

create or replace function get_dashboard_projects() returns jsonb language plpgsql stable as $$
declare v_today date := startup_today();
declare v_week_start date := v_today - (extract(isodow from v_today)::int - 1);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'name', p.name, 'status', p.status,
      'total_hours', round((select coalesce(sum(extract(epoch from (coalesce(stop_at, now()) - start_at))), 0) from startup_sessions where project = p.name) / 3600.0, 1),
      'week_hours', round((select coalesce(sum(startup_day_minutes(d::date, p.name)), 0) from generate_series(v_week_start, v_today, interval '1 day') d) / 60.0, 1),
      'last7_hours', (select jsonb_agg(round(startup_day_minutes(d::date, p.name) / 60.0, 1) order by d) from generate_series(v_today - 6, v_today, interval '1 day') d),
      'shipped', (select coalesce(sum(quantity), 0) from game_task_log where undone_at is null and task_key = 'shipped' and project = p.name),
      'open_items', (select count(*) from startup_todos where project = p.name and not done),
      'done_items', (select count(*) from startup_todos where project = p.name and done),
      'todos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'day', day, 'tag', tag, 'category', category)
                         order by coalesce(category, 'zzz'), day nulls last, array_position(array['now','next','later'], tag) nulls last, id)
                         from startup_todos where project = p.name and not done), '[]'::jsonb),
      'recent_done', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'day', day,
                           'proof', exists(select 1 from startup_proof pr where pr.todo_id = t.id)) order by done_at desc)
                         from (select * from startup_todos where project = p.name and done order by done_at desc nulls last limit 5) t), '[]'::jsonb),
      'last_worked', (select max((start_at at time zone 'America/New_York')::date) from startup_sessions where project = p.name),
      'first_worked', (select min((start_at at time zone 'America/New_York')::date) from startup_sessions where project = p.name),
      'points', (select coalesce(sum(xp), 0) from game_task_log where undone_at is null and project = p.name),
      'summary', p.summary
    ) order by (p.status = 'Archived'), (p.status = 'Parked'), p.ord)
    from (
      select name, status, id ord, summary from startup_projects
      union all
      select distinct x.project, 'Building', 1000000, null::text from (
        select project from startup_sessions union select project from startup_todos
      ) x where x.project is not null and not exists (select 1 from startup_projects sp where sp.name = x.project)
    ) p), '[]'::jsonb);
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
