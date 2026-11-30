-- Trainingsplan-App · Umlaute reparieren (einmal im SQL Editor ausführen)
-- Beim Einfügen von 04 wurden ä/ö/ü falsch übernommen. Das hier stellt sie richtig.

update public.settings set value = '"Sportfördergruppe BW Bruchsal"' where key = 'einheit';

create or replace function public.athlete_plan_update(p_member uuid, p_month text, p_status text, p_clear boolean)
returns void language plpgsql security definer set search_path = public as $$
declare cur text;
begin
  if p_member is distinct from my_member_id() then raise exception 'Nicht dein Plan'; end if;
  select status into cur from plans where member_id = p_member and month = p_month;
  if not found then raise exception 'Plan nicht gefunden'; end if;
  if p_status is not null and p_status <> cur then
    if p_status not in ('passt','aenderung') or cur not in ('pruefung','aenderung','passt') then
      raise exception 'Status kann so nicht geändert werden';
    end if;
  end if;
  update plans set
    status = coalesce(p_status, status),
    data = case when p_clear then data || '{"changes":{},"changed":false}'::jsonb
                else data || '{"changed":false}'::jsonb end,
    updated_at = now()
  where member_id = p_member and month = p_month;
end $$;

-- Namen der Zugriffsregeln reparieren
do $$
declare r record; n text;
begin
  for r in select schemaname, tablename, policyname from pg_policies where policyname like '%' || chr(8730) || '%' loop
    n := replace(replace(replace(replace(r.policyname,
           chr(8730) || chr(167), 'ä'), chr(8730) || chr(8706), 'ö'), chr(8730) || chr(186), 'ü'), chr(8730) || chr(252), 'ß');
    execute format('alter policy %I on %I.%I rename to %I', r.policyname, r.schemaname, r.tablename, n);
  end loop;
end $$;

select value as einheit from public.settings where key = 'einheit';
