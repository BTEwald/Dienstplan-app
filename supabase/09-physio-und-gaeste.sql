-- Trainingsplan-App · Physio-Termine und neue Rollen
-- Einmal im Supabase SQL Editor ausführen (Run).
--   viewer = Greco-Trainer: sieht alles wie der Bundestrainer, darf nichts ändern
--   physio = Physio: sieht nur die Physio-Termine, trägt freie Zeiten ein, bestätigt
--   greco  = Greco-Sportler: sieht nur die Physio-Termine und bucht
-- Personen trägt der Bundestrainer wie gewohnt im Table Editor (members) ein, mit E-Mail und Rolle.

-- ───────── 1. Neue Rollen erlauben ─────────
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.members'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%role%'
  loop
    execute format('alter table public.members drop constraint %I', c);
  end loop;
end $$;
alter table public.members add constraint members_role_check
  check (role in ('trainer', 'athlete', 'guest', 'viewer', 'physio', 'greco'));

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from members where user_id = auth.uid() and active limit 1
$$;
create or replace function public.is_viewer() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() = 'viewer', false)
$$;
create or replace function public.is_physio() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() = 'physio', false)
$$;
grant execute on function public.my_role(), public.is_viewer(), public.is_physio() to authenticated;
revoke execute on function public.my_role(), public.is_viewer(), public.is_physio() from anon, public;

-- ───────── 2. Greco-Trainer: alles sehen, nichts ändern ─────────
-- Zusätzliche Leserechte; alle Schreibrechte bleiben beim Bundestrainer (is_trainer).
drop policy if exists "Gast-Trainer sieht Mitglieder"  on public.members;
drop policy if exists "Gast-Trainer sieht Pläne"       on public.plans;
drop policy if exists "Gast-Trainer sieht Kommentare"  on public.comments;
drop policy if exists "Gast-Trainer sieht Urlaub"      on public.leaves;
drop policy if exists "Gast-Trainer sieht Aktivität"   on public.feed;
create policy "Gast-Trainer sieht Mitglieder" on public.members  for select using (is_viewer());
create policy "Gast-Trainer sieht Pläne"      on public.plans    for select using (is_viewer());
create policy "Gast-Trainer sieht Kommentare" on public.comments for select using (is_viewer());
create policy "Gast-Trainer sieht Urlaub"     on public.leaves   for select using (is_viewer());
create policy "Gast-Trainer sieht Aktivität"  on public.feed     for select using (is_viewer());

-- ───────── 3. Zimmer nur für Trainer, Sportler und Zimmer-Gäste (nicht Physio/Greco) ─────────
drop policy if exists "Zimmer sehen" on public.rooms;
create policy "Zimmer sehen" on public.rooms for select
  using (my_role() in ('trainer', 'viewer', 'athlete', 'guest'));
drop policy if exists "Zimmer-PDF lesen" on storage.objects;
create policy "Zimmer-PDF lesen" on storage.objects for select
  using (bucket_id = 'zimmer' and public.my_role() in ('trainer', 'viewer', 'athlete', 'guest'));

-- ───────── 4. Physio-Termine ─────────
create table if not exists public.physio_slots (
  id         uuid primary key default gen_random_uuid(),
  day        date not null,
  t_from     text not null check (t_from ~ '^\d\d:\d\d$'),
  t_to       text not null check (t_to ~ '^\d\d:\d\d$'),
  place      text,
  member_id  uuid references public.members(id) on delete set null,   -- wer gebucht hat
  status     text not null default 'frei' check (status in ('frei', 'angefragt', 'bestaetigt')),
  booked_at  timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists physio_slots_day on public.physio_slots (day);
alter table public.physio_slots enable row level security;

drop policy if exists "Physio-Termine sehen"     on public.physio_slots;
drop policy if exists "Physio verwaltet Termine" on public.physio_slots;
create policy "Physio-Termine sehen" on public.physio_slots for select
  using (my_role() in ('trainer', 'viewer', 'athlete', 'physio', 'greco'));
create policy "Physio verwaltet Termine" on public.physio_slots for all
  using (is_physio()) with check (is_physio());
grant select, insert, update, delete on public.physio_slots to authenticated;
grant select on public.physio_slots to service_role;

-- Sportler (auch Greco) buchen und sagen ab, nur für sich selbst
create or replace function public.physio_book(p_slot uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := my_member_id(); d date;
begin
  if me is null or my_role() not in ('athlete', 'greco') then
    raise exception 'Nur Sportler können Physio-Termine buchen.';
  end if;
  select day into d from physio_slots where id = p_slot;
  if d is null then raise exception 'Der Termin ist nicht mehr da.'; end if;
  if d < current_date then raise exception 'Der Termin ist schon vorbei.'; end if;
  if exists (select 1 from physio_slots where day = d and member_id = me) then
    raise exception 'Du hast an diesem Tag schon einen Physio-Termin.';
  end if;
  update physio_slots set member_id = me, status = 'angefragt', booked_at = now()
   where id = p_slot and member_id is null;
  if not found then raise exception 'Dieser Termin ist leider schon vergeben.'; end if;
end $$;

create or replace function public.physio_cancel(p_slot uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update physio_slots set member_id = null, status = 'frei', booked_at = null
   where id = p_slot and member_id = my_member_id();
  if not found then raise exception 'Der Termin ist nicht mehr da.'; end if;
end $$;

revoke execute on function public.physio_book(uuid), public.physio_cancel(uuid) from anon, public;
grant  execute on function public.physio_book(uuid), public.physio_cancel(uuid) to authenticated;

-- Kontrolle: sollte die neue Tabelle zeigen
select count(*) as physio_termine from public.physio_slots;
