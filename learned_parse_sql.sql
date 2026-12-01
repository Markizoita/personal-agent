-- Learned: read Mark's numbers in SQL instead of trusting the model's arithmetic.
-- A number is where he is now ("set"); "+20" / mode 'add' adds. "108" on an 87-min episode is 1:08.
begin;

-- Possible minute readings of what Mark typed, most natural first.
-- "1:08" -> {68, 1}   "1h 8m" -> {68}   "108" -> {108, 68}   "45m" -> {45}
create or replace function learned_minute_candidates(p_text text)
returns numeric[] language plpgsql immutable as $$
declare
  t text := lower(trim(coalesce(p_text, '')));
  m text[];
  n numeric;
begin
  t := regexp_replace(t, '^\+\s*', '');
  t := regexp_replace(t, '\s+and\s+', ' ', 'g');
  t := trim(replace(t, ',', ''));
  m := regexp_match(t, '^(\d{1,2}):(\d{2})$');
  if m is not null then
    -- h:mm; "50:00" can also be 50 minutes (mm:ss)
    if m[2] = '00' then return array[m[1]::numeric * 60, m[1]::numeric]; end if;
    return array[m[1]::numeric * 60 + m[2]::numeric];
  end if;
  m := regexp_match(t, '^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*(?:m|mins?|minutes?)?)?$');
  if m is not null then
    return array[round(m[1]::numeric * 60 + coalesce(m[2]::numeric, 0))];
  end if;
  t := trim(regexp_replace(t, '\s*(m|mins?|minutes?)$', ''));
  if t ~ '^\d+(\.\d+)?$' then
    n := t::numeric;
    -- clock time typed without the colon: 108 = 1:08, 127 = 1:27
    if n = trunc(n) and n between 100 and 2359 and mod(n, 100) < 60 then
      return array[n, trunc(n / 100) * 60 + mod(n, 100)];
    end if;
    return array[n];
  end if;
  return null;
end $$;

create or replace function learned_page_candidates(p_text text)
returns numeric[] language plpgsql immutable as $$
declare t text := lower(trim(coalesce(p_text, '')));
begin
  t := trim(regexp_replace(regexp_replace(t, '^\+\s*', ''), '^(p\.?|pages?)\s*', ''));
  if t ~ '^\d+$' then return array[t::numeric]; end if;
  return null;
end $$;

create or replace function learned_fmt(p_minutes numeric, p_type text)
returns text language sql immutable as $$
  select case
    when p_minutes is null then '?'
    when p_type <> 'podcast' then 'p. ' || p_minutes::int
    when p_minutes >= 60 then (trunc(p_minutes / 60))::int || 'h' || lpad((mod(p_minutes, 60))::int::text, 2, '0') || 'm'
    else p_minutes::int || 'm'
  end;
$$;

create or replace function learned_shown(p_current numeric, p_total numeric, p_type text)
returns text language sql immutable as $$
  select learned_fmt(p_current, p_type) || ' of ' ||
         case when p_type = 'podcast' then learned_fmt(p_total, p_type) else coalesce(p_total::int::text, '?') end;
$$;

-- Total length. Drops readings over 10h or below the current position. If one reading equals the
-- existing total, keeps it. Returns {value} or {ask} when two readings are still both plausible.
create or replace function learned_pick_total(p_text text, p_type text, p_existing numeric, p_current numeric)
returns jsonb language plpgsql immutable as $$
declare
  c numeric[] := case when p_type = 'podcast' then learned_minute_candidates(p_text) else learned_page_candidates(p_text) end;
  ok numeric[] := '{}';
  x numeric;
begin
  if c is null then return jsonb_build_object('error', format('couldn''t read "%s" as a length', p_text)); end if;
  foreach x in array c loop
    if x > 0 and (p_type <> 'podcast' or x <= 600) and x >= coalesce(p_current, 0) and not x = any(ok) then
      ok := ok || x;
    end if;
  end loop;
  if cardinality(ok) = 0 then
    return jsonb_build_object('error', format('"%s" is shorter than where you already are (%s)', p_text, learned_fmt(p_current, p_type)));
  end if;
  if p_existing is not null and p_existing = any(ok) then
    return jsonb_build_object('value', p_existing, 'read_as', case when p_existing <> c[1] then learned_fmt(p_existing, p_type) end);
  end if;
  if cardinality(ok) = 1 then
    return jsonb_build_object('value', ok[1], 'read_as', case when ok[1] <> c[1] then learned_fmt(ok[1], p_type) end);
  end if;
  return jsonb_build_object('ask', format('Is the total %s or %s?', learned_fmt(ok[1], p_type), learned_fmt(ok[2], p_type)));
end $$;

-- The old version took a number and trusted the model's add/set choice.
drop function if exists update_learned_progress(bigint, text, numeric, text);

create or replace function update_learned_progress(p_item_id bigint, p_mode text, p_value text, p_takeaway text default null)
returns jsonb language plpgsql as $$
declare
  it learned_items%rowtype;
  v_add boolean := lower(trim(coalesce(p_mode, ''))) = 'add' or trim(coalesce(p_value, '')) like '+%';
  c numeric[];
  x numeric;
  v_pos numeric;
  v_new numeric;
  v_read text;
  v_takeaway text := case when lower(trim(coalesce(p_takeaway, ''))) in ('', 'null', 'none', 'n/a', 'na', 'undefined') then null else trim(p_takeaway) end;
begin
  select * into it from learned_items where id = p_item_id;
  if not found then return jsonb_build_object('saved', false, 'error', 'no item with that id'); end if;

  c := case when it.type = 'podcast' then learned_minute_candidates(p_value) else learned_page_candidates(p_value) end;
  if c is null then
    return jsonb_build_object('saved', false, 'error', format('couldn''t read "%s" as a %s', p_value, case when it.type = 'podcast' then 'time' else 'page' end));
  end if;

  -- first reading that lands inside the item (0..total)
  foreach x in array c loop
    v_pos := case when v_add then it.current + x else x end;
    if v_pos >= 0 and (it.total is null or v_pos <= it.total) then
      v_new := v_pos;
      if x <> c[1] then v_read := format('read %s as %s', trim(p_value), learned_fmt(x, it.type)); end if;
      exit;
    end if;
  end loop;

  if v_new is null then
    return jsonb_build_object('saved', false, 'title', it.title, 'type', it.type, 'total', it.total, 'current', it.current,
      'ask', format('%s would put %s past its total of %s (now at %s). Where are you?',
                    trim(p_value), it.title, learned_fmt(it.total, it.type), learned_fmt(it.current, it.type)));
  end if;

  update learned_items set
    current = v_new,
    status = case when it.total is not null and v_new >= it.total then 'finished'
                  when it.status = 'finished' and v_new < coalesce(it.total, v_new + 1) then 'in_progress'
                  else it.status end,
    takeaway = coalesce(v_takeaway, takeaway),
    updated_at = now()
  where id = p_item_id;
  if v_new <> it.current then
    insert into learned_log (item_id, delta) values (p_item_id, v_new - it.current);
  end if;

  return (select jsonb_build_object('saved', true, 'id', id, 'title', title, 'type', type, 'total', total, 'current', current,
            'status', status, 'shown', learned_shown(current, total, type),
            'change', v_new - it.current, 'read_as', v_read, 'takeaway', takeaway)
          from learned_items where id = p_item_id);
end $$;

create or replace function set_learned_total(p_item_id bigint, p_total text)
returns jsonb language plpgsql as $$
declare
  it learned_items%rowtype;
  r jsonb;
  v_total numeric;
begin
  select * into it from learned_items where id = p_item_id;
  if not found then return jsonb_build_object('saved', false, 'error', 'no item with that id'); end if;
  r := learned_pick_total(p_total, it.type, it.total, it.current);
  if r ? 'error' or r ? 'ask' then return r || jsonb_build_object('saved', false, 'title', it.title); end if;
  v_total := (r->>'value')::numeric;
  update learned_items set total = v_total,
    status = case when it.current >= v_total then 'finished' else status end,
    updated_at = now()
  where id = p_item_id;
  return (select jsonb_build_object('saved', true, 'id', id, 'title', title, 'type', type, 'total', total, 'current', current,
            'status', status, 'shown', learned_shown(current, total, type), 'read_as', r->>'read_as')
          from learned_items where id = p_item_id);
end $$;

create or replace function create_learned_item(p_title text, p_type text, p_total text default null, p_initial text default null)
returns jsonb language plpgsql as $$
declare
  v_type text := case when lower(trim(coalesce(p_type, ''))) = 'book' then 'book' else 'podcast' end;
  v_total_text text := nullif(nullif(nullif(trim(coalesce(p_total, '')), ''), 'null'), 'undefined');
  v_init_text text := nullif(nullif(nullif(trim(coalesce(p_initial, '')), ''), 'null'), 'undefined');
  r jsonb;
  v_total numeric;
  v_id bigint;
  v_existing bigint;
begin
  select id into v_existing from learned_items where lower(title) = lower(trim(p_title)) and status = 'in_progress' limit 1;
  if v_existing is not null then
    return jsonb_build_object('saved', false, 'already_exists', true, 'id', v_existing,
      'error', 'already tracked - update it with update_learned_progress instead');
  end if;
  if v_total_text is not null then
    r := learned_pick_total(v_total_text, v_type, null, 0);
    if r ? 'error' or r ? 'ask' then return r || jsonb_build_object('saved', false); end if;
    v_total := (r->>'value')::numeric;
  end if;

  insert into learned_items (title, type, total, current) values (trim(p_title), v_type, v_total, 0) returning id into v_id;
  if v_init_text is not null then
    return update_learned_progress(v_id, 'set', v_init_text, null) || jsonb_build_object('created', true, 'total_read_as', r->>'read_as');
  end if;
  return (select jsonb_build_object('saved', true, 'created', true, 'id', id, 'title', title, 'type', type, 'total', total, 'current', current,
            'shown', learned_shown(current, total, type), 'total_read_as', r->>'read_as')
          from learned_items where id = v_id);
end $$;

create or replace function finish_learned_item(p_item_id bigint)
returns jsonb language plpgsql as $$
declare it learned_items%rowtype;
begin
  select * into it from learned_items where id = p_item_id;
  if not found then return jsonb_build_object('saved', false, 'error', 'no item with that id'); end if;
  update learned_items set status = 'finished', current = coalesce(total, current), updated_at = now() where id = p_item_id;
  if it.total is not null and it.total <> it.current then
    insert into learned_log (item_id, delta) values (p_item_id, it.total - it.current);
  end if;
  return jsonb_build_object('saved', true, 'id', it.id, 'title', it.title, 'status', 'finished');
end $$;

-- Word match in any order: "887 mfm" finds "MFM Ep 887", "dan carlin part four" still finds Part 4 by best overlap.
create or replace function find_learned_item(p_query text)
returns jsonb language sql as $$
  with words as (
    select w from regexp_split_to_table(lower(regexp_replace(coalesce(p_query, ''), '[#.,:/-]', ' ', 'g')), '\s+') w
    where w <> '' and w not in ('ep', 'episode', 'part', 'pt', 'the', 'a', 'of', 'for', 'podcast', 'book')
  ),
  scored as (
    select i.*, (select count(*) from words where i.title ilike '%' || w || '%') hits,
           (select count(*) from words) n
    from learned_items i
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'title', title, 'type', type, 'total', total, 'current', current, 'status', status,
    'shown', learned_shown(current, total, type)
  ) order by hits desc, (status = 'in_progress') desc, updated_at desc), '[]'::jsonb)
  from scored
  where hits > 0 and hits >= greatest(1, n - 1);
$$;

create or replace function get_bookmarks()
returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'title', title, 'type', type, 'total', total, 'current', current,
    'shown', learned_shown(current, total, type),
    'last_updated_label', case
      when (updated_at at time zone 'America/New_York')::date = (now() at time zone 'America/New_York')::date then 'today'
      when (updated_at at time zone 'America/New_York')::date = ((now() at time zone 'America/New_York')::date - 1) then 'yesterday'
      else ((now() at time zone 'America/New_York')::date - (updated_at at time zone 'America/New_York')::date)::text || ' days ago'
    end
  ) order by updated_at desc), '[]'::jsonb)
  from learned_items
  where status = 'in_progress';
$$;

update learned_items set takeaway = null where lower(trim(coalesce(takeaway, ''))) in ('none', 'null', 'n/a', 'na', 'undefined');

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('learned_minute_candidates', 'learned_page_candidates', 'learned_fmt',
      'learned_pick_total', 'learned_shown', 'update_learned_progress', 'set_learned_total', 'create_learned_item', 'finish_learned_item', 'find_learned_item', 'get_bookmarks')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
