-- Trainingsplan-App · Mitteilungen aufs Handy (einmal im SQL Editor ausführen)

-- Welche Geräte Mitteilungen bekommen (jeder sieht und ändert nur seine eigenen)
create table if not exists public.push_subs (
  id         uuid primary key default gen_random_uuid(),
  member_id  uuid not null references public.members(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  ua         text,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
create policy "eigene Geräte sehen"    on public.push_subs for select using (member_id = my_member_id());
create policy "eigenes Gerät eintragen" on public.push_subs for insert with check (member_id = my_member_id());
create policy "eigenes Gerät ändern"   on public.push_subs for update using (member_id = my_member_id()) with check (member_id = my_member_id());
create policy "eigenes Gerät löschen"  on public.push_subs for delete using (member_id = my_member_id());
grant select, insert, update, delete on public.push_subs to authenticated;

-- Schlüssel zum Versenden: erzeugt die Versand-Funktion selbst; niemand außer ihr kommt dran
create table if not exists public.push_keys (
  id          int primary key default 1 check (id = 1),
  public_key  text not null,
  private_jwk jsonb not null,
  created_at  timestamptz not null default now()
);
alter table public.push_keys enable row level security;
revoke all on public.push_keys from anon, authenticated;

-- Damit dieselbe Mitteilung nicht mehrfach kommt
create table if not exists public.push_log (
  key text primary key,
  at  timestamptz not null default now()
);
alter table public.push_log enable row level security;
revoke all on public.push_log from anon, authenticated;

-- Die Versand-Funktion arbeitet mit der Server-Rolle
grant usage on schema public to service_role;
grant all on public.push_subs, public.push_keys, public.push_log to service_role;
grant select on public.members, public.plans, public.comments, public.leaves, public.rooms to service_role;
