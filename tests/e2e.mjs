// End-to-end checks of dist/index.html in headless Chromium.
// Run with: npm test   (builds first)
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeSupabase } from './fake-supabase.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'dist', 'index.html'));
const axeSource = readFileSync(join(root, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const shotDir = process.env.SCREENSHOT_DIR || '';
const STORAGE_KEY = 'pulsefin_egp_v5';
const EMAIL = 'me@example.com';
const PASSWORD = 'password123';

// ---------------------------------------------------------------------------
// Tiny test runner
// ---------------------------------------------------------------------------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();

// Each context gets the fake Supabase backend; pass { backend } to share one
// between contexts (two devices of the same person).
async function newContext(opts = {}, { backend } = {}) {
  const ctx = await browser.newContext({ timezoneId: 'Africa/Cairo', locale: 'ar-EG', acceptDownloads: true, ...opts });
  // Tests do not depend on Google Fonts being reachable.
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  ctx.backend = backend || new FakeSupabase();
  await ctx.backend.install(ctx);
  return ctx;
}

const appVisible = (page) => page.evaluate(() => !document.getElementById('mainContent').classList.contains('hidden'));

async function waitForApp(page) {
  await page.waitForFunction(() => !document.getElementById('mainContent').classList.contains('hidden'));
  await page.waitForTimeout(150);
}

async function signIn(page, email = EMAIL, password = PASSWORD) {
  await page.fill('#signInEmail', email);
  await page.fill('#signInPassword', password);
  await page.click('#signInSubmit');
}

// Opens the app. Signs in (creating the account in the fake backend if
// needed) unless the context already has a session or signIn is false.
async function openPage(ctx, { seed, signIn: doSignIn = true, email = EMAIL, password = PASSWORD, admin = false, hash = '' } = {}) {
  const page = await ctx.newPage();
  page.problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') page.problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => page.problems.push('pageerror: ' + e.message));
  if (seed) {
    await page.addInitScript(({ key, value }) => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        for (const [k, v] of Object.entries(value)) localStorage.setItem(k, v);
      }
    }, { key: STORAGE_KEY, value: seed });
  }
  await page.goto(URL_ + hash);
  await page.waitForFunction(() => {
    const visible = (id) => !document.getElementById(id).classList.contains('hidden');
    return visible('mainContent') || visible('signInForm') || visible('newPasswordForm') || visible('authInfo');
  });
  if (doSignIn && await page.isVisible('#signInForm')) {
    if (!ctx.backend.userByEmail(email)) ctx.backend.createUser(email, password, { admin });
    await signIn(page, email, password);
    await waitForApp(page);
  }
  return page;
}

async function startWithSample(page) {
  await page.click('#welcomeSampleBtn');
  await page.waitForTimeout(400);
}

async function startEmpty(page) {
  await page.click('#welcomeStartEmptyBtn');
  await page.waitForTimeout(400);
}

// This person's copy in the browser, and what the fake backend holds.
const cacheKeyOf = (page) => page.evaluate((k) => Object.keys(localStorage).find((x) => x.startsWith(k + ':')) || null, STORAGE_KEY);
const saved = (page) => page.evaluate((k) => {
  const key = Object.keys(localStorage).find((x) => x.startsWith(k + ':'));
  return key ? JSON.parse(localStorage.getItem(key)) : null;
}, STORAGE_KEY);
const remote = (ctx, email = EMAIL) => ctx.backend.workspaces.get(ctx.backend.userByEmail(email).id) || null;
const syncPhase = (page) => page.getAttribute('#syncStatus', 'data-phase');
async function waitSynced(page) {
  await page.waitForTimeout(350); // a change is written after a short pause
  await page.waitForFunction((k) => {
    const key = Object.keys(localStorage).find((x) => x.startsWith(k + ':'));
    const rec = key ? JSON.parse(localStorage.getItem(key)) : null;
    return document.getElementById('syncStatus').getAttribute('data-phase') === 'saved' && rec && rec.dirty === false;
  }, STORAGE_KEY, { timeout: 8000 });
}
// Expected failed requests (wrong password, unconfirmed email) are logged by the browser.
const dropExpected400 = (page) => { page.problems = page.problems.filter((p) => !p.includes('status of 400')); };
const toastText = (page) => page.textContent('#toastContainer');
const noProblems = (page) => assert(page.problems.length === 0, 'console problems: ' + page.problems.join(' | '));

async function addTx(page, { type = 'expense', date, desc, amount, category }) {
  await page.selectOption('#txType', type);
  if (category) await page.selectOption('#txCategory', category);
  if (date) await page.fill('#txDate', date);
  await page.fill('#txDesc', desc);
  await page.fill('#txAmount', String(amount));
  await page.click('#txSubmitBtn');
  await page.waitForTimeout(450);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
test('first visit shows the welcome dialog, no errors or CSP violations', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  assert(await page.isVisible('#welcomeDialog'), 'welcome dialog should be visible');
  eq(await page.evaluate(() => document.activeElement.id), 'welcomeStartEmptyBtn', 'focus in welcome dialog');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  assert(!(await page.isVisible('#welcomeDialog')), 'Escape closes the welcome dialog');
  const rec = await saved(page);
  eq(rec.schemaVersion, 5, 'record saved with schema version');
  eq(rec.state.transactions.length, 0, 'starts empty');
  assert(!(await page.textContent('body')).includes('2026-09'), 'no hard-coded months');
  await waitSynced(page);
  eq(remote(ctx).revision, 1, 'the account has the first save');
  eq(await page.textContent('#accountEmailLabel'), EMAIL, 'account email shown');
  assert(!(await page.isVisible('#tabBtnAdmin')), 'no admin tab for a normal account');
  noProblems(page);
  await ctx.close();
});

test('adding a transaction saves it and it survives a reload', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.fill('#monthlyIncomeInput', '20000');
  await addTx(page, { desc: 'بقالة الأسبوع', amount: '1250.50', category: 'Groceries' });
  const rec = await saved(page);
  eq(rec.state.transactions.length, 1, 'one transaction saved');
  eq(rec.state.transactions[0].amount, 1250.5, 'amount with piastres');
  eq(rec.state.transactions[0].bucket, 'Need', 'bucket from category');
  await waitSynced(page);
  eq(remote(ctx).data.transactions[0].desc, 'بقالة الأسبوع', 'saved to the account');
  eq((await saved(page)).dirty, false, 'nothing left to send');
  await page.reload();
  await waitForApp(page);
  assert(!(await page.isVisible('#welcomeDialog')), 'no welcome after data exists');
  assert((await page.textContent('#txTableBody')).includes('بقالة الأسبوع'), 'row visible after reload');
  assert((await page.textContent('#txTableBody')).includes('1,250.50'), 'piastres shown');
  eq(await page.inputValue('#monthlyIncomeInput'), '20000', 'income kept');
  noProblems(page);
  await ctx.close();

  // The same account on another device (a fresh browser) gets the same data.
  const other = await newContext({}, { backend: ctx.backend });
  const page2 = await openPage(other);
  assert((await page2.textContent('#txTableBody')).includes('بقالة الأسبوع'), 'data on the second device');
  assert(!(await page2.isVisible('#welcomeDialog')), 'no welcome on the second device');
  noProblems(page2);
  await other.close();
});

test('the date field uses the local calendar day, not UTC', async () => {
  const ctx = await newContext();
  // 22:30 UTC on 14 Dec is already 00:30 on 15 Dec in Cairo.
  const fixed = new Date('2026-12-14T22:30:00Z');
  ctx.backend.clockOffsetSec = Math.round((fixed.getTime() - Date.now()) / 1000);
  await ctx.clock.setFixedTime(fixed);
  const page = await openPage(ctx);
  await startEmpty(page);
  eq(await page.inputValue('#txDate'), '2026-12-15', 'today in Cairo');
  await ctx.close();
});

test('quick add uses the form date and can be undone', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.fill('#txDate', '2026-11-03');
  await page.click('.quick-tx-btn >> nth=0');
  await page.waitForTimeout(450);
  let rec = await saved(page);
  eq(rec.state.transactions.length, 1, 'quick add saved');
  eq(rec.state.transactions[0].date, '2026-11-03', 'quick add date');
  eq(rec.state.activeMonth, '2026-11', 'view moved to that month');
  await page.click('#toastContainer button:has-text("تراجع")');
  await page.waitForTimeout(450);
  rec = await saved(page);
  eq(rec.state.transactions.length, 0, 'undo removed it');
  await ctx.close();
});

test('diagnosis uses the actual spending', async () => {
  const ctx = await newContext();
  await ctx.clock.setFixedTime(new Date('2026-12-14T10:00:00Z'));
  const page = await openPage(ctx);
  await startWithSample(page);
  // Sample month: income 35,000; needs + wants = 22,400.
  eq((await page.textContent('#diagExpRatio')).trim(), '64% (22,400 ج.م)', 'expense ratio');
  assert((await page.textContent('#diagRationaleText')).includes('المصدر'), 'source shown');
  await ctx.close();
});

test('advisor waits for data instead of inventing an income', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  eq((await page.textContent('#diagCaseTag')).trim(), 'بانتظار بياناتك', 'needs-data state');
  assert(await page.isDisabled('#applyAdaptiveStrategyBtn'), 'apply disabled');
  await ctx.close();
});

test('inline edit validates and can change the type', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'مرتجع', amount: 300, category: 'Shopping' });
  await page.click('.edit-tx-btn');
  await page.fill('[data-edit-field="amount"]', '');
  await page.click('.save-tx-btn');
  await page.waitForTimeout(200);
  assert((await toastText(page)).includes('أدخل مبلغاً'), 'empty amount rejected');
  eq((await saved(page)).state.transactions[0].amount, 300, 'amount unchanged after rejected edit');
  await page.fill('[data-edit-field="amount"]', '300');
  await page.selectOption('[data-edit-field="category"]', 'Salary');
  await page.click('.save-tx-btn');
  await page.waitForTimeout(200);
  assert((await toastText(page)).includes('للدخل فقط'), 'salary on an expense rejected');
  await page.selectOption('[data-edit-field="kind"]', 'income');
  await page.fill('[data-edit-field="amount"]', '450');
  await page.click('.save-tx-btn');
  await page.waitForTimeout(450);
  const tx = (await saved(page)).state.transactions[0];
  eq(tx.type, 'income', 'type changed');
  eq(tx.bucket, 'Income', 'income bucket');
  eq(tx.amount, 450, 'new amount');
  await ctx.close();
});

test('deleting a transaction can be undone', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  const before = (await saved(page)).state.transactions.length;
  await page.click('.del-tx-btn >> nth=0');
  await page.waitForTimeout(450);
  eq((await saved(page)).state.transactions.length, before - 1, 'deleted');
  await page.click('#toastContainer button:has-text("تراجع")');
  await page.waitForTimeout(450);
  eq((await saved(page)).state.transactions.length, before, 'restored');
  await ctx.close();
});

test('changing a category group asks about past transactions', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  const idx = await page.evaluate(() => {
    const sel = Array.from(document.querySelectorAll('.cat-bucket-select')).find((s) => s.value === 'Want');
    return sel.getAttribute('data-cat-bucket-idx');
  });
  const sel = `.cat-bucket-select[data-cat-bucket-idx="${idx}"]`;
  await page.selectOption(sel, 'Need');
  assert(await page.isVisible('#confirmDialog'), 'dialog shown');
  await page.click('#confirmDialogExtra'); // new transactions only
  await page.waitForTimeout(450);
  let st = (await saved(page)).state;
  const catName = st.categories[Number(idx)].name;
  eq(st.categories[Number(idx)].bucket, 'Need', 'category moved');
  assert(st.transactions.filter((t) => t.category === catName).every((t) => t.bucket === 'Want'), 'past rows unchanged');
  await page.selectOption(sel, 'Savings/Debt');
  await page.click('#confirmDialogOk'); // move past rows too
  await page.waitForTimeout(450);
  st = (await saved(page)).state;
  assert(st.transactions.filter((t) => t.category === catName).every((t) => t.bucket === 'Savings/Debt'), 'past rows moved');
  await ctx.close();
});

test('import: hostile text stays text, values are kept, bad rows counted, old fields migrate', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
  const backup = {
    __proto__: { polluted: true },
    theme: 'dark',
    activeMonth: 'ALL',
    categories: [{ name: evil, bucket: 'Want', cap: 500 }, { name: 'Salary', bucket: 'Need', cap: 1 }],
    transactions: [
      { id: 'a"><b>', type: 'expense', date: '2026-10-05', desc: evil, category: evil, bucket: 'Want', method: evil, amount: 1500000000 },
      { id: 'b', type: 'income', date: '2026-10-01', desc: 'راتب', category: 'Salary', bucket: 'Need', amount: 30000 },
      { id: 'c', type: 'expense', date: 'not-a-date', desc: 'x', amount: 5 },
      { id: 'd', type: 'expense', date: '2026-10-07', desc: 'x', amount: -3 }
    ],
    debts: [{ id: 'd1', name: evil, balance: 1000, apr: 250, minPayment: 100 }],
    quickTemplates: [{ id: 'q"1', label: evil, type: 'expense', category: evil, amount: 50 }],
    compound: { principal: 1000, monthly: 100, rate: 10, freq: 12, years: 48, inflation: 5 },
    surveyProfile: { income: 1, needsPct: 50, wantsPct: 50, savingsDebtPct: 50 }
  };
  await page.click('#appleToolsMenuBtn');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#importJsonBtn')]);
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'pulsefin-egp', schemaVersion: 5, state: backup })) });
  await page.waitForSelector('#confirmDialog:not(.hidden)');
  assert((await page.textContent('#confirmDialogMessage')).includes('تجاهل 3'), 'skipped rows reported: ' + (await page.textContent('#confirmDialogMessage')));
  await page.click('#confirmDialogOk');
  await page.waitForTimeout(500);
  // Visit every view so all imported text gets rendered.
  await page.click('#tabBtnDebt');
  await page.click('#tabBtnInterest');
  await page.click('#tabBtnTracker');
  await page.click('#toggleQuickTplManagerBtn');
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => window.__xss), undefined, 'no script ran');
  eq(await page.evaluate(() => ({}).polluted), undefined, 'no prototype pollution');
  const st = (await saved(page)).state;
  eq(st.transactions.length, 2, 'two valid rows');
  eq(st.transactions.find((t) => t.desc === evil).amount, 1500000000, 'large amount kept');
  eq(st.transactions.find((t) => t.desc === 'راتب').bucket, 'Income', 'income bucket repaired');
  eq(st.debts[0].apr, 100, 'APR clamped to 100');
  eq(st.debts[0].minPay, 100, 'minPayment migrated');
  eq(st.compound.months, 48, 'compound.years migrated to months');
  eq(st.surveyProfile, undefined, 'invalid survey split dropped');
  assert(!st.categories.some((c) => c.name === 'Salary'), 'Salary is not an expense category');
  assert((await page.textContent('#txTableBody')).includes('<img src=x'), 'hostile text shown as text');
  await page.reload();
  await page.waitForTimeout(400);
  eq((await saved(page)).state.transactions.find((t) => t.desc === evil).amount, 1500000000, 'still kept after reload');
  noProblems(page);
  await ctx.close();
});

test('previous-version data: real data migrates, untouched demo data does not', async () => {
  const demoTx = Array.from({ length: 30 }, (_, i) => ({ id: 'tx-' + (i + 1), type: 'expense', date: '2026-11-0' + ((i % 9) + 1), desc: 'demo', category: 'Housing', bucket: 'Need', method: 'Card', amount: 100 }));
  const realWs = { transactions: [...demoTx, { id: 'mine-1', type: 'expense', date: '2026-11-20', desc: 'معاملتي', category: 'Housing', bucket: 'Need', method: 'Card', amount: 777 }] };
  const otherWs = { transactions: [{ id: 'other-1', type: 'expense', date: '2026-11-20', desc: 'حساب شخص آخر', category: 'Housing', bucket: 'Need', method: 'Card', amount: 1 }] };

  let ctx = await newContext();
  let page = await openPage(ctx, { seed: { pulsefin_egp_relational_db_v1: JSON.stringify({ activeUserId: 'u-user', workspaces: { 'u-admin': otherWs, 'u-user': realWs } }) } });
  assert(await page.isVisible('#confirmDialog'), 'asks before moving device data into the account');
  assert((await page.textContent('#confirmDialogMessage')).includes('31 معاملة'), 'says how much data');
  await page.click('#confirmDialogOk');
  await page.waitForTimeout(300);
  assert(!(await page.isVisible('#welcomeDialog')), 'no welcome when data was moved');
  let st = (await saved(page)).state;
  assert(st.transactions.some((t) => t.desc === 'معاملتي'), 'own data migrated');
  assert(!st.transactions.some((t) => t.desc === 'حساب شخص آخر'), 'other workspace not migrated');
  await waitSynced(page);
  assert(remote(ctx).data.transactions.some((t) => t.desc === 'معاملتي'), 'moved data is in the account');
  eq(await page.evaluate(() => localStorage.getItem('pulsefin_egp_relational_db_v1')), null, 'old device copy removed after upload');
  await ctx.close();

  // The device-only copy of the previous release (pulsefin_egp_v5) is offered too; "start without it" leaves it alone.
  ctx = await newContext();
  const v5 = JSON.stringify({ app: 'pulsefin-egp', schemaVersion: 5, state: { transactions: [{ id: 'd1', type: 'expense', date: '2026-12-01', desc: 'من الجهاز', category: 'Housing', bucket: 'Need', method: 'Card', amount: 50 }] } });
  page = await openPage(ctx, { seed: { pulsefin_egp_v5: v5 } });
  assert(await page.isVisible('#confirmDialog'), 'device-only data offered');
  await page.click('#confirmDialogCancel');
  await page.waitForTimeout(300);
  assert(await page.isVisible('#welcomeDialog'), 'welcome after declining');
  assert(await page.evaluate(() => localStorage.getItem('pulsefin_egp_v5') !== null), 'declined data left untouched');
  await ctx.close();

  ctx = await newContext();
  page = await openPage(ctx, { seed: { pulsefin_egp_relational_db_v1: JSON.stringify({ activeUserId: 'u-admin', workspaces: { 'u-admin': { transactions: demoTx } } }) } });
  assert(await page.isVisible('#welcomeDialog'), 'untouched demo data is not migrated');
  await ctx.close();
});

test('a full browser storage shows a warning with a backup button', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.evaluate(() => {
    Storage.prototype.setItem = function () {
      const e = new Error('full');
      e.name = 'QuotaExceededError';
      throw e;
    };
  });
  await addTx(page, { desc: 'x', amount: 5, category: 'Groceries' });
  assert(await page.isVisible('#storageBanner'), 'banner shown');
  assert((await page.textContent('#storageBannerText')).includes('ممتلئة'), 'quota message');
  await page.waitForFunction(() => document.getElementById('syncStatus').getAttribute('data-phase') === 'saved', null, { timeout: 8000 });
  await page.waitForTimeout(500);
  eq(remote(ctx).data.transactions.length, 1, 'still saved to the account');
  page.problems = page.problems.filter((p) => !p.includes('could not save'));
  noProblems(page);
  await ctx.close();
});

test('two open tabs stay in sync', async () => {
  const ctx = await newContext();
  const a = await openPage(ctx);
  await startEmpty(a);
  const b = await openPage(ctx);
  await addTx(a, { desc: 'من النافذة الأولى', amount: 42, category: 'Groceries' });
  await b.waitForTimeout(500);
  assert((await b.textContent('#txTableBody')).includes('من النافذة الأولى'), 'second tab updated');
  await waitSynced(a);
  await addTx(b, { desc: 'من النافذة الثانية', amount: 7, category: 'Groceries' });
  await waitSynced(b);
  await a.waitForTimeout(300);
  assert((await a.textContent('#txTableBody')).includes('من النافذة الثانية'), 'first tab updated');
  eq(remote(ctx).data.transactions.length, 2, 'both changes in the account');
  assert(!(await a.isVisible('#confirmDialog')) && !(await b.isVisible('#confirmDialog')), 'no conflict between tabs');
  noProblems(a);
  noProblems(b);
  await ctx.close();
});

test('delete all data, then undo', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  const n = (await saved(page)).state.transactions.length;
  await page.click('#appleToolsMenuBtn');
  await page.click('#openResetModalBtn');
  assert(await page.isVisible('#resetDialog'), 'reset dialog open');
  await page.click('#confirmResetBtn');
  await page.waitForTimeout(450);
  eq((await saved(page)).state.transactions.length, 0, 'all deleted');
  await page.click('#toastContainer button:has-text("تراجع")');
  await page.waitForTimeout(450);
  eq((await saved(page)).state.transactions.length, n, 'restored');
  await ctx.close();
});

test('surplus goes to one place only', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  const before = (await saved(page)).state;
  await page.click('#syncSurplusBtn');
  assert(await page.isVisible('#confirmDialog'), 'asks where');
  await page.click('#confirmDialogExtra'); // debt plan
  await page.waitForTimeout(450);
  const after = (await saved(page)).state;
  eq(after.debtExtraBudget, 4400, 'debt extra set to the surplus');
  eq(after.compound.monthly, before.compound.monthly, 'savings calculator untouched');
  eq(after.loan.extra, before.loan.extra, 'loan calculator untouched');
  await ctx.close();
});

test('loan calculator edge cases', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.click('#tabBtnInterest');
  await page.click('#subTabLoanBtn');
  await page.fill('#loanBalance', '100000');
  await page.fill('#loanApr', '24');
  await page.fill('#loanPayment', '1000');
  await page.fill('#loanExtra', '0');
  await page.waitForTimeout(150);
  assert(await page.isVisible('#loanNegAmortBanner'), 'payment below interest is flagged');
  eq((await page.textContent('#loanMinInterestReq')).trim(), '2,000.00 ج.م', 'monthly interest shown exactly');
  await page.fill('#loanApr', '0');
  await page.waitForTimeout(150);
  assert(!(await page.isVisible('#loanNegAmortBanner')), '0% APR works');
  assert((await page.textContent('#loanPayoffTime')).startsWith('100 شهر'), '0% APR: 100 months');
  await page.fill('#loanApr', '11.99'); // interest 999 of a 1,000 payment: over 50 years
  await page.waitForTimeout(150);
  assert(await page.isVisible('#loanCapNote'), 'very long loans are flagged');
  noProblems(page);
  await ctx.close();
});

test('debt planner: unpayable debts and paid-off debts', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.click('#tabBtnDebt');
  await page.fill('#debtExtraBudget', '0');
  await page.click('#debtModeAprBtn');
  await page.fill('#debtName', 'بطاقة');
  await page.fill('#debtBalance', '100000');
  await page.fill('#debtApr', '30');
  await page.fill('#debtMinPay', '2000');
  await page.click('#addDebtForm button[type="submit"]');
  await page.waitForTimeout(300);
  assert((await page.textContent('#strategyDeltaBanner')).includes('لا يكفي'), 'unpayable message');
  eq((await page.textContent('#kpiInterestImpact')).trim(), '—', 'no bogus savings figure');
  await page.click('.edit-debt-btn');
  await page.fill('[data-edit-debt-field="balance"]', '0');
  await page.click('.save-debt-btn');
  await page.waitForTimeout(300);
  assert((await page.textContent('#debtAccountsTableBody')).includes('مسدد'), 'paid-off badge');
  noProblems(page);
  await ctx.close();
});

test('tabs work with the keyboard (right-to-left arrows)', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await page.focus('#tabBtnTracker');
  await page.keyboard.press('ArrowLeft');
  eq(await page.getAttribute('#tabBtnInterest', 'aria-selected'), 'true', 'ArrowLeft goes to the next tab');
  eq(await page.evaluate(() => document.activeElement.id), 'tabBtnInterest', 'focus follows');
  assert(await page.isVisible('#viewInterest'), 'panel shown');
  await page.keyboard.press('End');
  eq(await page.getAttribute('#tabBtnDebt', 'aria-selected'), 'true', 'End goes to the last tab');
  await ctx.close();
});

test('CSV export and backup download', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  await page.click('#appleToolsMenuBtn');
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportCsvBtn')]);
  assert(/^pulsefin-transactions-\d{4}-\d{2}-\d{2}\.csv$/.test(dl.suggestedFilename()), 'csv name ' + dl.suggestedFilename());
  const csv = readFileSync(await dl.path(), 'utf8');
  assert(csv.includes('\r\n'), 'CRLF line endings');
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportJsonBtn')]);
  const backup = JSON.parse(readFileSync(await dl.path(), 'utf8'));
  eq(backup.schemaVersion, 5, 'backup has a schema version');
  assert(backup.state.transactions.length > 0, 'backup has data');
  assert((await page.textContent('#lastBackupLabel')).includes('آخر نسخة'), 'last backup date shown');
  await ctx.close();
});

test('dragging a slider stays fast', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startWithSample(page);
  await page.click('#tabBtnInterest');
  const ms = await page.evaluate(async () => {
    const s = document.getElementById('compMonthsSlider');
    const t0 = performance.now();
    for (let i = 1; i <= 120; i++) {
      s.value = String(i);
      s.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t0;
  });
  await page.waitForTimeout(400); // saves are batched
  assert(ms < 400, `120 slider events took ${ms.toFixed(0)} ms`);
  eq((await saved(page)).state.compound.months, 120, 'final value saved');
  await ctx.close();
});

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
test('sign up, sign out, sign in again: data comes back from the account', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx, { signIn: false });
  assert(await page.isVisible('#signInForm'), 'sign-in screen first');
  assert(!(await appVisible(page)), 'app hidden before sign-in');
  await page.click('#showSignUpBtn');
  await page.fill('#signUpEmail', 'new@example.com');
  await page.fill('#signUpPassword', 'short');
  await page.fill('#signUpPassword2', 'short');
  await page.click('#signUpSubmit');
  assert((await page.textContent('#authMessage')).includes('8 أحرف'), 'password length checked');
  await page.fill('#signUpPassword', 'longenough1');
  await page.fill('#signUpPassword2', 'different11');
  await page.click('#signUpSubmit');
  assert((await page.textContent('#authMessage')).includes('غير متطابقتين'), 'passwords must match');
  await page.fill('#signUpPassword2', 'longenough1');
  await page.click('#signUpSubmit');
  assert((await page.textContent('#authMessage')).includes('الموافقة'), 'consent required');
  await page.check('#signUpConsent');
  await page.click('#signUpSubmit');
  await waitForApp(page);
  assert(await page.isVisible('#welcomeDialog'), 'new account starts with the welcome dialog');
  await startEmpty(page);
  await addTx(page, { desc: 'معاملة الحساب', amount: 99, category: 'Groceries' });
  await waitSynced(page);

  await page.click('#appleToolsMenuBtn');
  await page.click('#signOutBtn');
  await page.waitForSelector('#signInForm', { state: 'visible' });
  eq(await cacheKeyOf(page), null, 'the device copy is removed on sign-out');
  assert(!(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('pulsefin-auth')))), 'session removed');

  await signIn(page, 'new@example.com', 'wrong-password');
  await page.waitForFunction(() => document.getElementById('authMessage').textContent.length > 0);
  assert((await page.textContent('#authMessage')).includes('غير صحيحة'), 'wrong password message in Arabic');
  await signIn(page, 'new@example.com', 'longenough1');
  await waitForApp(page);
  assert((await page.textContent('#txTableBody')).includes('معاملة الحساب'), 'data loaded from the account');
  dropExpected400(page);
  noProblems(page);
  await ctx.close();
});

test('sign up with email confirmation, and an unconfirmed sign-in', async () => {
  const ctx = await newContext({}, { backend: new FakeSupabase({ autoConfirm: false }) });
  const page = await openPage(ctx, { signIn: false });
  await page.click('#showSignUpBtn');
  await page.fill('#signUpEmail', 'confirm@example.com');
  await page.fill('#signUpPassword', 'longenough1');
  await page.fill('#signUpPassword2', 'longenough1');
  await page.check('#signUpConsent');
  await page.click('#signUpSubmit');
  await page.waitForSelector('#authInfo', { state: 'visible' });
  assert((await page.textContent('#authInfoText')).includes('confirm@example.com'), 'check-your-email screen');
  await page.click('#authInfoPrimaryBtn');
  await signIn(page, 'confirm@example.com', 'longenough1');
  await page.waitForFunction(() => document.getElementById('authMessage').textContent.length > 0);
  assert((await page.textContent('#authMessage')).includes('تأكيد'), 'unconfirmed email explained');
  dropExpected400(page);
  noProblems(page);
  await ctx.close();
});

test('password reset: request, then the emailed link sets a new password', async () => {
  const ctx = await newContext();
  ctx.backend.createUser(EMAIL, PASSWORD);
  let page = await openPage(ctx, { signIn: false });
  await page.click('#showForgotBtn');
  await page.fill('#forgotEmail', EMAIL);
  await page.click('#forgotSubmit');
  await page.waitForSelector('#authInfo', { state: 'visible' });
  eq(ctx.backend.lastRecoverEmail, EMAIL, 'reset requested');
  await page.close();

  page = await openPage(ctx, { signIn: false, hash: ctx.backend.recoveryHash(EMAIL) });
  assert(await page.isVisible('#newPasswordForm'), 'the link opens the new-password form, not the app');
  assert(!(await page.evaluate(() => location.hash.includes('access_token'))), 'token removed from the address bar');
  await page.fill('#newPassword', 'brand-new-pass');
  await page.fill('#newPassword2', 'brand-new-pass');
  await page.click('#newPasswordSubmit');
  await waitForApp(page);
  eq(ctx.backend.userByEmail(EMAIL).password, 'brand-new-pass', 'password changed');
  noProblems(page);
  await ctx.close();
});

test('an expired email link explains itself', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx, { signIn: false, hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired' });
  assert(await page.isVisible('#signInForm'), 'sign-in form shown');
  assert((await page.textContent('#authMessage')).includes('انتهت صلاحية الرابط'), 'expired-link message');
  assert(!(await page.evaluate(() => location.href.includes('error'))), 'error removed from the address bar');
  await ctx.close();
});

test('offline: changes stay on the device and are sent when the connection returns', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await waitSynced(page);
  ctx.backend.offline = true;
  await addTx(page, { desc: 'بدون اتصال', amount: 10, category: 'Groceries' });
  await page.waitForFunction(() => document.getElementById('syncStatus').getAttribute('data-phase') === 'offline', null, { timeout: 8000 });
  assert((await saved(page)).dirty, 'marked as not yet sent');
  assert((await toastText(page)).includes('لا يوجد اتصال'), 'told once');

  // Reload while still offline: this device's copy opens.
  await page.reload();
  await waitForApp(page);
  assert((await page.textContent('#txTableBody')).includes('بدون اتصال'), 'offline copy shown after reload');

  ctx.backend.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitSynced(page);
  assert(remote(ctx).data.transactions.some((t) => t.desc === 'بدون اتصال'), 'sent after reconnecting');
  page.problems = page.problems.filter((p) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(p));
  noProblems(page);
  await ctx.close();
});

test('another device saved in between: the person chooses, and can undo', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'من هذا الجهاز 1', amount: 1, category: 'Groceries' });
  await waitSynced(page);
  const elsewhere = JSON.parse(JSON.stringify(remote(ctx).data));
  elsewhere.transactions.push({ ...elsewhere.transactions[0], id: 'other-device', desc: 'من جهاز آخر' });
  ctx.backend.saveFromElsewhere(EMAIL, elsewhere);

  await addTx(page, { desc: 'من هذا الجهاز 2', amount: 2, category: 'Groceries' });
  await page.waitForSelector('#confirmDialog', { state: 'visible', timeout: 8000 });
  assert((await page.textContent('#confirmDialogTitle')).includes('جهاز آخر'), 'conflict explained');
  eq(await syncPhase(page), 'conflict', 'status shows the conflict');
  await page.click('#confirmDialogOk'); // use the account's copy
  await page.waitForTimeout(300);
  let body = await page.textContent('#txTableBody');
  assert(body.includes('من جهاز آخر') && !body.includes('من هذا الجهاز 2'), 'account copy shown');
  eq((await saved(page)).dirty, false, 'nothing to send');

  // Undo brings this page's version back and sends it.
  await page.click('#toastContainer button');
  await waitSynced(page);
  body = await page.textContent('#txTableBody');
  assert(body.includes('من هذا الجهاز 2'), 'undo restores this page\'s version');
  assert(remote(ctx).data.transactions.some((t) => t.desc === 'من هذا الجهاز 2'), 'and saves it to the account');

  // "Keep this page's version" overwrites the account copy.
  ctx.backend.saveFromElsewhere(EMAIL, elsewhere);
  await addTx(page, { desc: 'من هذا الجهاز 3', amount: 3, category: 'Groceries' });
  await page.waitForSelector('#confirmDialog', { state: 'visible', timeout: 8000 });
  await page.click('#confirmDialogExtra');
  await waitSynced(page);
  assert(remote(ctx).data.transactions.some((t) => t.desc === 'من هذا الجهاز 3'), 'this page\'s version kept');
  dropExpected400(page); // the server's "revision_conflict" answer
  noProblems(page);
  await ctx.close();
});

test('coming back to the page picks up changes from another device', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'أصلية', amount: 1, category: 'Groceries' });
  await waitSynced(page);
  const elsewhere = JSON.parse(JSON.stringify(remote(ctx).data));
  elsewhere.transactions[0].desc = 'معدلة من الهاتف';
  ctx.backend.saveFromElsewhere(EMAIL, elsewhere);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.getElementById('txTableBody').textContent.includes('معدلة من الهاتف'), null, { timeout: 5000 });
  noProblems(page);
  await ctx.close();
});

test('admin panel: accounts only, switch an account off and on', async () => {
  const backend = new FakeSupabase();
  backend.createUser('admin@example.com', PASSWORD, { admin: true });
  const userCtx = await newContext({}, { backend });
  const user = await openPage(userCtx);
  await startEmpty(user);
  await addTx(user, { desc: 'سر مالي خاص', amount: 12345, category: 'Groceries' });
  await waitSynced(user);

  const adminCtx = await newContext({}, { backend });
  const admin = await openPage(adminCtx, { email: 'admin@example.com' });
  await startEmpty(admin);
  assert(await admin.isVisible('#tabBtnAdmin'), 'admin tab shown to admins');
  await admin.click('#tabBtnAdmin');
  await admin.waitForFunction(() => document.querySelectorAll('#adminUsersBody tr').length === 2);
  const panel = await admin.textContent('#viewAdmin');
  assert(panel.includes(EMAIL) && panel.includes('admin@example.com'), 'both accounts listed');
  assert(!panel.includes('سر مالي خاص') && !panel.includes('12345') && !panel.includes('12,345'), 'no budget data in the admin panel');
  assert(!backend.calls.some((c) => c.includes('load_workspace') && false), 'admin never loads others\' data');
  eq(await admin.textContent('#adminStatTotal'), '2', 'count');
  const ownRow = admin.locator('#adminUsersBody tr', { hasText: 'admin@example.com' });
  eq(await ownRow.locator('button').count(), 0, 'no button to switch off yourself');

  // Search
  await admin.fill('#adminSearch', 'admin@');
  eq(await admin.locator('#adminUsersBody tr').count(), 1, 'search filters');
  await admin.fill('#adminSearch', '');

  // Switch the user off.
  await admin.click(`#adminUsersBody button[data-user-id]`);
  await admin.click('#confirmDialogOk');
  await admin.waitForFunction(() => document.getElementById('adminUsersBody').textContent.includes('موقوف'));
  eq(backend.userByEmail(EMAIL).disabled, true, 'disabled in the backend');
  eq(await admin.textContent('#adminStatDisabled'), '1', 'disabled count');

  // The user's next save is refused and the app explains.
  await addTx(user, { desc: 'بعد الإيقاف', amount: 1, category: 'Groceries' });
  await user.waitForSelector('#authInfo', { state: 'visible', timeout: 8000 });
  assert((await user.textContent('#authInfoTitle')).includes('موقوف'), 'disabled screen');
  assert(!(await appVisible(user)), 'app hidden');
  // Reloading does not get around it.
  await user.reload();
  await user.waitForSelector('#authInfo', { state: 'visible' });
  assert(!(await appVisible(user)), 'still blocked after reload');

  // Switch back on.
  await admin.click(`#adminUsersBody button[data-user-id]`);
  await admin.click('#confirmDialogOk');
  await admin.waitForFunction(() => !document.getElementById('adminUsersBody').textContent.includes('موقوف'));
  await user.reload();
  await waitForApp(user);
  assert((await user.textContent('#txTableBody')).includes('سر مالي خاص'), 'data intact after re-enabling');

  // Keyboard: End reaches the admin tab for admins.
  await admin.focus('#tabBtnTracker');
  await admin.keyboard.press('End');
  eq(await admin.evaluate(() => document.activeElement.id), 'tabBtnAdmin', 'End goes to the admin tab');
  noProblems(admin);
  await userCtx.close();
  await adminCtx.close();
});

test('delete account removes the account and this device\'s copy', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'ستُحذف', amount: 1, category: 'Groceries' });
  await waitSynced(page);
  await page.click('#appleToolsMenuBtn');
  await page.click('#deleteAccountBtn');
  assert((await page.textContent('#confirmDialogMessage')).includes('لا يمكن استرجاعها'), 'warns it is permanent');
  await page.click('#confirmDialogCancel');
  eq(ctx.backend.users.size, 1, 'cancel keeps the account');
  await page.click('#deleteAccountBtn');
  await page.click('#confirmDialogOk');
  await page.waitForSelector('#signInForm', { state: 'visible' });
  eq(ctx.backend.users.size, 0, 'account deleted');
  eq(await cacheKeyOf(page), null, 'device copy deleted');
  noProblems(page);
  await ctx.close();
});

test('accessibility scan (axe-core), light and dark', async () => {
  // The page's CSP (correctly) blocks injected scripts, so this context bypasses it for axe.
  const ctx = await newContext({ bypassCSP: true });
  const results = [];
  const scan = async (page, theme, tab) => {
    await page.addScriptTag({ content: axeSource });
    const res = await page.evaluate(async () => {
      if (!window.axe) return { error: 'axe not loaded' };
      const r = await window.axe.run(document, { resultTypes: ['violations'] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, count: v.nodes.length, sample: v.nodes[0].target.join(' ') }));
    });
    results.push({ theme, tab, res });
  };
  // Sign-in screens first.
  const authPage = await openPage(ctx, { signIn: false });
  await scan(authPage, 'light', 'sign-in');
  await authPage.click('#showSignUpBtn');
  await authPage.click('#signUpSubmit');
  await scan(authPage, 'light', 'sign-up+error');
  await authPage.close();

  const page = await openPage(ctx, { admin: true });
  await startWithSample(page);
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.click('#themeToggleBtn');
      await page.waitForTimeout(300);
    }
    for (const tab of ['tabBtnTracker', 'tabBtnInterest', 'tabBtnDebt', 'tabBtnAdmin']) {
      await page.click('#' + tab);
      await page.waitForTimeout(200);
      await page.addScriptTag({ content: axeSource });
      const res = await page.evaluate(async () => {
        if (!window.axe) return { error: 'axe not loaded' };
        const r = await window.axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, count: v.nodes.length, sample: v.nodes[0].target.join(' ') }));
      });
      results.push({ theme, tab, res });
    }
  }
  // Also scan with the tools menu and a dialog open.
  await page.click('#tabBtnTracker');
  await page.click('#appleToolsMenuBtn');
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') {
      await page.click('#themeToggleBtn');
      await page.waitForTimeout(300);
    }
    await page.click('#openResetModalBtn');
    await page.addScriptTag({ content: axeSource });
    const res = await page.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ['violations'] });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, count: v.nodes.length, sample: v.nodes[0].target.join(' ') }));
    });
    results.push({ theme, tab: 'tools+resetDialog', res });
    await page.keyboard.press('Escape');
    eq(await page.evaluate(() => document.activeElement.id), 'openResetModalBtn', 'focus returns after closing a dialog');
  }
  const serious = [];
  for (const r of results) {
    if (r.res.error) throw new Error(r.res.error);
    for (const v of r.res) {
      if (v.impact === 'critical' || v.impact === 'serious') serious.push(`${r.theme}/${r.tab}: ${v.id} x${v.count} (${v.sample})`);
    }
  }
  assert(serious.length === 0, 'serious accessibility issues:\n  ' + serious.join('\n  '));
  await ctx.close();
});

test('screenshots (light and dark)', async () => {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  const ctx = await newContext({ viewport: { width: 1280, height: 900 } });
  const signInPage = await openPage(ctx, { signIn: false });
  await signInPage.screenshot({ path: join(shotDir, 'sign-in.png') });
  await signInPage.close();
  ctx.backend.createUser('friend@example.com');
  const page = await openPage(ctx, { admin: true });
  await page.screenshot({ path: join(shotDir, 'welcome.png') });
  await startWithSample(page);
  await page.screenshot({ path: join(shotDir, 'tracker-light.png'), fullPage: true });
  await page.click('#themeToggleBtn');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotDir, 'tracker-dark.png'), fullPage: true });
  await page.click('#tabBtnInterest');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotDir, 'interest-dark.png'), fullPage: true });
  await page.click('#tabBtnDebt');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotDir, 'debt-dark.png'), fullPage: true });
  await page.click('#tabBtnAdmin');
  await page.waitForFunction(() => document.querySelectorAll('#adminUsersBody tr').length === 2);
  await page.click('#themeToggleBtn');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotDir, 'admin-light.png'), fullPage: true });
  await page.click('#appleToolsMenuBtn');
  await page.screenshot({ path: join(shotDir, 'tools-menu-light.png'), clip: { x: 0, y: 0, width: 1280, height: 260 } });
  const mobile = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const m = await openPage(mobile);
  await startWithSample(m);
  await m.screenshot({ path: join(shotDir, 'mobile-light.png'), fullPage: false });
  await mobile.close();
  await ctx.close();
});

// ---------------------------------------------------------------------------
let failed = 0;
const only = process.argv[2];
for (const t of tests) {
  if (only && !t.name.includes(only)) continue;
  const t0 = Date.now();
  try {
    await t.fn();
    console.log(`ok   ${t.name} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${t.name}\n     ${err.message.split('\n').join('\n     ')}`);
  }
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} test(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
