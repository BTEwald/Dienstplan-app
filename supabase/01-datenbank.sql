-- Trainingsplan-App · Datenbank-Aufbau
-- Einmal komplett im Supabase SQL Editor ausführen (Run).
-- Regeln: Nur eingetragene E-Mails können sich anmelden.
--         Sportler sehen nur ihren eigenen Plan, ihren Urlaub und ihr Profil.
--         Der Bundestrainer sieht und ändert alles.

-- ───────── Mitglieder (Trainer, Sportler, Gäste wie Felix) ─────────
create table public.members (
  id            uuid primary key default gen_random_uuid(),
  email         text unique,                      -- Login-Adresse, vom Trainer eingetragen
  user_id       uuid unique references auth.users(id) on delete set null,
  role          text not null check (role in ('trainer','athlete','guest')),
  vorname       text not null,
  name          text not null,
  sport         text default 'Ringen',
  room_member   boolean not null default false,   -- schläft in der Unterkunft (Zimmereinteilung)
  active        boolean not null default true,
  sort          int default 0,
  -- Profil (füllt der Sportler selbst aus)
  dg            text,   -- Dienstgrad
  pk            text,   -- Personenkennziffer
  bwstatus      text,   -- z. B. SAZ 01.01.24-31.12.27
  tel           text,
  profile_saved boolean not null default false,
  created_at    timestamptz not null default now()
);
create unique index members_email_lower on public.members (lower(email));

-- Hilfsfunktionen für die Regeln
create or replace function public.my_member_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from members where user_id = auth.uid() and active limit 1
$$;

create or replace function public.is_trainer() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from members where user_id = auth.uid() and role = 'trainer' and active)
$$;

-- Anmeldung nur für eingetragene E-Mails; beim ersten Login wird das Konto verknüpft
create or replace function public.link_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update members set user_id = new.id
   where lower(email) = lower(new.email) and active and user_id is null;
  if not found then
    raise exception 'Diese E-Mail ist nicht für die Trainingsplan-App freigeschaltet.';
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.link_new_user();

-- Sportler dürfen an sich selbst nur ihr Profil ändern, nicht Rolle, E-Mail usw.
create or replace function public.guard_member_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() ist leer bei Änderungen direkt im Supabase-Dashboard (Admin) → erlaubt
  if auth.uid() is not null and not is_trainer() then
    if new.email is distinct from old.email or new.role is distinct from old.role
       or new.user_id is distinct from old.user_id or new.active is distinct from old.active
       or new.room_member is distinct from old.room_member or new.sort is distinct from old.sort then
      raise exception 'Nur der Bundestrainer darf das ändern.';
    end if;
  end if;
  return new;
end $$;

create trigger members_guard before update on public.members
  for each row execute function public.guard_member_update();

-- Namen aller Mitglieder (ohne PK, Telefon usw.), z. B. für die Zimmereinteilung
create or replace function public.team_names()
returns table (id uuid, vorname text, name text, role text, room_member boolean)
language sql stable security definer set search_path = public as $$
  select id, vorname, name, role, room_member from members
   where active and my_member_id() is not null
   order by sort, name
$$;

-- ───────── Dienstpläne (ein Plan je Sportler und Monat) ─────────
create table public.plans (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null references public.members(id) on delete cascade,
  month        text not null check (month ~ '^\d{4}-\d{2}$'),   -- z. B. 2026-12
  status       text not null default 'entwurf'
               check (status in ('entwurf','pruefung','aenderung','passt','bestaetigt','gesendet')),
  days         jsonb not null default '{}'::jsonb,   -- { "2026-12-01": {vm:{m,o}, nm:{m,o}} }
  changes      jsonb not null default '{}'::jsonb,   -- Änderungen nach dem Senden { datum: {before, ts} }
  version      int not null default 1,
  needs_resend boolean not null default false,
  sent_at      timestamptz,
  updated_at   timestamptz not null default now(),
  unique (member_id, month)
);

-- Sportler setzen nur „passt“ oder „Änderung gewünscht“ an ihrem eigenen Plan
create or replace function public.athlete_set_status(p_plan uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('passt','aenderung') then
    raise exception 'Ungültiger Status';
  end if;
  update plans set status = p_status, updated_at = now()
   where id = p_plan and member_id = my_member_id() and status in ('pruefung','aenderung','passt');
  if not found then raise exception 'Plan nicht gefunden oder nicht in Prüfung'; end if;
end $$;

-- ───────── Kommentare zu einzelnen Tagen ─────────
create table public.comments (
  id         uuid primary key default gen_random_uuid(),
  plan_id    uuid not null references public.plans(id) on delete cascade,
  day        date,
  author_id  uuid not null references public.members(id) on delete cascade,
  text       text not null,
  resolved   boolean not null default false,
  created_at timestamptz not null default now()
);

-- ───────── Urlaubsanträge ─────────
create table public.leaves (
  id          uuid primary key default gen_random_uuid(),
  member_id   uuid not null references public.members(id) on delete cascade,
  type        text not null,             -- Erholungsurlaub, Sonderurlaub, …
  from_date   date not null,
  to_date     date not null check (to_date >= from_date),
  days        int,
  reason      text,
  address     text,                      -- Urlaubsanschrift fürs Formular
  status      text not null default 'beantragt'
              check (status in ('beantragt','genehmigt','abgelehnt','weitergeleitet')),
  trainer_note text,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);

-- ───────── Zimmereinteilung (eine PDF je Woche) ─────────
create table public.rooms (
  id          uuid primary key default gen_random_uuid(),
  week_start  date not null,             -- Montag der Woche
  title       text,
  file_path   text not null,             -- Pfad im Speicher „zimmer“
  uploaded_at timestamptz not null default now()
);

-- ───────── Einstellungen (Kategorien, Vorlagen, Frist) ─────────
create table public.settings (
  key   text primary key,
  value jsonb not null
);

-- ───────── Zugriffsregeln (Row Level Security) ─────────
alter table public.members  enable row level security;
alter table public.plans    enable row level security;
alter table public.comments enable row level security;
alter table public.leaves   enable row level security;
alter table public.rooms    enable row level security;
alter table public.settings enable row level security;

-- Mitglieder
create policy "eigenes Profil oder Trainer" on public.members for select
  using (user_id = auth.uid() or is_trainer());
create policy "eigenes Profil ändern" on public.members for update
  using (user_id = auth.uid() or is_trainer());
create policy "Trainer legt an" on public.members for insert with check (is_trainer());
create policy "Trainer löscht" on public.members for delete using (is_trainer());

-- Pläne
create policy "eigener Plan oder Trainer" on public.plans for select
  using (member_id = my_member_id() or is_trainer());
create policy "Trainer schreibt Pläne" on public.plans for all
  using (is_trainer()) with check (is_trainer());

-- Kommentare
create policy "Kommentare lesen" on public.comments for select
  using (is_trainer() or exists (select 1 from plans p where p.id = plan_id and p.member_id = my_member_id()));
create policy "Kommentar schreiben" on public.comments for insert
  with check (author_id = my_member_id()
              and (is_trainer() or exists (select 1 from plans p where p.id = plan_id and p.member_id = my_member_id())));
create policy "Trainer erledigt Kommentare" on public.comments for update using (is_trainer());
create policy "eigenen Kommentar löschen" on public.comments for delete
  using (author_id = my_member_id() or is_trainer());

-- Urlaub
create policy "eigener Urlaub oder Trainer" on public.leaves for select
  using (member_id = my_member_id() or is_trainer());
create policy "Urlaub beantragen" on public.leaves for insert
  with check (member_id = my_member_id() and status = 'beantragt');
create policy "Trainer entscheidet" on public.leaves for update using (is_trainer());
create policy "offenen Antrag zurückziehen" on public.leaves for delete
  using (is_trainer() or (member_id = my_member_id() and status = 'beantragt'));

-- Zimmer: alle angemeldeten Mitglieder sehen, nur Trainer lädt hoch
create policy "Zimmer sehen" on public.rooms for select using (my_member_id() is not null);
create policy "Trainer verwaltet Zimmer" on public.rooms for all
  using (is_trainer()) with check (is_trainer());

-- Einstellungen: alle lesen, nur Trainer ändert
create policy "Einstellungen lesen" on public.settings for select using (my_member_id() is not null);
create policy "Trainer ändert Einstellungen" on public.settings for all
  using (is_trainer()) with check (is_trainer());

-- ───────── Speicher für die Zimmer-PDFs ─────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('zimmer', 'zimmer', false, 10485760, array['application/pdf']);

create policy "Zimmer-PDF lesen" on storage.objects for select
  using (bucket_id = 'zimmer' and public.my_member_id() is not null);
create policy "Zimmer-PDF hochladen" on storage.objects for insert
  with check (bucket_id = 'zimmer' and public.is_trainer());
create policy "Zimmer-PDF löschen" on storage.objects for delete
  using (bucket_id = 'zimmer' and public.is_trainer());

-- ───────── Startdaten ─────────
-- Personen trägt der Bundestrainer selbst ein (Table Editor → members), mit E-Mail.
-- Die Startdaten mit Namen liegen bewusst NICHT in diesem öffentlichen Projekt.
insert into public.settings (key, value) values
  ('cats', '{"m":["DRB-Lehrgang","Heimbereich","Vereinstraining","Urlaub","Training","Lauf","Kraft","Regeneration","Krank","Verletzt","Wettkampf"],"o":["Heidelberg","Heimbereich","Vereinstraining","Bruchsal"]}'),
  ('deadline', '{"day":25,"prev":false,"v2":true}'),
  ('templates', '[]');
