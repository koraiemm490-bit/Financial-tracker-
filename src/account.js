    // =========================================================================
    // Accounts: sign-in screens, the connection to Supabase and the admin panel.
    // The budget itself is handled by app.js, which uses window.PulseFinAccount.
    //
    // Only the project URL and the publishable (public) key are in this page.
    // What each person may read or change is enforced in the database (see
    // supabase/schema.sql), not here.
    // =========================================================================
    (function () {
      'use strict';

      // Filled in by build.mjs from supabase/config.json (or environment variables).
      const SUPABASE_URL = '__SUPABASE_URL__';
      const SUPABASE_KEY = '__SUPABASE_PUBLISHABLE_KEY__';
      const REQUEST_TIMEOUT_MS = 20000;
      const MIN_PASSWORD = 8;

      // Read the link the person arrived from before the Supabase client
      // consumes it: a password-reset link, or an expired/invalid link.
      const recoveryLink = /(^#|&)type=recovery(&|$)/.test(window.location.hash);
      const linkError = readLinkError();

      function readLinkError() {
        const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const query = new URLSearchParams(window.location.search);
        const code = params.get('error_code') || query.get('error_code') || params.get('error') || query.get('error');
        if (!code) return '';
        // Remove the error from the address bar so a reload starts clean.
        try {
          window.history.replaceState(window.history.state, '', window.location.pathname);
        } catch (err) { /* not important */ }
        if (code === 'otp_expired') return 'انتهت صلاحية الرابط أو استُخدم من قبل. اطلب رابطاً جديداً.';
        return 'تعذر استخدام الرابط. اطلب رابطاً جديداً أو سجّل الدخول.';
      }

      function fetchWithTimeout(input, init) {
        const ctrl = new AbortController();
        const timer = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
        const opts = Object.assign({}, init || {});
        if (opts.signal) {
          if (opts.signal.aborted) ctrl.abort();
          else opts.signal.addEventListener('abort', function () { ctrl.abort(); });
        }
        opts.signal = ctrl.signal;
        return window.fetch(input, opts).finally(function () { clearTimeout(timer); });
      }

      const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL) && SUPABASE_KEY.length > 20;
      let client = null;
      if (configured && window.supabase && typeof window.supabase.createClient === 'function') {
        client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            storageKey: 'pulsefin-auth'
          },
          global: { fetch: fetchWithTimeout }
        });
      }

      function appUrl() {
        return window.location.origin + window.location.pathname;
      }

      // ---------------------------------------------------------------------
      // Database calls. Errors are reduced to a "kind" the app can act on.
      // ---------------------------------------------------------------------
      const KNOWN_ERRORS = [
        ['revision_conflict', 'conflict'],
        ['account_disabled', 'disabled'],
        ['not_signed_in', 'auth'],
        ['too_large', 'too_large'],
        ['not_admin', 'not_admin'],
        ['not_allowed', 'not_allowed'],
        ['cannot_change_self', 'not_allowed'],
        ['invalid_data', 'invalid'],
        ['not_member', 'not_member'],
        ['not_owner', 'not_owner'],
        ['owner_cannot_leave', 'owner_cannot_leave'],
        ['budget_full', 'budget_full'],
        ['already_member', 'already_member'],
        ['already_invited', 'already_invited'],
        ['invalid_email', 'invalid_email'],
        ['invalid_name', 'invalid_name'],
        ['limit_reached', 'limit_reached'],
        ['email_not_confirmed', 'email_not_confirmed']
      ];

      function classify(error, status) {
        const msg = String((error && error.message) || '');
        const code = String((error && error.code) || '');
        // The database has not been updated with this version's supabase/schema.sql.
        if (code === 'PGRST202' || /Could not find the function/i.test(msg)) return 'needs_update';
        for (let i = 0; i < KNOWN_ERRORS.length; i++) {
          if (msg.indexOf(KNOWN_ERRORS[i][0]) !== -1) return KNOWN_ERRORS[i][1];
        }
        if (status === 0 || /Failed to fetch|NetworkError|Load failed|fetch failed|FetchError|AbortError|aborted/i.test(msg)) return 'offline';
        if (status === 401 || status === 403 || /^PGRST30/.test(code) || code === '42501' || /JWT/i.test(msg)) return 'auth';
        if (status === 413) return 'too_large';
        return 'server';
      }

      async function rpc(name, args) {
        if (!client) return { data: null, error: { kind: 'server', message: 'not configured' } };
        try {
          const res = await client.rpc(name, args || {});
          if (res.error) return { data: null, error: { kind: classify(res.error, res.status), message: String(res.error.message || '') } };
          return { data: res.data, error: null };
        } catch (err) {
          return { data: null, error: { kind: classify(err, 0), message: String(err && err.message || err) } };
        }
      }

      // ---------------------------------------------------------------------
      // Screens
      // ---------------------------------------------------------------------
      let hooks = null;
      let currentUser = null;
      let currentAccount = null;
      let entered = false;
      let entering = false;
      let recoveryPending = recoveryLink;
      let currentPanel = '';

      const $ = function (id) { return document.getElementById(id); };
      const PANELS = ['authLoading', 'signInForm', 'signUpForm', 'forgotForm', 'newPasswordForm', 'authInfo'];

      function setAppVisible(visible) {
        document.querySelectorAll('[data-app-shell]').forEach(function (el) {
          el.classList.toggle('hidden', !visible);
        });
        $('authScreen').classList.toggle('hidden', visible);
      }

      function showPanel(name, message, tone) {
        setAppVisible(false);
        currentPanel = name;
        PANELS.forEach(function (id) {
          $(id).classList.toggle('hidden', id !== name);
        });
        setMessage(message || '', tone);
        const panel = $(name);
        const first = panel.querySelector('input:not([type="checkbox"]), button');
        if (first && name !== 'authLoading') first.focus();
      }

      function setMessage(text, tone) {
        const el = $('authMessage');
        el.textContent = text;
        el.className = 'rounded-xl px-4 py-3 text-sm leading-relaxed border ' +
          (tone === 'ok' ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200' : 'bg-rose-500/10 border-rose-500/40 text-rose-200') +
          (text ? '' : ' hidden');
      }

      function showLoading(text) {
        $('authLoadingText').textContent = text || 'جارٍ التحميل…';
        showPanel('authLoading');
      }

      // A message with up to two buttons, e.g. "check your email" or "account disabled".
      function showInfo(opts) {
        $('authInfoTitle').textContent = opts.title || '';
        $('authInfoText').textContent = opts.text || '';
        [['authInfoPrimaryBtn', opts.primary], ['authInfoSecondaryBtn', opts.secondary]].forEach(function (pair) {
          const btn = $(pair[0]);
          const def = pair[1];
          btn.classList.toggle('hidden', !def);
          btn.onclick = def ? def.onClick : null;
          if (def) btn.textContent = def.label;
        });
        showPanel('authInfo');
      }

      function showSignIn(message, tone) {
        showPanel('signInForm', message, tone);
      }

      function setBusy(form, busy) {
        form.querySelectorAll('button, input').forEach(function (el) { el.disabled = busy; });
        form.setAttribute('aria-busy', busy ? 'true' : 'false');
      }

      function authErrorText(error) {
        const code = String((error && error.code) || '');
        const msg = String((error && error.message) || '');
        const status = error && error.status;
        if ((error && error.name === 'AuthRetryableFetchError') || status === 0 || /Failed to fetch|NetworkError|Load failed|fetch failed|AbortError/i.test(msg)) {
          return 'تعذر الاتصال بالخادم. تحقق من اتصالك بالإنترنت وحاول مرة أخرى.';
        }
        const texts = {
          invalid_credentials: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
          email_not_confirmed: 'لم يتم تأكيد بريدك الإلكتروني بعد. افتح رابط التأكيد الذي أرسلناه إليك، ثم سجّل الدخول.',
          user_already_exists: 'هذا البريد مسجل بالفعل. سجّل الدخول، أو استخدم "نسيت كلمة المرور".',
          email_exists: 'هذا البريد مسجل بالفعل. سجّل الدخول، أو استخدم "نسيت كلمة المرور".',
          weak_password: 'كلمة المرور ضعيفة. استخدم ' + MIN_PASSWORD + ' أحرف على الأقل تجمع بين حروف وأرقام.',
          same_password: 'كلمة المرور الجديدة مطابقة للقديمة. اختر كلمة مختلفة.',
          over_email_send_rate_limit: 'أُرسلت رسائل كثيرة إلى هذا البريد. انتظر قليلاً ثم حاول مرة أخرى.',
          over_request_rate_limit: 'محاولات كثيرة في وقت قصير. انتظر دقيقة ثم حاول مرة أخرى.',
          signup_disabled: 'إنشاء حسابات جديدة متوقف حالياً.',
          email_address_invalid: 'عنوان البريد الإلكتروني غير مقبول.',
          email_address_not_authorized: 'لا يمكن إرسال رسائل إلى هذا البريد حالياً. تواصل مع مسؤول التطبيق.',
          user_banned: 'هذا الحساب موقوف.',
          validation_failed: 'تحقق من البريد الإلكتروني وكلمة المرور.'
        };
        if (texts[code]) return texts[code];
        if (status === 429) return texts.over_request_rate_limit;
        if (/Invalid login credentials/i.test(msg)) return texts.invalid_credentials;
        if (/Email not confirmed/i.test(msg)) return texts.email_not_confirmed;
        if (/already registered/i.test(msg)) return texts.user_already_exists;
        return 'تعذر إتمام العملية. حاول مرة أخرى بعد قليل.';
      }

      const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      function wireForms() {
        $('signInForm').addEventListener('submit', async function (evt) {
          evt.preventDefault();
          const form = evt.currentTarget;
          const email = $('signInEmail').value.trim();
          const password = $('signInPassword').value;
          if (!EMAIL_RE.test(email) || !password) {
            setMessage('اكتب بريدك الإلكتروني وكلمة المرور.');
            return;
          }
          setBusy(form, true);
          const res = await client.auth.signInWithPassword({ email: email, password: password });
          setBusy(form, false);
          if (res.error) {
            setMessage(authErrorText(res.error));
            $('signInPassword').focus();
            return;
          }
          $('signInPassword').value = '';
          // The SIGNED_IN event opens the account.
        });

        $('signUpForm').addEventListener('submit', async function (evt) {
          evt.preventDefault();
          const form = evt.currentTarget;
          const email = $('signUpEmail').value.trim();
          const password = $('signUpPassword').value;
          const password2 = $('signUpPassword2').value;
          if (!EMAIL_RE.test(email)) return setMessage('اكتب بريداً إلكترونياً صحيحاً.');
          if (password.length < MIN_PASSWORD) return setMessage('كلمة المرور يجب أن تكون ' + MIN_PASSWORD + ' أحرف على الأقل.');
          if (password !== password2) return setMessage('كلمتا المرور غير متطابقتين.');
          if (!$('signUpConsent').checked) return setMessage('يلزم الموافقة على حفظ بياناتك في حسابك لإنشاء الحساب.');
          setBusy(form, true);
          const res = await client.auth.signUp({ email: email, password: password, options: { emailRedirectTo: appUrl() } });
          setBusy(form, false);
          if (res.error) return setMessage(authErrorText(res.error));
          $('signUpPassword').value = '';
          $('signUpPassword2').value = '';
          if (res.data && res.data.session) return; // signed in straight away (email confirmation off)
          showInfo({
            title: 'تحقق من بريدك الإلكتروني',
            text: 'أرسلنا رسالة إلى ' + email + '. افتح الرابط الموجود فيها لتفعيل حسابك. إن لم تجدها خلال دقائق، فابحث في مجلد الرسائل غير المرغوب فيها.',
            primary: { label: 'العودة لتسجيل الدخول', onClick: function () { showSignIn(); } }
          });
        });

        $('forgotForm').addEventListener('submit', async function (evt) {
          evt.preventDefault();
          const form = evt.currentTarget;
          const email = $('forgotEmail').value.trim();
          if (!EMAIL_RE.test(email)) return setMessage('اكتب بريداً إلكترونياً صحيحاً.');
          setBusy(form, true);
          const res = await client.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
          setBusy(form, false);
          if (res.error) return setMessage(authErrorText(res.error));
          showInfo({
            title: 'تحقق من بريدك الإلكتروني',
            text: 'إذا كان ' + email + ' مسجلاً لدينا، فستصلك رسالة فيها رابط لتعيين كلمة مرور جديدة. افتح الرابط على هذا الجهاز.',
            primary: { label: 'العودة لتسجيل الدخول', onClick: function () { showSignIn(); } }
          });
        });

        $('newPasswordForm').addEventListener('submit', async function (evt) {
          evt.preventDefault();
          const form = evt.currentTarget;
          const password = $('newPassword').value;
          if (password.length < MIN_PASSWORD) return setMessage('كلمة المرور يجب أن تكون ' + MIN_PASSWORD + ' أحرف على الأقل.');
          if (password !== $('newPassword2').value) return setMessage('كلمتا المرور غير متطابقتين.');
          setBusy(form, true);
          const res = await client.auth.updateUser({ password: password });
          setBusy(form, false);
          if (res.error) return setMessage(authErrorText(res.error));
          $('newPassword').value = '';
          $('newPassword2').value = '';
          recoveryPending = false;
          const sess = await client.auth.getSession();
          const user = sess.data && sess.data.session ? sess.data.session.user : (res.data && res.data.user);
          if (user) {
            await enter(user);
            if (hooks && entered) hooks.toast('تم تغيير كلمة المرور', 'ok');
          } else {
            showSignIn('تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.', 'ok');
          }
        });

        $('showSignUpBtn').addEventListener('click', function () { showPanel('signUpForm'); });
        $('showForgotBtn').addEventListener('click', function () {
          $('forgotEmail').value = $('signInEmail').value.trim();
          showPanel('forgotForm');
        });
        $('showSignInFromSignUpBtn').addEventListener('click', function () { showSignIn(); });
        $('showSignInFromForgotBtn').addEventListener('click', function () { showSignIn(); });
      }

      // ---------------------------------------------------------------------
      // Session handling
      // ---------------------------------------------------------------------
      function onAuthEvent(event, session) {
        if (event === 'PASSWORD_RECOVERY') {
          recoveryPending = true;
          showPanel('newPasswordForm');
          return;
        }
        if (event === 'SIGNED_OUT') {
          if (entered) {
            entered = false;
            hooks.onSignedOut();
          } else if (currentPanel !== 'signInForm' && currentPanel !== 'signUpForm' && currentPanel !== 'forgotForm') {
            showSignIn();
          }
          return;
        }
        if (event !== 'INITIAL_SESSION' && event !== 'SIGNED_IN') return;
        if (!session) {
          if (event === 'INITIAL_SESSION') showSignIn(linkError);
          return;
        }
        if (recoveryPending) {
          showPanel('newPasswordForm');
          return;
        }
        if (entered) {
          // Another tab signed in as someone else: start over as that person.
          if (currentUser && session.user && session.user.id !== currentUser.id) window.location.reload();
          return;
        }
        enter(session.user);
      }

      async function enter(user) {
        if (entering || entered) return;
        entering = true;
        showLoading('جارٍ فتح حسابك…');
        const res = await rpc('my_account');
        entering = false;
        let account = null;
        if (res.error) {
          if (res.error.kind === 'auth') {
            await client.auth.signOut({ scope: 'local' });
            showSignIn('انتهت جلستك أو لم يعد الحساب موجوداً. سجّل الدخول مرة أخرى.');
            return;
          }
          if (res.error.kind !== 'offline') {
            showConnectionProblem();
            return;
          }
          // Offline: the app can still open what is saved on this device.
        } else {
          account = res.data;
        }
        if (account && account.disabled) {
          showDisabled();
          return;
        }
        currentUser = user;
        currentAccount = account;
        entered = true;
        hooks.onSignedIn(user, account);
      }

      function showDisabled() {
        entered = false;
        showInfo({
          title: 'هذا الحساب موقوف',
          text: 'أوقف مسؤول التطبيق هذا الحساب، فلا يمكن فتح بياناته أو حفظها الآن. بياناتك لم تُحذف. تواصل مع مسؤول التطبيق لإعادة تفعيله.',
          primary: { label: 'تسجيل الخروج', onClick: function () { signOut(); } }
        });
      }

      function showConnectionProblem() {
        entered = false;
        showInfo({
          title: 'تعذر الاتصال بالخادم',
          text: 'لم نتمكن من الوصول إلى حسابك الآن، ولا توجد نسخة من بياناتك على هذا الجهاز. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.',
          primary: { label: 'إعادة المحاولة', onClick: function () { window.location.reload(); } },
          secondary: { label: 'تسجيل الخروج', onClick: function () { signOut(); } }
        });
      }

      function sessionExpired() {
        entered = false;
        client.auth.signOut({ scope: 'local' }).finally(function () {
          showSignIn('انتهت جلستك. سجّل الدخول مرة أخرى لمتابعة الحفظ؛ تغييراتك غير المحفوظة باقية على هذا الجهاز.');
        });
      }

      async function signOut() {
        entered = false;
        if (client) {
          const res = await client.auth.signOut({ scope: 'local' });
          if (res && res.error) console.error('PulseFin: sign-out failed', res.error);
        }
        window.location.reload();
      }

      function start(h) {
        hooks = h;
        if (!client) {
          showInfo({
            title: 'لم يُضبط الاتصال بالخادم',
            text: 'هذه النسخة من التطبيق لا تحتوي على إعدادات Supabase، فلا يمكن تسجيل الدخول. راجع ملف README لإضافة الإعدادات ثم أعد البناء.'
          });
          return;
        }
        wireForms();
        showLoading();
        client.auth.onAuthStateChange(function (event, session) {
          // Supabase asks that no other Supabase call is awaited inside this callback.
          setTimeout(function () { onAuthEvent(event, session); }, 0);
        });
      }

      // ---------------------------------------------------------------------
      // Admin panel: list of accounts, switch an account off or on.
      // ---------------------------------------------------------------------
      let adminUsers = [];
      let adminLoadedAt = 0;
      let adminWired = false;

      function pad(n) { return n < 10 ? '0' + n : String(n); }
      function fmtDate(iso, withTime) {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '—';
        const date = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        return withTime ? date + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : date;
      }

      function adminStatus(text, tone) {
        const el = $('adminStatus');
        el.textContent = text || '';
        el.classList.toggle('text-rose-300', tone === 'error');
        el.classList.toggle('text-slate-400', tone !== 'error');
      }

      function wireAdmin() {
        if (adminWired) return;
        adminWired = true;
        $('adminRefreshBtn').addEventListener('click', function () { loadAdmin(true); });
        $('adminSearch').addEventListener('input', renderAdminTable);
        $('adminUsersBody').addEventListener('click', function (evt) {
          const btn = evt.target.closest('button[data-user-id]');
          if (btn) toggleUser(btn.getAttribute('data-user-id'));
        });
      }

      async function loadAdmin(force) {
        wireAdmin();
        if (!force && adminLoadedAt && Date.now() - adminLoadedAt < 60000) {
          renderAdminTable();
          return;
        }
        adminStatus('جارٍ تحميل الحسابات…');
        const res = await rpc('admin_list_users');
        if (res.error) {
          adminStatus(res.error.kind === 'offline' ? 'تعذر الاتصال بالخادم. أعد المحاولة بعد قليل.' :
            res.error.kind === 'not_admin' ? 'هذا الحساب لم يعد مسؤولاً.' : 'تعذر تحميل الحسابات.', 'error');
          return;
        }
        adminUsers = Array.isArray(res.data) ? res.data : [];
        adminLoadedAt = Date.now();
        adminStatus('آخر تحديث: ' + fmtDate(new Date().toISOString(), true));
        renderAdminTable();
      }

      function renderAdminTable() {
        const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        $('adminStatTotal').textContent = adminUsers.length;
        $('adminStatActive7d').textContent = adminUsers.filter(function (u) { return u.last_seen_at && Date.parse(u.last_seen_at) >= weekAgo; }).length;
        $('adminStatDisabled').textContent = adminUsers.filter(function (u) { return u.disabled; }).length;
        $('adminStatUnconfirmed').textContent = adminUsers.filter(function (u) { return !u.email_confirmed; }).length;

        const q = $('adminSearch').value.trim().toLowerCase();
        const rows = adminUsers.filter(function (u) { return !q || String(u.email || '').toLowerCase().indexOf(q) !== -1; });
        const body = $('adminUsersBody');
        body.textContent = '';
        if (rows.length === 0) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 6;
          td.className = 'py-6 text-center text-slate-400';
          td.textContent = adminUsers.length ? 'لا توجد حسابات تطابق البحث' : 'لا توجد حسابات بعد';
          tr.appendChild(td);
          body.appendChild(tr);
          return;
        }
        rows.forEach(function (u) {
          const tr = document.createElement('tr');
          tr.className = 'border-b border-slate-800/70';
          function cell(text, cls) {
            const td = document.createElement('td');
            td.className = 'py-2.5 px-3 ' + (cls || '');
            td.textContent = text;
            tr.appendChild(td);
            return td;
          }
          const isSelf = currentUser && u.id === currentUser.id;
          cell((u.email || '—') + (isSelf ? ' (أنت)' : ''), 'font-medium text-white break-all');
          cell(fmtDate(u.created_at), 'font-mono num-ltr whitespace-nowrap');
          cell(fmtDate(u.last_seen_at, true), 'font-mono num-ltr whitespace-nowrap');
          cell(u.email_confirmed ? 'مؤكد' : 'غير مؤكد', u.email_confirmed ? 'text-emerald-300' : 'text-amber-300');
          cell(u.is_admin ? 'مسؤول' : (u.disabled ? 'موقوف' : 'نشط'), u.disabled ? 'text-rose-300 font-semibold' : 'text-slate-300');
          const actionTd = cell('', 'whitespace-nowrap');
          if (u.is_admin || isSelf) {
            actionTd.textContent = '—';
          } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.setAttribute('data-user-id', u.id);
            btn.className = 'min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition ' +
              (u.disabled ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950' : 'bg-rose-600 hover:bg-rose-500 text-white');
            btn.textContent = u.disabled ? 'إعادة التفعيل' : 'إيقاف الحساب';
            btn.setAttribute('aria-label', (u.disabled ? 'إعادة تفعيل ' : 'إيقاف ') + (u.email || 'الحساب'));
            actionTd.appendChild(btn);
          }
          body.appendChild(tr);
        });
      }

      async function toggleUser(userId) {
        const u = adminUsers.find(function (x) { return x.id === userId; });
        if (!u) return;
        const disabling = !u.disabled;
        const choice = await hooks.confirm({
          title: disabling ? 'إيقاف حساب ' + u.email + '؟' : 'إعادة تفعيل ' + u.email + '؟',
          message: disabling
            ? 'لن يستطيع صاحب الحساب فتح بياناته أو حفظها حتى تعيد تفعيله. لا تُحذف أي بيانات.'
            : 'سيستطيع صاحب الحساب تسجيل الدخول واستخدام بياناته كالمعتاد.',
          confirmLabel: disabling ? 'إيقاف الحساب' : 'إعادة التفعيل',
          cancelLabel: 'إلغاء',
          danger: disabling
        });
        if (choice !== 'confirm') return;
        const res = await rpc('admin_set_disabled', { p_user: userId, p_disabled: disabling });
        if (res.error) {
          hooks.toast(res.error.kind === 'offline' ? 'تعذر الاتصال بالخادم' : 'تعذر تغيير حالة الحساب', 'warn');
          return;
        }
        u.disabled = disabling;
        renderAdminTable();
        hooks.toast(disabling ? 'تم إيقاف الحساب' : 'تمت إعادة تفعيل الحساب', 'ok');
      }

      // ---------------------------------------------------------------------
      // Public interface for app.js
      // ---------------------------------------------------------------------
      window.PulseFinAccount = {
        start: start,
        showApp: function () { setAppVisible(true); },
        showLoading: showLoading,
        showDisabled: showDisabled,
        showConnectionProblem: showConnectionProblem,
        sessionExpired: sessionExpired,
        signOut: signOut,
        user: function () { return currentUser; },
        account: function () { return currentAccount; },
        loadWorkspace: function () { return rpc('load_workspace'); },
        saveWorkspace: function (data, baseRevision) {
          return rpc('save_workspace', { p_data: data, p_base_revision: baseRevision });
        },
        deleteAccount: function () { return rpc('delete_my_account'); },
        // Shared budgets
        listBudgets: function () { return rpc('list_my_budgets'); },
        myInvites: function () { return rpc('my_invites'); },
        createSharedBudget: function (name, data) { return rpc('create_shared_budget', { p_name: name, p_data: data }); },
        invite: function (budgetId, email) { return rpc('invite_to_budget', { p_budget: budgetId, p_email: email }); },
        cancelInvite: function (inviteId) { return rpc('cancel_invite', { p_invite: inviteId }); },
        acceptInvite: function (inviteId) { return rpc('accept_invite', { p_invite: inviteId }); },
        declineInvite: function (inviteId) { return rpc('decline_invite', { p_invite: inviteId }); },
        leaveBudget: function (budgetId) { return rpc('leave_budget', { p_budget: budgetId }); },
        removeMember: function (budgetId, userId) { return rpc('remove_member', { p_budget: budgetId, p_user: userId }); },
        renameBudget: function (budgetId, name) { return rpc('rename_shared_budget', { p_budget: budgetId, p_name: name }); },
        deleteSharedBudget: function (budgetId) { return rpc('delete_shared_budget', { p_budget: budgetId }); },
        loadSharedBudget: function (budgetId) { return rpc('load_shared_budget', { p_budget: budgetId }); },
        saveSharedBudget: function (budgetId, data, baseRevision) {
          return rpc('save_shared_budget', { p_budget: budgetId, p_data: data, p_base_revision: baseRevision });
        },
        renderAdmin: function () { return loadAdmin(false); }
      };
    })();
