// Checks supabase/schema.sql in a real Postgres (PGlite), with a small
// stand-in for the parts of Supabase it relies on: the auth.users table,
// auth.uid() and the anon / authenticated roles.
// Run with: node tests/sql.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const schema = readFileSync(join(root, 'supabase', 'schema.sql'), 'utf8');

const db = new PGlite();
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    email_confirmed_at timestamptz
  );
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to anon, authenticated;
  -- Supabase's default: new functions in public are executable by the API roles.
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
`);

// Run twice: the file must be safe to re-run.
await db.exec(schema);
await db.exec(schema);

let failures = 0;
let passes = 0;
function check(cond, msg) {
  if (cond) passes++;
  else {
    failures++;
    console.log('  ✗ ' + msg);
  }
}

async function newUser(email, confirmed = true) {
  const r = await db.query('insert into auth.users (email, email_confirmed_at) values ($1, $2) returning id', [email, confirmed ? new Date() : null]);
  return r.rows[0].id;
}

// Runs one statement as the API would: as role "authenticated" (or "anon")
// with the given user id in the token.
async function as(uid, sql, params = [], role = 'authenticated') {
  await db.exec('begin');
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await db.exec(`set local role ${role}`);
    const r = await db.query(sql, params);
    await db.exec('commit');
    return { rows: r.rows, error: null };
  } catch (err) {
    await db.exec('rollback');
    return { rows: null, error: err.message };
  }
}
const val = (r) => (r.rows ? Object.values(r.rows[0])[0] : undefined);

const alice = await newUser('alice@example.com');
const bob = await newUser('bob@example.com', false);
const admin = await newUser('admin@example.com');
await db.query('update public.profiles set is_admin = true where id = $1', [admin]);

// Profiles are created for new users.
const profCount = (await db.query('select count(*)::int as n from public.profiles')).rows[0].n;
check(profCount === 3, 'a profile is created for every new user');

// No direct table access through the API.
for (const role of ['anon', 'authenticated']) {
  for (const sql of [
    'select * from public.profiles',
    'select * from public.workspaces',
    `update public.profiles set is_admin = true`,
    `insert into public.workspaces (user_id, data) values ('${alice}', '{}')`
  ]) {
    const r = await as(alice, sql, [], role);
    check(Boolean(r.error && /permission denied/.test(r.error)), `${role} must not run: ${sql} (got ${r.error || 'success'})`);
  }
}

// Not signed in: every function refuses.
for (const fn of ['my_account()', 'load_workspace()', 'admin_list_users()']) {
  const anonCall = await as(null, `select public.${fn}`, [], 'anon');
  check(Boolean(anonCall.error && /permission denied/.test(anonCall.error)), `anon cannot call ${fn}`);
  const noUser = await as(null, `select public.${fn}`);
  check(Boolean(noUser.error && /not_signed_in/.test(noUser.error)), `no token: ${fn} says not_signed_in (got ${noUser.error})`);
}
for (const fn of ['pf_active_uid()', 'pf_admin_uid()']) {
  const r = await as(alice, `select public.${fn}`);
  check(Boolean(r.error && /permission denied/.test(r.error)), `internal ${fn} is not callable`);
}

// my_account
let r = await as(alice, 'select public.my_account()');
check(!r.error && val(r).email === 'alice@example.com' && val(r).is_admin === false && val(r).disabled === false, 'my_account returns own profile: ' + JSON.stringify(r));
const seen = (await db.query('select last_seen_at from public.profiles where id = $1', [alice])).rows[0].last_seen_at;
check(seen !== null, 'my_account records last_seen_at');

// Workspace: first load is null, first save creates revision 1.
r = await as(alice, 'select public.load_workspace()');
check(!r.error && val(r) === null, 'no workspace yet');
r = await as(alice, `select public.save_workspace($1::jsonb, 0)`, [JSON.stringify({ transactions: [1] })]);
check(!r.error && val(r).revision === 1, 'first save gives revision 1: ' + JSON.stringify(r));
r = await as(alice, `select public.save_workspace($1::jsonb, 0)`, [JSON.stringify({ transactions: [9] })]);
check(Boolean(r.error && /revision_conflict/.test(r.error)), 'a second "first save" is a conflict');
r = await as(alice, `select public.save_workspace($1::jsonb, 1)`, [JSON.stringify({ transactions: [1, 2] })]);
check(!r.error && val(r).revision === 2, 'save on revision 1 gives 2');
r = await as(alice, `select public.save_workspace($1::jsonb, 1)`, [JSON.stringify({ transactions: ['stale'] })]);
check(Boolean(r.error && /revision_conflict/.test(r.error)), 'save on a stale revision is a conflict');
r = await as(alice, 'select public.load_workspace()');
check(!r.error && val(r).revision === 2 && JSON.stringify(val(r).data.transactions) === '[1,2]', 'load returns the latest save: ' + JSON.stringify(r));
r = await as(alice, `select public.save_workspace('[1,2]'::jsonb, 2)`);
check(Boolean(r.error && /invalid_data/.test(r.error)), 'non-object data is refused');
r = await as(alice, `select public.save_workspace(null, 2)`);
check(Boolean(r.error && /invalid_data/.test(r.error)), 'null data is refused');

// Each person only sees their own data.
r = await as(bob, 'select public.load_workspace()');
check(!r.error && val(r) === null, 'bob does not see alice\'s workspace');
r = await as(bob, `select public.save_workspace($1::jsonb, 0)`, [JSON.stringify({ mine: 'bob' })]);
check(!r.error && val(r).revision === 1, 'bob saves his own');
r = await as(alice, 'select public.load_workspace()');
check(val(r).revision === 2 && !JSON.stringify(val(r).data).includes('bob'), 'bob\'s save did not touch alice');

// Admin functions are refused to normal users.
r = await as(alice, 'select public.admin_list_users()');
check(Boolean(r.error && /not_admin/.test(r.error)), 'non-admin cannot list users');
r = await as(alice, 'select public.admin_set_disabled($1, true)', [bob]);
check(Boolean(r.error && /not_admin/.test(r.error)), 'non-admin cannot disable users');

// Admin: list shows metadata only.
r = await as(admin, 'select public.admin_list_users()');
const list = val(r);
check(!r.error && Array.isArray(list) && list.length === 3, 'admin lists 3 users: ' + JSON.stringify(r).slice(0, 300));
check(list && list.every((u) => Object.keys(u).sort().join(',') === 'created_at,disabled,email,email_confirmed,id,is_admin,last_seen_at'), 'list has only account fields');
check(list && list.find((u) => u.email === 'bob@example.com').email_confirmed === false, 'unconfirmed email shown');
check(!JSON.stringify(list).includes('transactions'), 'no budget data in the admin list');

// Admin: disable / enable.
r = await as(admin, 'select public.admin_set_disabled($1, true)', [admin]);
check(Boolean(r.error && /cannot_change_self/.test(r.error)), 'admin cannot disable self');
const admin2 = await newUser('admin2@example.com');
await db.query('update public.profiles set is_admin = true where id = $1', [admin2]);
r = await as(admin, 'select public.admin_set_disabled($1, true)', [admin2]);
check(Boolean(r.error && /not_allowed/.test(r.error)), 'admin cannot disable another admin');
r = await as(admin, 'select public.admin_set_disabled($1, true)', ['00000000-0000-0000-0000-000000000000']);
check(Boolean(r.error && /not_allowed/.test(r.error)), 'unknown user is not_allowed');
r = await as(admin, 'select public.admin_set_disabled($1, true)', [alice]);
check(!r.error && val(r).disabled === true, 'admin disables alice');

// Disabled: account info still readable (so the app can explain), data is not.
r = await as(alice, 'select public.my_account()');
check(!r.error && val(r).disabled === true, 'disabled user sees disabled=true');
r = await as(alice, 'select public.load_workspace()');
check(Boolean(r.error && /account_disabled/.test(r.error)), 'disabled user cannot load');
r = await as(alice, `select public.save_workspace($1::jsonb, 2)`, [JSON.stringify({ x: 1 })]);
check(Boolean(r.error && /account_disabled/.test(r.error)), 'disabled user cannot save');

r = await as(admin, 'select public.admin_set_disabled($1, false)', [alice]);
check(!r.error && val(r).disabled === false, 'admin re-enables alice');
r = await as(alice, 'select public.load_workspace()');
check(!r.error && val(r).revision === 2, 'alice\'s data is intact after re-enabling');

// A disabled admin loses admin powers too.
await db.query('update public.profiles set disabled = true where id = $1', [admin2]);
r = await as(admin2, 'select public.admin_list_users()');
check(Boolean(r.error && /account_disabled/.test(r.error)), 'disabled admin cannot list users');

// Size limit.
const big = JSON.stringify({ blob: 'x'.repeat(6 * 1024 * 1024) });
r = await as(bob, `select public.save_workspace($1::jsonb, 1)`, [big]);
check(Boolean(r.error && /too_large/.test(r.error)), 'over-size data is refused: ' + (r.error || 'saved'));

// Email change follows into the profile.
await db.query(`update auth.users set email = 'bob2@example.com' where id = $1`, [bob]);
r = await as(bob, 'select public.my_account()');
check(val(r).email === 'bob2@example.com', 'email change is copied to the profile');

// Delete account removes everything.
r = await as(bob, 'select public.delete_my_account()');
check(!r.error, 'bob deletes his account: ' + r.error);
const left = await db.query('select (select count(*) from auth.users where id = $1)::int + (select count(*) from public.profiles where id = $1)::int + (select count(*) from public.workspaces where user_id = $1)::int as n', [bob]);
check(left.rows[0].n === 0, 'nothing of bob is left');
r = await as(bob, 'select public.my_account()');
check(Boolean(r.error && /not_signed_in/.test(r.error)), 'a deleted account\'s token gets not_signed_in');

console.log(`SQL checks: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
