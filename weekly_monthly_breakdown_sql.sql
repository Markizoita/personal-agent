-- Bundles everything the weekly/monthly 10pm Breakdown needs, current period vs. the prior one,
-- with every delta pre-computed in SQL (never left for the LLM to work out). Same one-RPC-per-
-- feature shape as get_daily_form. Test both in a rolled-back transaction before applying:
--   node query_sql.js "begin; select get_weekly_breakdown('<a past Sunday>'); rollback;"
--   node query_sql.js "begin; select get_monthly_breakdown('<a past month-end date>'); rollback;"

create or replace function get_weekly_breakdown(p_end_date date)
returns jsonb
language plpgsql
as $$
declare
  v_start date := p_end_date - 6;
  v_end date := p_end_date;
  v_prev_end date := v_start - 1;
  v_prev_start date := v_prev_end - 6;
  v_day_start timestamptz := v_start::timestamp at time zone 'America/New_York';
  v_day_end timestamptz := (v_end + 1)::timestamp at time zone 'America/New_York';
  v_prev_day_start timestamptz := v_prev_start::timestamp at time zone 'America/New_York';
  v_prev_day_end timestamptz := (v_prev_end + 1)::timestamp at time zone 'America/New_York';

  v_total_xp_now numeric;
  v_xp_week numeric;
  v_xp_prev_week numeric;
  v_level int;

  v_win int; v_showed_up int; v_off int; v_miss int;
  v_miss_days jsonb;

  v_hours numeric;
  v_prev_hours numeric;
  v_by_project jsonb;

  v_spend numeric;
  v_prev_spend numeric;
  v_biggest jsonb;

  v_gym_days int; v_prev_gym_days int;
  v_avg_sleep numeric; v_prev_avg_sleep numeric;
  v_avg_mood numeric; v_prev_avg_mood numeric;

  v_wake wake_proof%rowtype;
  v_finished jsonb;
  v_notable jsonb;
  v_period_label text;
begin
  v_period_label := case when date_trunc('month', v_start) = date_trunc('month', v_end)
    then to_char(v_start, 'Mon FMDD') || '–' || to_char(v_end, 'FMDD')
    else to_char(v_start, 'Mon FMDD') || '–' || to_char(v_end, 'Mon FMDD') end;

  select coalesce(total_xp, 0) into v_total_xp_now from startup_state where id = 1;

  select coalesce(sum(xp), 0) into v_xp_week
  from game_task_log where log_date between v_start and v_end and undone_at is null;

  select coalesce(sum(xp), 0) into v_xp_prev_week
  from game_task_log where log_date between v_prev_start and v_prev_end and undone_at is null;

  v_level := game_level(v_total_xp_now);

  select count(*) filter (where result = 'Win'), count(*) filter (where result = 'Showed up'),
         count(*) filter (where result = 'Off'), count(*) filter (where result = 'Miss')
  into v_win, v_showed_up, v_off, v_miss
  from startup_daily_results where log_date between v_start and v_end;

  select coalesce(jsonb_agg(trim(to_char(log_date, 'FMDay')) order by log_date), '[]'::jsonb)
  into v_miss_days
  from startup_daily_results where log_date between v_start and v_end and result = 'Miss';

  select coalesce(sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0), 0)
  into v_hours
  from startup_sessions where start_at >= v_day_start and start_at < v_day_end;

  select coalesce(sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0), 0)
  into v_prev_hours
  from startup_sessions where start_at >= v_prev_day_start and start_at < v_prev_day_end;

  select coalesce(jsonb_agg(jsonb_build_object('project', project, 'hours', round(hours, 1)) order by hours desc), '[]'::jsonb)
  into v_by_project
  from (
    select project, sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0) as hours
    from startup_sessions where start_at >= v_day_start and start_at < v_day_end
    group by project
  ) p;

  select coalesce(sum(amount), 0) into v_spend
  from spending where created_at >= v_day_start and created_at < v_day_end;

  select coalesce(sum(amount), 0) into v_prev_spend
  from spending where created_at >= v_prev_day_start and created_at < v_prev_day_end;

  select jsonb_build_object('merchant', merchant, 'amount', amount) into v_biggest
  from spending where created_at >= v_day_start and created_at < v_day_end
  order by amount desc limit 1;

  select count(*) filter (where gym_done), avg(sleep_hours), avg(mood)
  into v_gym_days, v_avg_sleep, v_avg_mood
  from daily_log where log_date between v_start and v_end;

  select count(*) filter (where gym_done), avg(sleep_hours), avg(mood)
  into v_prev_gym_days, v_prev_avg_sleep, v_prev_avg_mood
  from daily_log where log_date between v_prev_start and v_prev_end;

  select * into v_wake from wake_proof where log_date <= v_end order by log_date desc limit 1;

  select coalesce(jsonb_agg(title), '[]'::jsonb) into v_finished
  from learned_items where status = 'finished' and updated_at >= v_day_start and updated_at < v_day_end;

  select coalesce(jsonb_agg(jsonb_build_object('project', project, 'note', note, 'task', task_name,
           'day', trim(to_char(log_date, 'FMDay'))) order by log_date), '[]'::jsonb)
  into v_notable
  from game_task_log
  where log_date between v_start and v_end and task_key in ('shipped', 'milestone') and undone_at is null;

  return jsonb_build_object(
    'period_label', 'Week of ' || v_period_label,
    'start_date', v_start, 'end_date', v_end,
    'game', jsonb_build_object('level', v_level, 'xp_week', round(v_xp_week), 'xp_prev_week', round(v_xp_prev_week),
      'xp_delta', round(v_xp_week - v_xp_prev_week)),
    'results', jsonb_build_object('win', v_win, 'showed_up', v_showed_up, 'off', v_off, 'miss', v_miss, 'miss_days', v_miss_days),
    'startup_hours', jsonb_build_object('total_hours', round(v_hours, 1), 'prev_total_hours', round(v_prev_hours, 1),
      'delta_hours', round(v_hours - v_prev_hours, 1), 'by_project', v_by_project),
    'spending', jsonb_build_object('total', round(v_spend, 2), 'prev_total', round(v_prev_spend, 2),
      'delta', round(v_spend - v_prev_spend, 2), 'biggest_purchase', v_biggest),
    'health', jsonb_build_object('gym_days', v_gym_days, 'prev_gym_days', v_prev_gym_days,
      'avg_sleep_hours', round(v_avg_sleep, 1), 'prev_avg_sleep_hours', round(v_prev_avg_sleep, 1),
      'avg_mood', round(v_avg_mood, 1), 'prev_avg_mood', round(v_prev_avg_mood, 1)),
    'wake', jsonb_build_object('streak_current', v_wake.streak_current, 'streak_best', v_wake.streak_best),
    'learned', jsonb_build_object('finished', v_finished),
    'notable_events', v_notable
  );
end;
$$;

create or replace function get_monthly_breakdown(p_end_date date)
returns jsonb
language plpgsql
as $$
declare
  v_start date := date_trunc('month', p_end_date)::date;
  v_end date := (date_trunc('month', p_end_date) + interval '1 month' - interval '1 day')::date;
  v_prev_start date := date_trunc('month', v_start - 1)::date;
  v_prev_end date := v_start - 1;
  v_day_start timestamptz := v_start::timestamp at time zone 'America/New_York';
  v_day_end timestamptz := (v_end + 1)::timestamp at time zone 'America/New_York';
  v_prev_day_start timestamptz := v_prev_start::timestamp at time zone 'America/New_York';
  v_prev_day_end timestamptz := (v_prev_end + 1)::timestamp at time zone 'America/New_York';

  v_total_xp_now numeric;
  v_xp_month numeric;
  v_xp_prev_month numeric;
  v_level_end int;
  v_level_start int;

  v_hours numeric;
  v_prev_hours numeric;
  v_strongest jsonb;
  v_quietest jsonb;

  v_gym_days int; v_prev_gym_days int;
  v_avg_sleep numeric; v_prev_avg_sleep numeric;
  v_avg_mood numeric; v_min_mood int;
  v_prev_avg_mood numeric;

  v_spend numeric; v_prev_spend numeric;
  v_top_categories jsonb;

  v_books_finished jsonb;
  v_mid_book jsonb;
  v_podcast_minutes numeric;
  v_prev_podcast_minutes numeric;

  v_streak_broken boolean;
begin
  select coalesce(total_xp, 0) into v_total_xp_now from startup_state where id = 1;

  select coalesce(sum(xp), 0) into v_xp_month
  from game_task_log where log_date between v_start and v_end and undone_at is null;

  select coalesce(sum(xp), 0) into v_xp_prev_month
  from game_task_log where log_date between v_prev_start and v_prev_end and undone_at is null;

  v_level_end := game_level(v_total_xp_now);
  v_level_start := game_level(greatest(v_total_xp_now - v_xp_month, 0));

  select coalesce(sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0), 0)
  into v_hours
  from startup_sessions where start_at >= v_day_start and start_at < v_day_end;

  select coalesce(sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0), 0)
  into v_prev_hours
  from startup_sessions where start_at >= v_prev_day_start and start_at < v_prev_day_end;

  with weeks as (
    select date_trunc('week', (start_at at time zone 'America/New_York'))::date as wk,
           sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0) as hours
    from startup_sessions
    where start_at >= v_day_start and start_at < v_day_end
    group by 1
  )
  select jsonb_build_object('label', to_char(wk, 'Mon FMDD') || '–' || to_char(wk + 6, 'FMDD'), 'hours', round(hours, 1))
  into v_strongest from weeks order by hours desc limit 1;

  with weeks as (
    select date_trunc('week', (start_at at time zone 'America/New_York'))::date as wk,
           sum(extract(epoch from (coalesce(stop_at, now()) - start_at)) / 3600.0) as hours
    from startup_sessions
    where start_at >= v_day_start and start_at < v_day_end
    group by 1
  )
  select jsonb_build_object('label', to_char(wk, 'Mon FMDD') || '–' || to_char(wk + 6, 'FMDD'), 'hours', round(hours, 1))
  into v_quietest from weeks order by hours asc limit 1;

  select count(*) filter (where gym_done), avg(sleep_hours), avg(mood), min(mood)
  into v_gym_days, v_avg_sleep, v_avg_mood, v_min_mood
  from daily_log where log_date between v_start and v_end;

  select count(*) filter (where gym_done), avg(sleep_hours), avg(mood)
  into v_prev_gym_days, v_prev_avg_sleep, v_prev_avg_mood
  from daily_log where log_date between v_prev_start and v_prev_end;

  select coalesce(sum(amount), 0) into v_spend
  from spending where created_at >= v_day_start and created_at < v_day_end;

  select coalesce(sum(amount), 0) into v_prev_spend
  from spending where created_at >= v_prev_day_start and created_at < v_prev_day_end;

  select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount', round(amount, 2)) order by amount desc), '[]'::jsonb)
  into v_top_categories
  from (
    select coalesce(category, merchant, 'Other') as category, sum(amount) as amount
    from spending where created_at >= v_day_start and created_at < v_day_end
    group by 1 order by 2 desc limit 3
  ) c;

  select coalesce(jsonb_agg(title), '[]'::jsonb) into v_books_finished
  from learned_items where type = 'book' and status = 'finished' and updated_at >= v_day_start and updated_at < v_day_end;

  select jsonb_build_object('title', title, 'pct', round(current / total * 100))
  into v_mid_book
  from learned_items where type = 'book' and status = 'in_progress' and total is not null and total > 0
  order by updated_at desc limit 1;

  select coalesce(sum(l.delta), 0) into v_podcast_minutes
  from learned_log l join learned_items i on i.id = l.item_id
  where i.type = 'podcast' and l.created_at >= v_day_start and l.created_at < v_day_end;

  select coalesce(sum(l.delta), 0) into v_prev_podcast_minutes
  from learned_log l join learned_items i on i.id = l.item_id
  where i.type = 'podcast' and l.created_at >= v_prev_day_start and l.created_at < v_prev_day_end;

  select exists(
    select 1 from wake_proof w1 join wake_proof w2 on w2.log_date = w1.log_date - 1
    where w1.log_date between v_start and v_end and w1.streak_current < w2.streak_current
  ) into v_streak_broken;

  return jsonb_build_object(
    'period_label', trim(to_char(v_start, 'FMMonth')),
    'prev_period_label', trim(to_char(v_prev_start, 'FMMonth')),
    'start_date', v_start, 'end_date', v_end,
    'game', jsonb_build_object('level_start', v_level_start, 'level_end', v_level_end,
      'xp_month', round(v_xp_month), 'xp_prev_month', round(v_xp_prev_month), 'xp_delta', round(v_xp_month - v_xp_prev_month)),
    'startup_hours', jsonb_build_object('total_hours', round(v_hours, 1), 'prev_total_hours', round(v_prev_hours, 1),
      'delta_hours', round(v_hours - v_prev_hours, 1), 'strongest_week', v_strongest, 'quietest_week', v_quietest),
    'health', jsonb_build_object('gym_days', v_gym_days, 'prev_gym_days', v_prev_gym_days,
      'avg_sleep_hours', round(v_avg_sleep, 1), 'prev_avg_sleep_hours', round(v_prev_avg_sleep, 1),
      'avg_mood', round(v_avg_mood, 1), 'min_mood', v_min_mood, 'prev_avg_mood', round(v_prev_avg_mood, 1)),
    'spending', jsonb_build_object('total', round(v_spend, 2), 'prev_total', round(v_prev_spend, 2),
      'delta', round(v_spend - v_prev_spend, 2), 'top_categories', v_top_categories),
    'learned', jsonb_build_object('books_finished', v_books_finished, 'mid_book', v_mid_book,
      'podcast_minutes', round(v_podcast_minutes), 'prev_podcast_minutes', round(v_prev_podcast_minutes)),
    'wake', jsonb_build_object('streak_broken', v_streak_broken)
  );
end;
$$;

grant execute on function get_weekly_breakdown, get_monthly_breakdown to service_role;
