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
  delete from auth.users where id = uid; -- the profile goes with it (cascade)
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
