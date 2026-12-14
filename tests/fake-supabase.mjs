// An in-memory stand-in for the Supabase project, served to the page through
// Playwright's request routing. It answers the Auth endpoints supabase-js uses
// and the database functions in supabase/schema.sql, with the same rules
// (tests/sql.mjs checks those rules against real Postgres).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SUPABASE_URL = JSON.parse(readFileSync(join(root, 'supabase', 'config.json'), 'utf8')).url;

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

export class FakeSupabase {
  constructor({ autoConfirm = true } = {}) {
    this.autoConfirm = autoConfirm;
    this.users = new Map(); // id -> user
    this.tokens = new Map(); // access token -> user id
    this.refresh = new Map(); // refresh token -> user id
    this.workspaces = new Map(); // user id -> { data, revision, updated_at }
    this.offline = false;
    this.calls = [];
    this.lastRecoverEmail = null;
    this.clockOffsetSec = 0; // for tests that move the page's clock
  }

  createUser(email, password = 'password123', { admin = false, confirmed = true, disabled = false } = {}) {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.users.set(id, {
      id, email, password, admin, disabled,
      confirmed_at: confirmed ? now : null,
      created_at: now,
      last_seen_at: null
    });
    return id;
  }

  userByEmail(email) {
    for (const u of this.users.values()) if (u.email === email) return u;
    return null;
  }

  // Another device saves for this person.
  saveFromElsewhere(email, data) {
    const u = this.userByEmail(email);
    const cur = this.workspaces.get(u.id);
    this.workspaces.set(u.id, { data, revision: (cur ? cur.revision : 0) + 1, updated_at: new Date().toISOString() });
  }

  publicUser(u) {
    return {
      id: u.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: u.email,
      email_confirmed_at: u.confirmed_at,
      confirmed_at: u.confirmed_at,
      created_at: u.created_at,
      updated_at: u.created_at,
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      identities: []
    };
  }

  session(u) {
    const exp = Math.floor(Date.now() / 1000) + this.clockOffsetSec + 3600;
    const access = b64url({ alg: 'HS256', typ: 'JWT' }) + '.' +
      b64url({ sub: u.id, email: u.email, role: 'authenticated', aud: 'authenticated', exp, session_id: randomUUID() }) + '.sig';
    const refresh = randomUUID();
    this.tokens.set(access, u.id);
    this.refresh.set(refresh, u.id);
    return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: refresh, user: this.publicUser(u) };
  }

  // A recovery link as Supabase would redirect to it.
  recoveryHash(email) {
    const s = this.session(this.userByEmail(email));
    return `#access_token=${s.access_token}&expires_at=${s.expires_at}&expires_in=3600&refresh_token=${s.refresh_token}&token_type=bearer&type=recovery`;
  }

  async install(ctx) {
    await ctx.route(SUPABASE_URL + '/**', (route) => this.handle(route));
  }

  async handle(route) {
    const req = route.request();
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-expose-headers': '*'
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (this.offline) return route.abort('internetdisconnected');
    const url = new URL(req.url());
    let body = {};
    try {
      body = req.postData() ? JSON.parse(req.postData()) : {};
    } catch {
      body = {};
    }
    const auth = (req.headers()['authorization'] || '').replace(/^Bearer /, '');
    const uid = this.tokens.get(auth) || null;
    this.calls.push(req.method() + ' ' + url.pathname);
    const reply = (status, json) => route.fulfill({
      status,
      headers: { ...cors, 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
      body: json === undefined ? '' : JSON.stringify(json)
    });
    const authError = (status, code, message) => reply(status, { code, error_code: code, msg: message, message });

    const p = url.pathname;
    if (p === '/auth/v1/signup' && req.method() === 'POST') {
      if (this.userByEmail(body.email)) return authError(422, 'user_already_exists', 'User already registered');
      if (!body.password || body.password.length < 6) return authError(422, 'weak_password', 'Password should be at least 6 characters.');
      const id = this.createUser(body.email, body.password, { confirmed: this.autoConfirm });
      const u = this.users.get(id);
      return reply(200, this.autoConfirm ? this.session(u) : this.publicUser(u));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const u = this.userByEmail(body.email);
      if (!u || u.password !== body.password) return authError(400, 'invalid_credentials', 'Invalid login credentials');
      if (!u.confirmed_at) return authError(400, 'email_not_confirmed', 'Email not confirmed');
      return reply(200, this.session(u));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const id = this.refresh.get(body.refresh_token);
      if (!id || !this.users.has(id)) return authError(400, 'refresh_token_not_found', 'Invalid Refresh Token');
      return reply(200, this.session(this.users.get(id)));
    }
    if (p === '/auth/v1/user' && req.method() === 'GET') {
      if (!uid || !this.users.has(uid)) return authError(403, 'bad_jwt', 'invalid JWT');
      return reply(200, this.publicUser(this.users.get(uid)));
    }
    if (p === '/auth/v1/user' && req.method() === 'PUT') {
      if (!uid || !this.users.has(uid)) return authError(403, 'bad_jwt', 'invalid JWT');
      const u = this.users.get(uid);
      if (body.password) {
        if (body.password === u.password) return authError(422, 'same_password', 'New password should be different from the old password.');
        u.password = body.password;
      }
      return reply(200, this.publicUser(u));
    }
    if (p === '/auth/v1/logout') {
      this.tokens.delete(auth);
      return route.fulfill({ status: 204, headers: cors });
    }
    if (p === '/auth/v1/recover') {
      this.lastRecoverEmail = body.email;
      return reply(200, {});
    }
    if (p.startsWith('/rest/v1/rpc/')) return this.rpc(p.slice('/rest/v1/rpc/'.length), body, uid, reply);
    return reply(404, { message: 'not found in fake: ' + p });
  }

  rpc(fn, args, uid, reply) {
    const fail = (message, status = 400) => reply(status, { code: 'P0001', message, details: null, hint: null });
    const me = uid ? this.users.get(uid) : null;
    if (!uid) return reply(401, { code: '42501', message: 'permission denied for function ' + fn });
    if (!me) return fail('not_signed_in');
    const requireActive = () => (me.disabled ? 'account_disabled' : null);
    const requireAdmin = () => requireActive() || (me.admin ? null : 'not_admin');

    switch (fn) {
      case 'my_account':
        me.last_seen_at = new Date().toISOString();
        return reply(200, { email: me.email, is_admin: me.admin, disabled: me.disabled });
      case 'load_workspace': {
        const e = requireActive();
        if (e) return fail(e);
        const w = this.workspaces.get(uid);
        return reply(200, w ? { data: w.data, revision: w.revision, updated_at: w.updated_at } : null);
      }
      case 'save_workspace': {
        const e = requireActive();
        if (e) return fail(e);
        if (!args.p_data || typeof args.p_data !== 'object' || Array.isArray(args.p_data)) return fail('invalid_data');
        if (JSON.stringify(args.p_data).length > 5 * 1024 * 1024) return fail('too_large');
        const cur = this.workspaces.get(uid);
        const base = Number(args.p_base_revision) || 0;
        if ((base === 0 && cur) || (base !== 0 && (!cur || cur.revision !== base))) return fail('revision_conflict');
        const next = { data: args.p_data, revision: base + 1, updated_at: new Date().toISOString() };
        this.workspaces.set(uid, next);
        return reply(200, { revision: next.revision, updated_at: next.updated_at });
      }
      case 'delete_my_account':
        this.workspaces.delete(uid);
        this.users.delete(uid);
        return reply(200, null);
      case 'admin_list_users': {
        const e = requireAdmin();
        if (e) return fail(e);
        const list = [...this.users.values()]
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map((u) => ({ id: u.id, email: u.email, created_at: u.created_at, last_seen_at: u.last_seen_at, email_confirmed: Boolean(u.confirmed_at), is_admin: u.admin, disabled: u.disabled }));
        return reply(200, list);
      }
      case 'admin_set_disabled': {
        const e = requireAdmin();
        if (e) return fail(e);
        if (args.p_user === uid) return fail('cannot_change_self');
        const target = this.users.get(args.p_user);
        if (!target || target.admin) return fail('not_allowed');
        target.disabled = Boolean(args.p_disabled);
        return reply(200, { id: target.id, disabled: target.disabled });
      }
      default:
        return reply(404, { code: 'PGRST202', message: 'Could not find the function ' + fn });
    }
  }
}
