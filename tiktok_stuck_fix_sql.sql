-- Stops TikTok nudges from running on after the app was closed.
-- Cause: the duplicate filter dropped a real close that came within 5 seconds of
-- the previous one, and the leftover open session kept nudging.
-- Only the newest session can be nudged or closed now. Older sessions with no
-- close are left alone (daily totals already count them as 20 minutes at most).

create or replace function public.log_tiktok_close()
 returns jsonb
 language plpgsql
as $function$
declare
  v_latest record;
  v_last_close timestamptz;
begin
  select * into v_latest from tiktok_sessions order by open_at desc, id desc limit 1;
  select max(close_at) into v_last_close from tiktok_sessions;

  -- A second close for the same visit: nothing was opened since the last close.
  if v_last_close is not null
     and abs(extract(epoch from (now() - v_last_close))) < 5
     and not (v_latest.close_at is null and v_latest.open_at > v_last_close) then
    return jsonb_build_object('ok', true, 'note', 'duplicate ignored');
  end if;

  if v_latest.id is null or v_latest.close_at is not null then
    return jsonb_build_object('ok', false, 'note', 'no pending open session to close');
  end if;

  update tiktok_sessions set close_at = now() where id = v_latest.id;
  return jsonb_build_object('ok', true, 'id', v_latest.id);
end;
$function$;

create or replace function public.get_tiktok_open_session_elapsed()
 returns jsonb
 language plpgsql
as $function$
declare
  v_session record;
  v_elapsed numeric;
  v_next_threshold int;
begin
  select * into v_session from tiktok_sessions order by open_at desc, id desc limit 1;
  if v_session.id is null or v_session.close_at is not null then
    return jsonb_build_object('due', false);
  end if;

  v_elapsed := extract(epoch from (now() - v_session.open_at)) / 60.0;
  v_next_threshold := v_session.last_notified_minutes + 5;

  if v_elapsed >= v_next_threshold then
    update tiktok_sessions set last_notified_minutes = v_next_threshold where id = v_session.id;
    return jsonb_build_object('due', true, 'minutes', v_next_threshold);
  end if;

  return jsonb_build_object('due', false);
end;
$function$;
