-- Timer assistant (plan: plans/timer-assistant.md, step 2).
-- get_timer_watch() runs every 5 minutes from the bot's Schedule Poll. It is cheap (no AI) and only says
-- "worth a look" when something might be off; then Haiku decides whether to send a short check-in.
-- Nothing here starts or stops the timer. Every time is America/New_York. Safe to re-run.
begin;

create table if not exists startup_checkins (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  sent boolean not null,                -- false = Haiku looked and decided to stay quiet
  reasons text[] not null default '{}', -- e.g. {break_over:9, long_stretch:113}
  text text,
  facts jsonb
);
alter table startup_checkins enable row level security;
revoke all on startup_checkins from public, anon, authenticated;
grant all on startup_checkins to service_role;
create index if not exists startup_checkins_created on startup_checkins (created_at desc);

-- Claude Code activity today that no timer session covers (#155). Every Claude note is "- HH:MM text", so its time
-- is known. A note is covered when a session (start-10 min .. stop+10 min, or still running) contains it. Uncovered
-- notes less than 30 min apart form a stretch; a stretch counts when it spans 20+ min or has 3+ notes.
create or replace function startup_untimed_stretches(p_now timestamptz default now())
returns jsonb language plpgsql stable as $$
declare v_day date := (p_now at time zone 'America/New_York')::date;
declare r record;
declare v_out jsonb := '[]'::jsonb;
declare v_start timestamptz; declare v_end timestamptz; declare v_n int := 0;
declare v_proj text;
begin
  for r in
    select n.t, n.project from (
      select distinct (v_day + substr(l, 3, 5)::time) at time zone 'America/New_York' as t, c.project
        from claude_sessions c cross join lateral regexp_split_to_table(c.summary, E'\n') l
       where c.day = v_day and l ~ '^- [0-9]{2}:[0-9]{2} ') n
     where n.t <= p_now
       and not exists(select 1 from startup_sessions s
                       where s.start_at - interval '10 minutes' <= n.t and coalesce(s.stop_at, p_now) + interval '10 minutes' >= n.t)
     order by n.t
  loop
    if v_start is not null and r.t - v_end >= interval '30 minutes' then
      if v_n >= 3 or v_end - v_start >= interval '20 minutes' then
        v_out := v_out || jsonb_build_object('start', startup_clock(v_start), 'end', startup_clock(v_end),
          'start_at', to_char(v_start at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI'),
          'end_at', to_char(v_end at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI'), 'notes', v_n, 'project', v_proj);
      end if;
      v_start := null; v_n := 0;
    end if;
    if v_start is null then v_start := r.t; v_proj := r.project; end if;
    v_end := r.t; v_n := v_n + 1;
  end loop;
  if v_start is not null and (v_n >= 3 or v_end - v_start >= interval '20 minutes') then
    v_out := v_out || jsonb_build_object('start', startup_clock(v_start), 'end', startup_clock(v_end),
      'start_at', to_char(v_start at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI'),
      'end_at', to_char(v_end at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI'), 'notes', v_n, 'project', v_proj);
  end if;
  return v_out;
end;
$$;

-- p_now is only for tests (pretend it's another time); the bot calls it with no arguments.
create or replace function get_timer_watch(p_now text default null)
returns jsonb language plpgsql as $$
declare v_now timestamptz := coalesce(nullif(nullif(trim(coalesce(p_now, '')), ''), 'null')::timestamptz, now());
declare v_et timestamp := v_now at time zone 'America/New_York';
declare v_today date := (v_now at time zone 'America/New_York')::date;
declare v_time time := (v_now at time zone 'America/New_York')::time;
declare v_weekday boolean := extract(isodow from v_now at time zone 'America/New_York') <= 5;
declare v_open startup_sessions;
declare v_break startup_breaks;
declare v_last_any timestamptz;
declare v_last_sent timestamptz;
declare v_last_chat timestamptz;
declare v_claude timestamptz;
declare v_claude_project text;
declare v_usual time;
declare v_today_min int;
declare v_submitted boolean;
declare v_off boolean;
declare v_since timestamptz;
declare v_reasons jsonb := '[]'::jsonb;
declare v_deep boolean;
declare v_prev date := (v_now at time zone 'America/New_York')::date - 1;
declare v_last_user timestamptz;
declare v_last_stop timestamptz;
declare v_wrap startup_wrapups;
declare v_stretch jsonb;
begin
  -- a break that ended 8h+ ago stops showing as a break
  update startup_breaks set resumed = true where not resumed and resume_at < v_now - interval '8 hours';

  -- quiet 4-7 AM. 1-4 AM is "deep night": only the after-midnight "still there?" question may go out then.
  if v_time >= '04:00' and v_time < '07:00' then return jsonb_build_object('flag', false, 'why', 'quiet hours'); end if;
  v_deep := v_time >= '01:00' and v_time < '04:00';
  select max(created_at) into v_last_any from startup_checkins where created_at <= v_now;
  if v_last_any > v_now - interval '45 minutes' then
    return jsonb_build_object('flag', false, 'why', 'checked ' || round(extract(epoch from v_now - v_last_any) / 60) || ' min ago');
  end if;
  select max(created_at) into v_last_chat from conversation_messages where created_at <= v_now;
  if v_last_chat > v_now - interval '10 minutes' then
    return jsonb_build_object('flag', false, 'why', 'chat active');
  end if;

  select max(created_at) into v_last_sent from startup_checkins where sent and created_at <= v_now;
  select * into v_open from startup_sessions where stop_at is null and start_at <= v_now order by start_at desc limit 1;
  select updated_at, project into v_claude, v_claude_project from claude_sessions
   where updated_at <= v_now order by updated_at desc limit 1;
  v_today_min := round(startup_day_minutes(v_today));
  v_submitted := exists(select 1 from startup_daily_results where log_date = v_today and submitted_at is not null);
  v_off := exists(select 1 from startup_daily_results where log_date = v_today and result = 'Off');

  -- 1. a break ended (10+ min ago) and the timer is still off
  select * into v_break from startup_breaks
   where not resumed and resume_at <= v_now - interval '10 minutes' and resume_at > v_now - interval '6 hours'
   order by resume_at desc limit 1;
  if v_break.id is not null and v_open.id is null
     and not exists(select 1 from startup_checkins where sent and ('break_over:' || v_break.id) = any(reasons)) then
    v_reasons := v_reasons || jsonb_build_object('key', 'break_over:' || v_break.id,
      'what', 'break (from ' || startup_clock(v_break.started_at) || ') ended at ' || startup_clock(v_break.resume_at) ||
              ', ' || round(extract(epoch from v_now - v_break.resume_at) / 60) || ' min ago, and the timer is still off');
  end if;

  if v_open.id is not null then
    -- 2. a long stretch (3h+) since the timer started or since the last check-in,
    --    unless Claude Code shows him working in the last 30 min
    v_since := greatest(v_open.start_at, coalesce(v_last_sent, '-infinity'));
    if v_now - v_since >= interval '3 hours' and coalesce(v_claude, '-infinity') < v_now - interval '30 minutes' then
      v_reasons := v_reasons || jsonb_build_object('key', 'long_stretch:' || v_open.id,
        'what', 'timer on since ' || startup_clock(v_open.start_at) || ' (' || v_open.project || '), ' ||
                round(extract(epoch from v_now - v_since) / 3600.0, 1) || 'h without a check-in');
    end if;
    -- 3. timer on 2h+ with no Claude Code activity for 2h+ (a hint only: much of his work is outside Claude)
    if v_now - v_open.start_at >= interval '2 hours' and coalesce(v_claude, '-infinity') < v_now - interval '2 hours'
       and not exists(select 1 from startup_checkins where ('claude_idle:' || v_open.id) = any(reasons)) then
      v_reasons := v_reasons || jsonb_build_object('key', 'claude_idle:' || v_open.id,
        'what', 'timer on since ' || startup_clock(v_open.start_at) || ' but no Claude Code activity since ' ||
                coalesce(startup_clock(v_claude) || case when (v_claude at time zone 'America/New_York')::date <> v_today then ' on an earlier day' else '' end, 'ever') ||
                ' (weak hint: lots of his work happens outside Claude)');
    end if;
    -- 6. timer still on late at night
    if (v_time >= '23:00' or v_time < '01:00') and v_now - v_open.start_at >= interval '30 minutes'
       and not exists(select 1 from startup_checkins where sent and ('late_timer:' || v_open.id) = any(reasons)) then
      v_reasons := v_reasons || jsonb_build_object('key', 'late_timer:' || v_open.id,
        'what', 'it''s late and the timer is still on since ' || startup_clock(v_open.start_at) || ' (' || v_open.project || ')');
    end if;
  end if;

  -- 4. a weekday, past his usual start (+45 min), nothing logged yet
  select make_time(0, 0, 0) + percentile_cont(0.5) within group (order by extract(epoch from f)) * interval '1 second'
    into v_usual
    from (select min((start_at at time zone 'America/New_York')::time) f
            from startup_sessions
           where stop_at - start_at >= interval '10 minutes'
             and start_at > v_now - interval '21 days' and start_at < v_today::timestamp at time zone 'America/New_York'
             and extract(isodow from start_at at time zone 'America/New_York') <= 5
           group by (start_at at time zone 'America/New_York')::date) d
   where f between '05:00' and '13:00'
  having count(*) >= 3;
  if v_weekday and not v_off and v_open.id is null and v_today_min < 1 and v_usual is not null
     and v_time > v_usual + interval '45 minutes' and v_time < '15:00'
     and not exists(select 1 from startup_checkins where sent and ('no_start:' || v_today) = any(reasons)) then
    v_reasons := v_reasons || jsonb_build_object('key', 'no_start:' || v_today,
      'what', 'past his usual start (about ' || startup_clock((v_today + v_usual) at time zone 'America/New_York') || ') and no timer today yet');
  end if;

  -- 5. evening: work logged but not submitted, timer off
  if v_time >= '21:00' and v_today_min >= 10 and v_open.id is null and not v_submitted and not v_off
     and not exists(select 1 from startup_checkins where sent and ('unsubmitted:' || v_today) = any(reasons)) then
    v_reasons := v_reasons || jsonb_build_object('key', 'unsubmitted:' || v_today,
      'what', round(v_today_min / 60.0, 1) || 'h logged today and the day isn''t submitted yet');
  end if;

  -- 7. after midnight: yesterday has work, isn't submitted, timer off and nothing happening for an hour.
  --    The 4-9 AM wrap-up will submit it for him; this is the "still there?" before that.
  if v_time >= '00:30' and v_time < '04:00' and v_open.id is null
     and not exists(select 1 from startup_daily_results where log_date = v_prev and (submitted_at is not null or result = 'Off'))
     and (startup_day_minutes(v_prev) >= 10 or exists(select 1 from startup_proof where log_date = v_prev)
          or exists(select 1 from startup_todos where day = v_prev and done))
     and not exists(select 1 from startup_checkins where sent and ('day_open:' || v_prev) = any(reasons)) then
    select max(created_at) into v_last_user from conversation_messages where role = 'user' and created_at <= v_now;
    select max(stop_at) into v_last_stop from startup_sessions where stop_at <= v_now;
    if greatest(coalesce(v_last_user, '-infinity'), coalesce(v_last_stop, '-infinity'), coalesce(v_claude, '-infinity'))
         <= v_now - interval '60 minutes' then
      v_reasons := v_reasons || jsonb_build_object('key', 'day_open:' || v_prev,
        'what', 'it''s after midnight, ' || to_char(v_prev, 'FMDay Mon FMDD') || ' has ' || round(startup_day_minutes(v_prev) / 60.0, 1) ||
                'h logged and isn''t submitted, the timer is off and nothing has happened for an hour. If he doesn''t say anything, it gets submitted for him automatically at 4 AM (or later if a timer is running)');
    end if;
  end if;

  -- 9. Claude Code activity with no timer running (a build that ran while he was away, or work he forgot to clock):
  --    a stretch that ended 20+ min ago, asked about once. He decides: add it as work time, or it was Claude alone.
  if v_open.id is null then
    for v_stretch in select * from jsonb_array_elements(startup_untimed_stretches(v_now)) loop
      if (v_stretch->>'end_at')::timestamp at time zone 'America/New_York' <= v_now - interval '20 minutes'
         and not exists(select 1 from startup_checkins where sent and ('untimed:' || v_today || ':' || (v_stretch->>'start_at')) = any(reasons)) then
        v_reasons := v_reasons || jsonb_build_object('key', 'untimed:' || v_today || ':' || (v_stretch->>'start_at'),
          'what', 'Claude Code activity on ' || coalesce(v_stretch->>'project', 'a project') || ' from ' || (v_stretch->>'start') || ' to ' ||
                  (v_stretch->>'end') || ' (' || (v_stretch->>'notes') || ' notes) with no timer running then. It may be work he forgot to clock, or Claude running on its own while he was away');
      end if;
    end loop;
  end if;

  -- 8. the automatic wrap-up (4-9 AM) ran: tell him once, after the quiet hours
  select * into v_wrap from startup_wrapups where not reported and created_at > v_now - interval '36 hours' order by id limit 1;
  if v_wrap.id is not null then
    v_reasons := v_reasons || jsonb_build_object('key', 'wrapup_report:' || v_wrap.id,
      'what', 'around ' || startup_clock(v_wrap.created_at) || ' the automatic wrap-up ' ||
              case v_wrap.mode when 'addon' then 'added an add-on to ' when 'retry' then 're-wrote the breakdown of ' else 'submitted ' end ||
              to_char(v_wrap.log_date, 'FMDay Mon FMDD') || ' for him (whole day ' || round(v_wrap.minutes / 60.0, 1) || 'h, result ' ||
              coalesce(v_wrap.result, '?') || '). Tell him; he can reply if anything is off');
  end if;

  if v_deep then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_reasons from jsonb_array_elements(v_reasons) r where r->>'key' like 'day_open:%';
  end if;

  if jsonb_array_length(v_reasons) = 0 then return jsonb_build_object('flag', false, 'why', 'nothing off'); end if;

  return jsonb_build_object('flag', true, 'reasons', v_reasons, 'facts', jsonb_build_object(
    'now', to_char(v_et, 'FMDay Mon FMDD, FMHH12:MI am'),
    'timer', get_timer_status(),
    'last_claude_code_activity', case when v_claude is null then null else jsonb_build_object(
        'at', startup_clock(v_claude), 'day', to_char((v_claude at time zone 'America/New_York')::date, 'Dy Mon FMDD'),
        'minutes_ago', round(extract(epoch from v_now - v_claude) / 60), 'project', v_claude_project) end,
    'untimed_claude_stretches_today', startup_untimed_stretches(v_now),
    'usual_start', startup_clock((v_today + v_usual) at time zone 'America/New_York'),
    'submitted_today', v_submitted,
    'off_today', v_off,
    'schedule_today', coalesce((select jsonb_agg(jsonb_build_object('title', title, 'start', to_char(start_time, 'FMHH12:MIam'),
        'end', to_char(end_time, 'FMHH12:MIam'), 'status', status) order by start_time)
      from schedule_items where log_date = v_today), '[]'::jsonb),
    'recent_checkins', coalesce((select jsonb_agg(jsonb_build_object('at', startup_clock(created_at), 'text', text) order by created_at)
      from (select * from startup_checkins where sent and created_at > v_now - interval '12 hours' order by created_at desc limit 3) c), '[]'::jsonb),
    'recent_chat', coalesce((select jsonb_agg(jsonb_build_object('who', case when role = 'user' then 'Mark' else 'bot' end,
        'at', startup_clock(created_at), 'text', left(content, 300)) order by created_at)
      from (select * from conversation_messages where created_at > v_now - interval '4 hours' and created_at <= v_now
            order by created_at desc limit 6) m), '[]'::jsonb)));
end;
$$;

-- Records Haiku's decision (sent or quiet) so the watcher doesn't repeat itself; a sent one also goes into
-- the bot's conversation memory, so when Mark replies the bot knows what it asked.
create or replace function log_timer_checkin(p_send text, p_text text, p_reasons jsonb, p_facts jsonb default null, p_chat_id text default null)
returns jsonb language plpgsql as $$
declare v_text text := nullif(nullif(trim(coalesce(p_text, '')), ''), 'null');
declare v_send boolean := lower(trim(coalesce(p_send, ''))) in ('true', 'yes', '1') and v_text is not null;
declare v_chat bigint := nullif(regexp_replace(coalesce(p_chat_id, ''), '[^0-9-]', '', 'g'), '')::bigint;
declare v_keys text[];
declare v_id bigint;
begin
  select coalesce(array_agg(coalesce(r->>'key', r #>> '{}')), '{}') into v_keys
    from jsonb_array_elements(case when jsonb_typeof(p_reasons) = 'array' then p_reasons else '[]'::jsonb end) r;
  insert into startup_checkins (sent, reasons, text, facts) values (v_send, v_keys, v_text, p_facts) returning id into v_id;
  if v_send then update startup_wrapups set reported = true where ('wrapup_report:' || id) = any(v_keys); end if;
  if v_send and v_chat is not null then
    insert into conversation_messages (chat_id, role, content) values (v_chat, 'assistant', v_text);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'sent', v_send);
end;
$$;

-- The bot's normal replies also see the timer (running session, today's sessions with ids), so a fix
-- like "I left at 3:30, back now" takes one or two tool calls, never a lookup first.
create or replace function get_chat_context(p_chat_id bigint)
returns jsonb language sql as $$
  select jsonb_build_object(
    'items', get_recent_conversation(p_chat_id, 20)->'items',
    'lessons', coalesce((select jsonb_agg(l.lesson || case when l.example is not null then ' (e.g. "' || l.example || '")' else '' end order by l.decided_at desc)
                         from (select * from bot_lessons where status = 'approved' order by decided_at desc limit 30) l), '[]'::jsonb),
    'timer', get_timer_status(),
    'untimed', startup_untimed_stretches(now())
  );
$$;

revoke execute on function startup_untimed_stretches(timestamptz) from public, anon, authenticated;
grant execute on function startup_untimed_stretches(timestamptz) to service_role;
revoke execute on function get_timer_watch(text) from public, anon, authenticated;
revoke execute on function log_timer_checkin(text, text, jsonb, jsonb, text) from public, anon, authenticated;
revoke execute on function get_chat_context(bigint) from public, anon, authenticated;
grant execute on function get_timer_watch(text) to service_role;
grant execute on function log_timer_checkin(text, text, jsonb, jsonb, text) to service_role;
grant execute on function get_chat_context(bigint) to service_role;

commit;
