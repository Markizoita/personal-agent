-- Archived projects: off the active Projects tab and the project pickers, but their hours and points still count.
-- Safe to re-run. Apply after addon_sql.sql, then re-run todos_sql.sql (it lists archived projects last with a summary).
begin;

alter table startup_projects add column if not exists summary text;

update startup_projects set status = 'Archived', summary = v.summary
from (values
  ('Vibe animation', 'Blender previz driving AI video on a rented GPU; first believable person held in a generated clip (Sep 11–18).'),
  ('MyFlow', 'Budget app: a Next.js web version, then an Expo mobile app exported for the web (Sep 3–Nov 2).')
) v(name, summary)
where startup_projects.name = v.name;

-- The project pickers (adding a to-do, outside work on submit) leave archived projects out.
-- addon_sql.sql has the same change, so re-running it keeps the filter.
do $$
declare f text;
begin
  foreach f in array array['get_dashboard_home()', 'get_startup_submit_preview()'] loop
    execute replace(pg_get_functiondef(f::regprocedure),
      'from startup_projects), ''[]''::jsonb)',
      'from startup_projects where status <> ''Archived''), ''[]''::jsonb)');
  end loop;
end $$;

commit;
