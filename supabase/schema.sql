-- =============================================================================
-- PulseFin EGP — accounts, per-user cloud data and a minimal admin panel.
--
-- Run this whole file once in Supabase: Dashboard → SQL Editor → New query →
-- paste → Run. Running it again is safe (it only creates what is missing and
-- replaces the functions).
--
-- Security model
--   * The two tables have row level security switched on and NO policies, and
--     the API roles have no table privileges: nothing can read or write them
--     directly through the public API, whatever key is used.
--   * The app only talks to the functions below. Each one works out who is
--     calling from the sign-in token (auth.uid()) and only touches that
--     person's own rows.
--   * Admins can list accounts (email, dates, status) and switch accounts on
--     or off. No function lets an admin read anyone's financial data.
--   * A switched-off ("disabled") account can still sign in, but every data
--     function refuses it, so it cannot load or save anything.
--   * Shared budgets: up to 6 people (the owner plus invited members) see and
--     edit one budget. Only members can load or save it; only the owner can
--     invite, remove members, rename or delete it. An invitation is matched to
--     the invited email address, and only that person can accept it.
--
-- After running it, make yourself the admin (sign up in the app first):
--   update public.profiles set is_admin = true where email = 'you@example.com';
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null default '',
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  is_admin     boolean not null default false,
  disabled     boolean not null default false
);

-- One row per person: the whole budget as one JSON document. "revision" goes
-- up by one on every save, so two devices can never silently overwrite each
-- other (a save names the revision it was based on).
create table if not exists public.workspaces (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null,
  revision   bigint not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.profiles   enable row level security;
alter table public.workspaces enable row level security;
revoke all on table public.profiles, public.workspaces from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- A profile row for every account
-- ---------------------------------------------------------------------------
create or replace function public.pf_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, coalesce(new.email, ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

create or replace function public.pf_handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = coalesce(new.email, '') where id = new.id;
  return new;
end;
$$;

drop trigger if exists pf_on_auth_user_created on auth.users;
create trigger pf_on_auth_user_created
  after insert on auth.users
  for each row execute function public.pf_handle_new_user();

drop trigger if exists pf_on_auth_user_email_changed on auth.users;
create trigger pf_on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.pf_handle_user_email_change();

-- Accounts created before this file was run.
insert into public.profiles (id, email)
select u.id, coalesce(u.email, '') from auth.users u
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Internal checks (not callable through the API)
-- ---------------------------------------------------------------------------
-- The caller's id, or an error if they are not signed in or are switched off.
create or replace function public.pf_active_uid()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  is_off boolean;
begin
  if uid is null then
    raise exception 'not_signed_in';
  end if;
  select p.disabled into is_off from public.profiles p where p.id = uid;
  if coalesce(is_off, false) then
    raise exception 'account_disabled';
  end if;
  return uid;
end;
$$;

create or replace function public.pf_admin_uid()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  if not exists (select 1 from public.profiles p where p.id = uid and p.is_admin) then
    raise exception 'not_admin';
  end if;
  return uid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------------------
-- Who am I? Also records when the account was last used (at most every 5 min).
create or replace function public.my_account()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  result jsonb;
begin
  if uid is null then
    raise exception 'not_signed_in';
  end if;
  insert into public.profiles (id, email)
  select u.id, coalesce(u.email, '') from auth.users u where u.id = uid
  on conflict (id) do nothing;
  update public.profiles p
     set last_seen_at = now()
   where p.id = uid
     and (p.last_seen_at is null or p.last_seen_at < now() - interval '5 minutes');
  select jsonb_build_object('email', p.email, 'is_admin', p.is_admin, 'disabled', p.disabled)
    into result
    from public.profiles p
   where p.id = uid;
  if result is null then
    -- The sign-in token belongs to an account that no longer exists.
    raise exception 'not_signed_in';
  end if;
  return result;
end;
$$;

-- The caller's saved budget, or null if they have never saved.
create or replace function public.load_workspace()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  return (
    select jsonb_build_object('data', w.data, 'revision', w.revision, 'updated_at', w.updated_at)
      from public.workspaces w
     where w.user_id = uid
  );
end;
$$;

-- Saves the caller's budget. p_base_revision is the revision the app last
-- loaded or saved (0 for the first save). If the stored revision is different,
-- another device saved in between: nothing is written and the app is told
-- "revision_conflict" so it can ask the person which copy to keep.
create or replace function public.save_workspace(p_data jsonb, p_base_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
  new_revision bigint;
  new_updated_at timestamptz;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'invalid_data';
  end if;
  if pg_column_size(p_data) > 5 * 1024 * 1024 then
    raise exception 'too_large';
  end if;

  if coalesce(p_base_revision, 0) = 0 then
    insert into public.workspaces (user_id, data)
    values (uid, p_data)
    on conflict (user_id) do nothing
    returning revision, updated_at into new_revision, new_updated_at;
  else
    update public.workspaces w
       set data = p_data,
           revision = w.revision + 1,
           updated_at = now()
     where w.user_id = uid
       and w.revision = p_base_revision
    returning w.revision, w.updated_at into new_revision, new_updated_at;
  end if;

  if new_revision is null then
    raise exception 'revision_conflict';
  end if;
  return jsonb_build_object('revision', new_revision, 'updated_at', new_updated_at);
end;
$$;

-- Deletes the caller's account and all of its data, permanently.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not_signed_in';
  end if;
  delete from public.workspaces where user_id = uid;
  -- Shared budgets this person owns are deleted for every member.
  delete from public.shared_budgets where owner_id = uid;
  delete from auth.users where id = uid; -- the profile and memberships go with it (cascade)
end;
$$;

-- Admin: every account, newest first. Email and dates only, never budget data.
create or replace function public.admin_list_users()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.pf_admin_uid();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'email', p.email,
             'created_at', p.created_at,
             'last_seen_at', p.last_seen_at,
             'email_confirmed', u.email_confirmed_at is not null,
             'is_admin', p.is_admin,
             'disabled', p.disabled
           ) order by p.created_at desc)
      from public.profiles p
      left join auth.users u on u.id = p.id
  ), '[]'::jsonb);
end;
$$;

-- Admin: switch an account off (p_disabled = true) or back on. Admins cannot
-- switch off themselves or another admin.
create or replace function public.admin_set_disabled(p_user uuid, p_disabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  admin_id uuid := public.pf_admin_uid();
  changed public.profiles%rowtype;
begin
  if p_user is null or p_disabled is null then
    raise exception 'invalid_data';
  end if;
  if p_user = admin_id then
    raise exception 'cannot_change_self';
  end if;
  update public.profiles p
     set disabled = p_disabled
   where p.id = p_user
     and not p.is_admin
  returning * into changed;
  if changed.id is null then
    raise exception 'not_allowed';
  end if;
  return jsonb_build_object('id', changed.id, 'disabled', changed.disabled);
end;
$$;

-- ---------------------------------------------------------------------------
-- Shared budgets
-- ---------------------------------------------------------------------------
create table if not exists public.shared_budgets (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 60),
  owner_id   uuid not null references auth.users (id) on delete cascade,
  data       jsonb not null,
  revision   bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The owner is a member too.
create table if not exists public.shared_members (
  budget_id uuid not null references public.shared_budgets (id) on delete cascade,
  user_id   uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (budget_id, user_id)
);
create index if not exists shared_members_user_idx on public.shared_members (user_id);

create table if not exists public.shared_invites (
  id         uuid primary key default gen_random_uuid(),
  budget_id  uuid not null references public.shared_budgets (id) on delete cascade,
  email      text not null,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (budget_id, email)
);
create index if not exists shared_invites_email_idx on public.shared_invites (email);

alter table public.shared_budgets enable row level security;
alter table public.shared_members enable row level security;
alter table public.shared_invites enable row level security;
revoke all on table public.shared_budgets, public.shared_members, public.shared_invites from public, anon, authenticated;

-- The caller's id if they are a member of the budget, otherwise an error.
create or replace function public.pf_member_uid(p_budget uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  if not exists (select 1 from public.shared_members m where m.budget_id = p_budget and m.user_id = uid) then
    raise exception 'not_member';
  end if;
  return uid;
end;
$$;

-- The caller's id if they own the budget, otherwise an error.
create or replace function public.pf_owner_uid(p_budget uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  if not exists (select 1 from public.shared_budgets b where b.id = p_budget and b.owner_id = uid) then
    raise exception 'not_owner';
  end if;
  return uid;
end;
$$;

create or replace function public.pf_check_budget_data(p_data jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'invalid_data';
  end if;
  if pg_column_size(p_data) > 5 * 1024 * 1024 then
    raise exception 'too_large';
  end if;
end;
$$;

create or replace function public.pf_clean_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  n text := btrim(coalesce(p_name, ''));
begin
  if char_length(n) < 1 or char_length(n) > 60 then
    raise exception 'invalid_name';
  end if;
  return n;
end;
$$;

-- The shared budgets the caller belongs to, with their members. The owner
-- also sees the invitations still waiting for an answer.
create or replace function public.list_my_budgets()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', b.id,
             'name', b.name,
             'is_owner', b.owner_id = uid,
             'members', (
               select coalesce(jsonb_agg(jsonb_build_object(
                        'user_id', m.user_id,
                        'email', coalesce(p.email, ''),
                        'is_owner', m.user_id = b.owner_id
                      ) order by m.joined_at), '[]'::jsonb)
                 from public.shared_members m
                 left join public.profiles p on p.id = m.user_id
                where m.budget_id = b.id
             ),
             'invites', case when b.owner_id = uid then (
               select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email) order by i.created_at), '[]'::jsonb)
                 from public.shared_invites i
                where i.budget_id = b.id
             ) else '[]'::jsonb end
           ) order by b.created_at)
      from public.shared_budgets b
      join public.shared_members me on me.budget_id = b.id and me.user_id = uid
  ), '[]'::jsonb);
end;
$$;

-- Invitations sent to the caller's email address.
create or replace function public.my_invites()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
  em text;
begin
  select lower(u.email) into em from auth.users u where u.id = uid;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id,
             'budget_name', b.name,
             'invited_by', coalesce(p.email, '')
           ) order by i.created_at)
      from public.shared_invites i
      join public.shared_budgets b on b.id = i.budget_id
      left join public.profiles p on p.id = i.invited_by
     where i.email = em
       and not exists (select 1 from public.shared_members m where m.budget_id = i.budget_id and m.user_id = uid)
  ), '[]'::jsonb);
end;
$$;

create or replace function public.create_shared_budget(p_name text, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
  clean_name text := public.pf_clean_name(p_name);
  new_id uuid;
begin
  perform public.pf_check_budget_data(p_data);
  if (select count(*) from public.shared_budgets b where b.owner_id = uid) >= 10 then
    raise exception 'limit_reached';
  end if;
  insert into public.shared_budgets (name, owner_id, data)
  values (clean_name, uid, p_data)
  returning id into new_id;
  insert into public.shared_members (budget_id, user_id) values (new_id, uid);
  return jsonb_build_object('id', new_id, 'revision', 1);
end;
$$;

-- Owner: invite someone by email. Members plus open invitations: at most 6.
create or replace function public.invite_to_budget(p_budget uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_owner_uid(p_budget);
  em text := lower(btrim(coalesce(p_email, '')));
  new_id uuid;
begin
  if em !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(em) > 254 then
    raise exception 'invalid_email';
  end if;
  perform 1 from public.shared_budgets b where b.id = p_budget for update;
  if exists (
    select 1 from public.shared_members m
      join public.profiles p on p.id = m.user_id
     where m.budget_id = p_budget and lower(p.email) = em
  ) then
    raise exception 'already_member';
  end if;
  if (select count(*) from public.shared_members m where m.budget_id = p_budget)
     + (select count(*) from public.shared_invites i where i.budget_id = p_budget) >= 6 then
    raise exception 'budget_full';
  end if;
  insert into public.shared_invites (budget_id, email, invited_by)
  values (p_budget, em, uid)
  on conflict (budget_id, email) do nothing
  returning id into new_id;
  if new_id is null then
    raise exception 'already_invited';
  end if;
  return jsonb_build_object('id', new_id, 'email', em);
end;
$$;

-- Owner: withdraw an invitation.
create or replace function public.cancel_invite(p_invite uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
begin
  delete from public.shared_invites i
   using public.shared_budgets b
   where i.id = p_invite and b.id = i.budget_id and b.owner_id = uid;
  if not found then
    raise exception 'not_allowed';
  end if;
end;
$$;

-- The invited person joins. Only the account with the invited email can.
create or replace function public.accept_invite(p_invite uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
  em text;
  confirmed timestamptz;
  inv public.shared_invites%rowtype;
begin
  select lower(u.email), u.email_confirmed_at into em, confirmed from auth.users u where u.id = uid;
  select * into inv from public.shared_invites i where i.id = p_invite and i.email = em;
  if inv.id is null then
    raise exception 'not_allowed';
  end if;
  if confirmed is null then
    raise exception 'email_not_confirmed';
  end if;
  perform 1 from public.shared_budgets b where b.id = inv.budget_id for update;
  if (select count(*) from public.shared_members m where m.budget_id = inv.budget_id) >= 6 then
    raise exception 'budget_full';
  end if;
  if (select count(*) from public.shared_members m where m.user_id = uid) >= 20 then
    raise exception 'limit_reached';
  end if;
  insert into public.shared_members (budget_id, user_id) values (inv.budget_id, uid)
  on conflict do nothing;
  delete from public.shared_invites i where i.id = inv.id;
  return jsonb_build_object('budget_id', inv.budget_id);
end;
$$;

create or replace function public.decline_invite(p_invite uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_active_uid();
  em text;
begin
  select lower(u.email) into em from auth.users u where u.id = uid;
  delete from public.shared_invites i where i.id = p_invite and i.email = em;
  if not found then
    raise exception 'not_allowed';
  end if;
end;
$$;

-- A member (not the owner) leaves.
create or replace function public.leave_budget(p_budget uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_member_uid(p_budget);
begin
  if exists (select 1 from public.shared_budgets b where b.id = p_budget and b.owner_id = uid) then
    raise exception 'owner_cannot_leave';
  end if;
  delete from public.shared_members m where m.budget_id = p_budget and m.user_id = uid;
end;
$$;

-- Owner: remove a member.
create or replace function public.remove_member(p_budget uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_owner_uid(p_budget);
begin
  if p_user = uid then
    raise exception 'owner_cannot_leave';
  end if;
  delete from public.shared_members m where m.budget_id = p_budget and m.user_id = p_user;
  if not found then
    raise exception 'not_allowed';
  end if;
end;
$$;

create or replace function public.rename_shared_budget(p_budget uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_owner_uid(p_budget);
begin
  update public.shared_budgets b set name = public.pf_clean_name(p_name) where b.id = p_budget;
end;
$$;

-- Owner: delete the shared budget for everyone.
create or replace function public.delete_shared_budget(p_budget uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_owner_uid(p_budget);
begin
  delete from public.shared_budgets b where b.id = p_budget;
end;
$$;

create or replace function public.load_shared_budget(p_budget uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_member_uid(p_budget);
begin
  return (
    select jsonb_build_object('data', b.data, 'revision', b.revision, 'updated_at', b.updated_at, 'name', b.name)
      from public.shared_budgets b
     where b.id = p_budget
  );
end;
$$;

-- Same revision rule as save_workspace.
create or replace function public.save_shared_budget(p_budget uuid, p_data jsonb, p_base_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := public.pf_member_uid(p_budget);
  new_revision bigint;
  new_updated_at timestamptz;
begin
  perform public.pf_check_budget_data(p_data);
  update public.shared_budgets b
     set data = p_data,
         revision = b.revision + 1,
         updated_at = now()
   where b.id = p_budget
     and b.revision = p_base_revision
  returning b.revision, b.updated_at into new_revision, new_updated_at;
  if new_revision is null then
    raise exception 'revision_conflict';
  end if;
  return jsonb_build_object('revision', new_revision, 'updated_at', new_updated_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------
revoke all on function public.pf_handle_new_user()                 from public, anon, authenticated;
revoke all on function public.pf_handle_user_email_change()        from public, anon, authenticated;
revoke all on function public.pf_active_uid()                      from public, anon, authenticated;
revoke all on function public.pf_admin_uid()                       from public, anon, authenticated;
revoke all on function public.my_account()                         from public, anon;
revoke all on function public.load_workspace()                     from public, anon;
revoke all on function public.save_workspace(jsonb, bigint)        from public, anon;
revoke all on function public.delete_my_account()                  from public, anon;
revoke all on function public.admin_list_users()                   from public, anon;
revoke all on function public.admin_set_disabled(uuid, boolean)    from public, anon;

grant execute on function public.my_account()                      to authenticated;
grant execute on function public.load_workspace()                  to authenticated;
grant execute on function public.save_workspace(jsonb, bigint)     to authenticated;
grant execute on function public.delete_my_account()               to authenticated;
grant execute on function public.admin_list_users()                to authenticated;
grant execute on function public.admin_set_disabled(uuid, boolean) to authenticated;

revoke all on function public.pf_member_uid(uuid)                         from public, anon, authenticated;
revoke all on function public.pf_owner_uid(uuid)                          from public, anon, authenticated;
revoke all on function public.pf_check_budget_data(jsonb)                 from public, anon, authenticated;
revoke all on function public.pf_clean_name(text)                         from public, anon, authenticated;
revoke all on function public.list_my_budgets()                           from public, anon;
revoke all on function public.my_invites()                                from public, anon;
revoke all on function public.create_shared_budget(text, jsonb)           from public, anon;
revoke all on function public.invite_to_budget(uuid, text)                from public, anon;
revoke all on function public.cancel_invite(uuid)                         from public, anon;
revoke all on function public.accept_invite(uuid)                         from public, anon;
revoke all on function public.decline_invite(uuid)                        from public, anon;
revoke all on function public.leave_budget(uuid)                          from public, anon;
revoke all on function public.remove_member(uuid, uuid)                   from public, anon;
revoke all on function public.rename_shared_budget(uuid, text)            from public, anon;
revoke all on function public.delete_shared_budget(uuid)                  from public, anon;
revoke all on function public.load_shared_budget(uuid)                    from public, anon;
revoke all on function public.save_shared_budget(uuid, jsonb, bigint)     from public, anon;

grant execute on function public.list_my_budgets()                        to authenticated;
grant execute on function public.my_invites()                             to authenticated;
grant execute on function public.create_shared_budget(text, jsonb)        to authenticated;
grant execute on function public.invite_to_budget(uuid, text)             to authenticated;
grant execute on function public.cancel_invite(uuid)                      to authenticated;
grant execute on function public.accept_invite(uuid)                      to authenticated;
grant execute on function public.decline_invite(uuid)                     to authenticated;
grant execute on function public.leave_budget(uuid)                       to authenticated;
grant execute on function public.remove_member(uuid, uuid)                to authenticated;
grant execute on function public.rename_shared_budget(uuid, text)         to authenticated;
grant execute on function public.delete_shared_budget(uuid)               to authenticated;
grant execute on function public.load_shared_budget(uuid)                 to authenticated;
grant execute on function public.save_shared_budget(uuid, jsonb, bigint)  to authenticated;

-- Ask the API to see the new functions straight away.
notify pgrst, 'reload schema';
