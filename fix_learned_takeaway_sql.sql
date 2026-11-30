-- update_learned_progress only stripped an exact 'null'/blank takeaway, so the agent's literal
-- word "None" (it fills this in when no real takeaway was given) got stored as real text, and
-- once stored it could never be cleared (coalesce(new, old) always keeps the old value). Widen
-- the cleanup to catch "none"/"n/a" case-insensitively, and clear the two rows already affected.
-- Safe to re-run.
begin;

create or replace function update_learned_progress(p_item_id bigint, p_mode text, p_value numeric, p_takeaway text default null)
returns jsonb
language plpgsql
as $$
declare
  v_old numeric;
  v_new numeric;
  v_delta numeric;
  v_clean_takeaway text;
begin
  select current into v_old from learned_items where id = p_item_id;
  v_clean_takeaway := case when lower(trim(coalesce(p_takeaway, ''))) in ('', 'null', 'none', 'n/a', 'na')
                           then null else p_takeaway end;

  if p_mode = 'add' then
    v_delta := p_value;
    v_new := v_old + p_value;
  else
    v_new := p_value;
    v_delta := p_value - v_old;
  end if;

  update learned_items set current = v_new, takeaway = coalesce(v_clean_takeaway, takeaway), updated_at = now()
  where id = p_item_id;
  insert into learned_log (item_id, delta) values (p_item_id, v_delta);

  return (select jsonb_build_object('id', id, 'title', title, 'type', type, 'total', total, 'current', current, 'takeaway', takeaway)
          from learned_items where id = p_item_id);
end;
$$;

update learned_items set takeaway = null where takeaway ilike 'none';

commit;
