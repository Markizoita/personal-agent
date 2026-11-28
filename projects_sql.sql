-- Projects section (plans/projects-section.md). Safe to re-run; apply after todos_sql.sql and archive_projects_sql.sql.
-- Step 1: add a project, change its status, rename it (everywhere its name is stored) and set its summary.
begin;

drop function if exists dashboard_set_project(text, text, text);
drop function if exists set_startup_project(text, text);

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

commit;
