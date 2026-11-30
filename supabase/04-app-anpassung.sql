-- Trainingsplan-App · Anpassung an die App (einmal im SQL Editor ausführen)
-- Die App speichert pro Plan/Antrag ein Datenpaket (data). Wer was darf, bleibt wie gehabt.

-- Pläne: alles außer Status in einem Paket
alter table public.plans drop column if exists days, drop column if exists changes,
  drop column if exists version, drop column if exists needs_resend, drop column if exists sent_at;
alter table public.plans add column if not exists data jsonb not null default '{}'::jsonb;

alter table public.comments add column if not exists data jsonb not null default '{}'::jsonb;
alter table public.leaves   add column if not exists data jsonb not null default '{}'::jsonb;
alter table public.members  add column if not exists extra jsonb not null default '{}'::jsonb;
alter table public.rooms    add column if not exists to_date date;

-- Sportler: „passt“, „Kommentar“ und „Änderungen gesehen“ an ihrem eigenen Plan
drop function if exists public.athlete_set_status(uuid, text);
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
revoke execute on function public.athlete_plan_update(uuid, text, text, boolean) from anon, public;
grant  execute on function public.athlete_plan_update(uuid, text, text, boolean) to authenticated;

-- Letzte Aktivität (sieht nur der Trainer)
create table if not exists public.feed (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid references public.members(id) on delete set null,
  t          text,
  txt        text not null,
  created_at timestamptz not null default now()
);
alter table public.feed enable row level security;
create policy "Trainer liest Aktivität" on public.feed for select using (is_trainer());
create policy "Mitglieder melden Aktivität" on public.feed for insert with check (member_id = my_member_id());
create policy "Trainer räumt Aktivität auf" on public.feed for delete using (is_trainer());
grant select, insert, delete on public.feed to authenticated;

-- Trainer darf Zimmer-PDFs auch ersetzen
create policy "Zimmer-PDF ersetzen" on storage.objects for update
  using (bucket_id = 'zimmer' and public.is_trainer());

-- Startwerte im Format der App
update public.settings set value = '{"m":["DRB-Lehrgang","Heimbereich","Vereinstraining","Urlaub","Training","Lauf","Kraft","Regeneration","Krank","Verletzt","Wettkampf"],"o":["Heidelberg","Heimbereich","Vereinstraining","Bruchsal"]}'
  where key = 'cats';
update public.settings set value = '{"day":25,"prev":false,"v2":true}' where key = 'deadline';
insert into public.settings (key, value) values
  ('einheit',  '"Sportfördergruppe BW Bruchsal"'),
  ('standort', '"Bruchsal"'),
  ('trainer',  '{"name":"","tel":""}')
on conflict (key) do nothing;
