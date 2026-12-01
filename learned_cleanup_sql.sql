-- One-time fixes for podcast data the old parsing got wrong (Nov 25 - Dec 1).
begin;

-- "6.93 coffee" re-ran the earlier "+38m Dan Carlin part3": drop the second +38.
delete from learned_log where id = 5 and item_id = 3 and delta = 38;

-- Part 3 was marked finished at 126 of 251. Finishing means the whole thing: log the rest on the day Mark said so.
insert into learned_log (item_id, delta, created_at)
select 3, 251 - 88, '2026-11-26 14:11 America/New_York'::timestamptz
where (select current from learned_items where id = 3) = 126;
update learned_items set current = 251, status = 'finished' where id = 3 and current = 126;

-- MFM 886 sat at 51 of 51 but "in progress".
update learned_items set status = 'finished' where id = 2 and current = total;

commit;
