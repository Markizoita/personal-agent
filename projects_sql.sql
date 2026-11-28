-- Projects section (plans/projects-section.md). Safe to re-run; apply after todos_sql.sql and archive_projects_sql.sql.
-- Step 1: add a project, change its status, rename it (everywhere its name is stored) and set its summary.
begin;

drop function if exists dashboard_set_project(text, text, text);
drop function if exists set_startup_project(text, text);

-- Step 3: an app-only notepad per project (separate from the Telegram notes).
create table if not exists project_notes (
  id bigserial primary key,
  project text not null,
  text text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists project_notes_project on project_notes (project);
alter table project_notes enable row level security;
revoke all on project_notes from anon, authenticated;
revoke all on sequence project_notes_id_seq from anon, authenticated;

-- Step 4: links per project (the project's "files": docs, Drive folders, claude.ai docs, GitHub). No uploads.
create table if not exists project_links (
  id bigserial primary key,
  project text not null,
  title text not null,
  url text not null,
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists project_links_project on project_links (project);
alter table project_links enable row level security;
revoke all on project_links from anon, authenticated;
revoke all on sequence project_links_id_seq from anon, authenticated;

-- p_status, p_new_name, p_summary left null = unchanged. p_summary '' clears it.
create or replace function set_startup_project(p_name text, p_status text default null, p_new_name text default null, p_summary text default null)
returns jsonb language plpgsql as $$
declare v_name text := nullif(nullif(trim(coalesce(p_name, '')), ''), 'null');
declare v_status text := nullif(nullif(trim(coalesce(p_status, '')), ''), 'null');
declare v_new text := nullif(nullif(trim(coalesce(p_new_name, '')), ''), 'null');
declare v_row startup_projects;
begin
  if v_name is null then return jsonb_build_object('ok', false, 'reason', 'name required'); end if;
  if v_status is not null and v_status not in ('Building', 'Testing', 'Parked', 'Archived') then
    return jsonb_build_object('ok', false, 'reason', 'unknown status');
  end if;
  if not exists(select 1 from startup_projects where name = v_name) then
    if exists(select 1 from startup_projects where lower(name) = lower(v_name)) then
      return jsonb_build_object('ok', false, 'reason', 'a project with that name already exists');
    end if;
    insert into startup_projects (name, status, summary)
    values (v_name, coalesce(v_status, 'Building'), nullif(trim(coalesce(p_summary, '')), ''))
    returning * into v_row;
    return jsonb_build_object('ok', true, 'created', true, 'name', v_row.name, 'status', v_row.status, 'summary', v_row.summary);
  end if;
  if v_new is not null and v_new <> v_name then
    if exists(select 1 from startup_projects where lower(name) = lower(v_new) and name <> v_name) then
      return jsonb_build_object('ok', false, 'reason', 'a project with that name already exists');
    end if;
    update startup_projects set name = v_new where name = v_name;
    update startup_sessions set project = v_new where project = v_name;
    update startup_todos set project = v_new where project = v_name;
    update startup_proof set project = v_new where project = v_name;
    update game_task_log set project = v_new where project = v_name;
    update claude_sessions set project = v_new where project = v_name;
    update project_notes set project = v_new where project = v_name;
    update project_links set project = v_new where project = v_name;
    v_name := v_new;
  end if;
  update startup_projects set
    status = coalesce(v_status, status),
    summary = case when p_summary is null then summary else nullif(trim(p_summary), '') end
  where name = v_name returning * into v_row;
  return jsonb_build_object('ok', true, 'created', false, 'name', v_row.name, 'status', v_row.status, 'summary', v_row.summary);
end;
$$;

create or replace function dashboard_set_project(p_token text, p_name text, p_status text default null, p_new_name text default null, p_summary text default null)
returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return set_startup_project(p_name, p_status, p_new_name, p_summary);
end;
$$;

revoke all on function set_startup_project(text, text, text, text) from public, anon, authenticated;
revoke all on function dashboard_set_project(text, text, text, text, text) from public, anon, authenticated;

-- Step 2: one project's page: its card data plus 30 days of hours, points by power, win days and what shipped.
create or replace function get_project_page(p_name text) returns jsonb language plpgsql stable as $$
declare v_name text := nullif(trim(coalesce(p_name, '')), '');
declare v_today date := startup_today();
declare v_card jsonb;
begin
  select p into v_card from jsonb_array_elements(get_dashboard_projects()) p where p->>'name' = v_name;
  if v_card is null then return jsonb_build_object('ok', false, 'reason', 'not found'); end if;
  return jsonb_build_object('ok', true) || v_card || jsonb_build_object(
    'last30', (select jsonb_agg(jsonb_build_object('date', d::date, 'hours', round(startup_day_minutes(d::date, v_name) / 60.0, 1)) order by d)
               from generate_series(v_today - 29, v_today, interval '1 day') d),
    'powers', coalesce((select jsonb_object_agg(power, xp) from (select power, sum(xp) xp from game_task_log
               where undone_at is null and project = v_name group by power) x), '{}'::jsonb),
    'win_days', (select count(distinct log_date) from game_task_log where undone_at is null and task_key = 'win_day' and project = v_name),
    'days_worked', (select count(distinct (start_at at time zone 'America/New_York')::date) from startup_sessions where project = v_name),
    'shipped_items', coalesce((select jsonb_agg(jsonb_build_object('date', log_date, 'task', task_name, 'note', note) order by log_date desc, id desc)
               from game_task_log where undone_at is null and task_key in ('shipped', 'milestone') and project = v_name), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text,
               'at', to_char(created_at at time zone 'America/New_York', 'Mon FMDD, FMHH12:MI AM'),
               'edited', updated_at > created_at + interval '1 minute') order by created_at desc, id desc)
               from project_notes where project = v_name), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'title', title, 'url', url, 'kind', kind) order by created_at, id)
               from project_links where project = v_name), '[]'::jsonb));
end;
$$;

create or replace function startup_link_kind(p_url text) returns text language sql immutable as $$
  select case
    when p_url ~* '^https?://docs\.google\.com/' then 'doc'
    when p_url ~* '^https?://drive\.google\.com/' then 'drive'
    when p_url ~* '^https?://([a-z0-9-]+\.)?claude\.ai/' then 'claude'
    when p_url ~* '^https?://(www\.)?github\.com/' then 'github'
    else 'other' end
$$;

create or replace function add_project_link(p_project text, p_title text, p_url text) returns jsonb language plpgsql as $$
declare v_url text := nullif(trim(coalesce(p_url, '')), '');
declare v_title text := nullif(trim(coalesce(p_title, '')), '');
declare v_id bigint;
begin
  if v_url is null or v_url !~* '^https?://[^\s/]+\.[^\s]+$' then return jsonb_build_object('ok', false, 'reason', 'not a web link'); end if;
  if not exists(select 1 from startup_projects where name = p_project) then return jsonb_build_object('ok', false, 'reason', 'unknown project'); end if;
  v_title := coalesce(v_title, substring(v_url from '^https?://(?:www\.)?([^/?#]+)'));
  insert into project_links (project, title, url, kind)
  values (p_project, left(v_title, 200), left(v_url, 2000), startup_link_kind(v_url)) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'kind', startup_link_kind(v_url));
end;
$$;

create or replace function delete_project_link(p_id text) returns jsonb language plpgsql as $$
declare v_id bigint := nullif(regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g'), '')::bigint;
begin
  delete from project_links where id = v_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not found'); end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function dashboard_add_project_link(p_token text, p_project text, p_title text, p_url text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return add_project_link(p_project, p_title, p_url);
end;
$$;
create or replace function dashboard_delete_project_link(p_token text, p_id text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return delete_project_link(p_id);
end;
$$;

revoke all on function startup_link_kind(text), add_project_link(text, text, text), delete_project_link(text),
  dashboard_add_project_link(text, text, text, text), dashboard_delete_project_link(text, text)
  from public, anon, authenticated;

create or replace function add_project_note(p_project text, p_text text) returns jsonb language plpgsql as $$
declare v_text text := nullif(trim(coalesce(p_text, '')), '');
declare v_id bigint;
begin
  if v_text is null then return jsonb_build_object('ok', false, 'reason', 'note is empty'); end if;
  if not exists(select 1 from startup_projects where name = p_project) then return jsonb_build_object('ok', false, 'reason', 'unknown project'); end if;
  insert into project_notes (project, text) values (p_project, left(v_text, 20000)) returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function edit_project_note(p_id text, p_text text) returns jsonb language plpgsql as $$
declare v_id bigint := nullif(regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g'), '')::bigint;
declare v_text text := nullif(trim(coalesce(p_text, '')), '');
begin
  if v_text is null then return jsonb_build_object('ok', false, 'reason', 'note is empty'); end if;
  update project_notes set text = left(v_text, 20000), updated_at = now() where id = v_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not found'); end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function delete_project_note(p_id text) returns jsonb language plpgsql as $$
declare v_id bigint := nullif(regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g'), '')::bigint;
begin
  delete from project_notes where id = v_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not found'); end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function dashboard_add_project_note(p_token text, p_project text, p_text text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return add_project_note(p_project, p_text);
end;
$$;
create or replace function dashboard_edit_project_note(p_token text, p_id text, p_text text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return edit_project_note(p_id, p_text);
end;
$$;
create or replace function dashboard_delete_project_note(p_token text, p_id text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return delete_project_note(p_id);
end;
$$;

revoke all on function add_project_note(text, text), edit_project_note(text, text), delete_project_note(text),
  dashboard_add_project_note(text, text, text), dashboard_edit_project_note(text, text, text), dashboard_delete_project_note(text, text)
  from public, anon, authenticated;

create or replace function dashboard_get_project(p_token text, p_name text) returns jsonb language plpgsql as $$
begin
  if not dashboard_session_valid(p_token) then return jsonb_build_object('ok', false, 'reason', 'invalid session'); end if;
  return get_project_page(p_name);
end;
$$;

revoke all on function get_project_page(text) from public, anon, authenticated;
revoke all on function dashboard_get_project(text, text) from public, anon, authenticated;

-- Step 5: Home's project picker starts on the last project worked on (the same change is in addon_sql.sql).
-- Claude notes take the running timer's project: that change is in ingest_claude_session (homepage_sql.sql).
do $do$
declare v_def text := pg_get_functiondef('get_dashboard_home()'::regprocedure);
begin
  if position('last_project' in v_def) = 0 then
    execute replace(v_def, $s$'date', v_today,$s$,
      $s$'date', v_today, 'last_project', (select project from startup_sessions order by start_at desc limit 1),$s$);
  end if;
end $do$;

commit;
