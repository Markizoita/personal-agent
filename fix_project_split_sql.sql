-- One-off (Projects section, step 6): Start Up Ops work on Nov 26-27 was counted under "Personal agent".
-- A rough split by time of day, agreed with Mark, moves it to "start up ops". Total hours and points stay the same.
-- Nov 28 is split separately once that day's timer has stopped.
begin;

create temp table split_before on commit drop as
  select game_total_xp() as xp,
         (select sum(extract(epoch from stop_at - start_at)) from startup_sessions where stop_at is not null) as secs;

do $$ begin
  if exists(select 1 from startup_sessions where project = 'start up ops' and start_at < '2026-11-28 05:00+00') then
    raise exception 'already applied';
  end if;
  if (select count(*) from startup_sessions where id in (75, 76, 72, 77, 78, 79, 80) and project = 'Personal agent') <> 7
     or (select count(*) from game_task_log where id in (65, 66, 67, 134, 136, 137, 138) and project = 'Personal agent') <> 7 then
    raise exception 'rows are not what this split expects';
  end if;
end $$;

-- Nov 26: 8:40 AM-1:00 PM stays (bot work: TikTok nudge, error alerts, /tweak);
-- 1:00-4:00 PM and 5:00-10:54 PM were the Start Up Ops build (first version, points, dashboard login).
insert into startup_sessions (project, kind, start_at, stop_at, source)
  select 'start up ops', kind, timestamp '2026-11-26 13:00' at time zone 'America/New_York', stop_at, 'split'
  from startup_sessions where id = 75;
update startup_sessions set stop_at = timestamp '2026-11-26 13:00' at time zone 'America/New_York' where id = 75;
update startup_sessions set project = 'start up ops' where id = 76;

-- Nov 27: the overnight stretch stays (server memory fix, bot token, backups);
-- 11:00 AM-4:13 PM was the home page, submit, add-ons, points and the history rebuild.
update startup_sessions set project = 'start up ops' where id in (72, 77, 78, 79, 80);

-- Hour points follow the hours; Win days and the two Start Up Ops shipped entries move with them.
insert into game_task_log (log_date, task_key, task_name, power, quantity, xp, source, note, project, created_at)
  select log_date, task_key, task_name, power, 8.9, 44.50, source, '1:00-4:00 PM and 5:00-10:54 PM', 'start up ops', created_at
  from game_task_log where id = 65;
update game_task_log set quantity = 4.3333, xp = 21.67, note = '8:40 AM-1:00 PM' where id = 65;
update game_task_log set project = 'start up ops' where id in (66, 67, 134, 136, 137, 138);

do $$ declare b record; begin
  select * into b from split_before;
  if game_total_xp() <> b.xp then raise exception 'points total changed: % -> %', b.xp, game_total_xp(); end if;
  if (select sum(extract(epoch from stop_at - start_at)) from startup_sessions where stop_at is not null) <> b.secs then
    raise exception 'hours total changed';
  end if;
end $$;

commit;
