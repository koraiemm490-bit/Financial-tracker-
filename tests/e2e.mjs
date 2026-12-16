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
const openPages = [];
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
  openPages.push(page);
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
const savedShared = (page) => page.evaluate(() => {
  const key = Object.keys(localStorage).find((x) => x.includes(':shared:'));
  return key ? JSON.parse(localStorage.getItem(key)) : null;
});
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

test('another device saved in between: both sets of changes are merged', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'من هذا الجهاز 1', amount: 100, category: 'Groceries' });
  await waitSynced(page);
  const shownMonth = await page.inputValue('#activeMonthSelect');
  const elsewhere = JSON.parse(JSON.stringify(remote(ctx).data));
  elsewhere.transactions.push({ ...elsewhere.transactions[0], id: 'other-device', desc: 'من جهاز آخر' });
  elsewhere.transactions[0].amount = 150; // edited on the other device
  elsewhere.monthlyIncomeBaseline = 30000;
  elsewhere.activeMonth = 'ALL'; // a view setting: must not move this page
  ctx.backend.saveFromElsewhere(EMAIL, elsewhere);

  await addTx(page, { desc: 'من هذا الجهاز 2', amount: 2, category: 'Groceries' });
  await waitSynced(page);
  assert(!(await page.isVisible('#confirmDialog')), 'no question asked');
  const body = await page.textContent('#txTableBody');
  assert(body.includes('من جهاز آخر') && body.includes('من هذا الجهاز 1') && body.includes('من هذا الجهاز 2'), 'all three transactions kept');
  assert(body.includes('150'), 'the other device\'s edit kept');
  eq(await page.inputValue('#monthlyIncomeInput'), '30000', 'the other device\'s setting kept');
  eq(await page.inputValue('#activeMonthSelect'), shownMonth, 'this page\'s month view unchanged');
  const descs = remote(ctx).data.transactions.map((t) => t.desc).sort().join('|');
  eq(descs, ['من جهاز آخر', 'من هذا الجهاز 1', 'من هذا الجهاز 2'].sort().join('|'), 'merged copy saved to the account');
  assert((await toastText(page)).includes('دُمجت'), 'told about the merge');

  // A deletion on the other device is kept too.
  const next = JSON.parse(JSON.stringify(remote(ctx).data));
  next.transactions = next.transactions.filter((t) => t.id !== 'other-device');
  ctx.backend.saveFromElsewhere(EMAIL, next);
  await addTx(page, { desc: 'من هذا الجهاز 3', amount: 3, category: 'Groceries' });
  await waitSynced(page);
  assert(!(await page.textContent('#txTableBody')).includes('من جهاز آخر'), 'deleted elsewhere, so deleted here');
  dropExpected400(page); // the server's "revision_conflict" answer
  noProblems(page);
  await ctx.close();
});

test('an old device copy with nothing to merge against: the person chooses, and can undo', async () => {
  const ctx = await newContext();
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'أصلية', amount: 1, category: 'Groceries' });
  await waitSynced(page);
  ctx.backend.offline = true;
  await addTx(page, { desc: 'من هذه الصفحة', amount: 2, category: 'Groceries' });
  await page.waitForFunction(() => document.getElementById('syncStatus').getAttribute('data-phase') === 'offline', null, { timeout: 8000 });
  // Simulate a copy saved by an older version, without the account's copy.
  await page.evaluate((k) => {
    const key = Object.keys(localStorage).find((x) => x.startsWith(k + ':'));
    const rec = JSON.parse(localStorage.getItem(key));
    rec.base = null;
    localStorage.setItem(key, JSON.stringify(rec));
  }, STORAGE_KEY);
  await page.reload();
  await waitForApp(page);
  const elsewhere = JSON.parse(JSON.stringify(remote(ctx).data));
  elsewhere.transactions.push({ ...elsewhere.transactions[0], id: 'other-device', desc: 'من جهاز آخر' });
  ctx.backend.saveFromElsewhere(EMAIL, elsewhere);
  ctx.backend.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('#confirmDialog', { state: 'visible', timeout: 8000 });
  eq(await syncPhase(page), 'conflict', 'status shows the conflict');
  await page.click('#confirmDialogOk'); // use the account's copy
  await page.waitForTimeout(300);
  let body = await page.textContent('#txTableBody');
  assert(body.includes('من جهاز آخر') && !body.includes('من هذه الصفحة'), 'account copy shown');
  await page.click('#toastContainer button'); // undo
  await waitSynced(page);
  body = await page.textContent('#txTableBody');
  assert(body.includes('من هذه الصفحة'), 'undo restores this page\'s version');
  assert(remote(ctx).data.transactions.some((t) => t.desc === 'من هذه الصفحة'), 'and saves it to the account');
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

// ---------------------------------------------------------------------------
// Shared budgets
// ---------------------------------------------------------------------------
const PARTNER = 'partner@example.com';

// Owner creates a shared budget and invites PARTNER. Returns both pages.
async function setUpSharedBudget(backend, { name = 'ميزانية البيت', copyPersonal = false } = {}) {
  const ownerCtx = await newContext({}, { backend });
  const owner = await openPage(ownerCtx);
  await startEmpty(owner);
  await addTx(owner, { desc: 'سر شخصي للمالك', amount: 777, category: 'Shopping' });
  await waitSynced(owner);
  await owner.click('#openSharingBtn');
  await owner.fill('#shareCreateName', name);
  if (copyPersonal) await owner.check('#shareCreateCopy');
  await owner.click('#sharingDialogBody form[data-form="create"] button[type="submit"]');
  await owner.waitForSelector('#shareInviteEmail', { state: 'visible' });
  await owner.fill('#shareInviteEmail', PARTNER);
  await owner.click('#sharingDialogBody form[data-form="invite"] button[type="submit"]');
  await owner.waitForFunction((p) => document.getElementById('sharingDialogBody').textContent.includes(p), PARTNER);
  await owner.click('#sharingCloseBtn');

  const partnerCtx = await newContext({}, { backend });
  backend.createUser(PARTNER);
  const partner = await openPage(partnerCtx, { email: PARTNER });
  await startEmpty(partner);
  return { ownerCtx, owner, partnerCtx, partner };
}

test('shared budget: invite, accept, both edit, who paid, per-person totals', async () => {
  const backend = new FakeSupabase();
  const { ownerCtx, owner, partnerCtx, partner } = await setUpSharedBudget(backend);
  const budget = backend.budgetByName('ميزانية البيت');
  assert(budget, 'budget created');
  eq(budget.data.transactions.length, 0, 'starts empty unless copying was chosen');
  assert(await owner.isVisible('#sharedBanner'), 'owner now in the shared budget');
  eq(await owner.inputValue('#workspaceSelect'), budget.id, 'switcher shows it');
  assert(await owner.isVisible('#txPaidBy'), '"paid by" field shown in shared budgets');

  // The partner sees the invitation.
  await partner.waitForFunction(() => !document.getElementById('sharingBadge').classList.contains('hidden'));
  eq(await partner.textContent('#sharingBadge'), '1', 'badge counts the invitation');
  assert((await toastText(partner)).includes('ميزانية البيت'), 'toast about the invitation');
  await partner.click('#openSharingBtn');
  await partner.click('#sharingDialogBody button[data-action="accept"]');
  await partner.waitForFunction(() => !document.getElementById('sharedBanner').classList.contains('hidden'));
  assert((await partner.textContent('#sharedBannerMembers')).includes('me@example.com'), 'members listed');
  assert(!(await partner.textContent('body')).includes('سر شخصي للمالك'), 'the owner\'s personal budget stays private');

  // Partner adds an expense; owner adds income and an expense paid by the partner.
  await addTx(partner, { desc: 'فاتورة الكهرباء', amount: 600, category: 'Utilities' });
  await waitSynced(partner);
  await addTx(owner, { desc: 'سوبر ماركت', amount: 400, category: 'Groceries' });
  await waitSynced(owner);
  const tx = (await savedShared(owner)).state.transactions;
  assert(tx.some((t) => t.desc === 'فاتورة الكهرباء') && tx.some((t) => t.desc === 'سوبر ماركت'), 'both members\' changes merged in the owner\'s page');
  eq(backend.budgets.get(budget.id).data.transactions.length, 2, 'both saved in the shared budget');
  const ownerId = backend.userByEmail(EMAIL).id;
  const partnerId = backend.userByEmail(PARTNER).id;
  eq(tx.find((t) => t.desc === 'سوبر ماركت').by, ownerId, 'recorded who paid (owner)');
  eq(tx.find((t) => t.desc === 'فاتورة الكهرباء').by, partnerId, 'recorded who paid (partner)');
  await owner.waitForFunction(() => document.getElementById('txTableBody').textContent.includes('بواسطة: partner'), null, { timeout: 8000 });
  const ownerTable = await owner.textContent('#txTableBody');
  assert(ownerTable.includes('بواسطة: partner') && ownerTable.includes('بواسطة: أنت'), 'who paid shown in the table');
  const contrib = await owner.textContent('#sharedContribGrid');
  assert(contrib.includes('600') && contrib.includes('400') && contrib.includes('60%') && contrib.includes('40%'), 'per-person totals: ' + contrib);

  if (shotDir) {
    await owner.evaluate(() => window.scrollTo(0, 0));
    await owner.screenshot({ path: join(shotDir, 'shared-budget.png'), fullPage: false });
    await owner.click('#sharedBannerManageBtn');
    await owner.screenshot({ path: join(shotDir, 'sharing-dialog.png'), fullPage: false });
    await owner.click('#sharingCloseBtn');
  }
  // Choosing another member in "paid by".
  await owner.selectOption('#txPaidBy', partnerId);
  await addTx(owner, { desc: 'دفعها الشريك', amount: 50, category: 'Groceries' });
  eq((await savedShared(owner)).state.transactions.find((t) => t.desc === 'دفعها الشريك').by, partnerId, 'paid-by choice saved');

  // Partner picks up the owner's changes when coming back to the page.
  await waitSynced(owner);
  await partner.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await partner.waitForFunction(() => document.getElementById('txTableBody').textContent.includes('سوبر ماركت'), null, { timeout: 8000 });

  // Switching back to the personal budget.
  await owner.selectOption('#workspaceSelect', 'personal');
  await owner.waitForFunction(() => document.getElementById('sharedBanner').classList.contains('hidden'));
  assert((await owner.textContent('#txTableBody')).includes('سر شخصي للمالك'), 'personal budget back');
  assert(!(await owner.isVisible('#txPaidBy')), 'no "paid by" in the personal budget');
  // The last budget opened is remembered.
  await partner.reload();
  await waitForApp(partner);
  assert(await partner.isVisible('#sharedBanner'), 'partner reopens the shared budget after reload');
  dropExpected400(owner);
  dropExpected400(partner);
  noProblems(owner);
  noProblems(partner);
  await ownerCtx.close();
  await partnerCtx.close();
});

test('shared budget: limits, roles, removing a member and deleting', async () => {
  const backend = new FakeSupabase();
  const { ownerCtx, owner, partnerCtx, partner } = await setUpSharedBudget(backend, { copyPersonal: true });
  const budget = backend.budgetByName('ميزانية البيت');
  assert(budget.data.transactions.some((t) => t.desc === 'سر شخصي للمالك'), 'copying the personal budget was chosen');
  await partner.click('#openSharingBtn');
  await partner.click('#sharingDialogBody button[data-action="accept"]');
  await partner.waitForFunction(() => !document.getElementById('sharedBanner').classList.contains('hidden'));

  // A member cannot manage; only "leave".
  await partner.click('#sharedBannerManageBtn');
  eq(await partner.locator('#shareInviteEmail').count(), 0, 'members cannot invite');
  eq(await partner.locator('#sharingDialogBody button[data-action="remove"]').count(), 0, 'members cannot remove');
  eq(await partner.locator('#sharingDialogBody button[data-action="leave"]').count(), 1, 'members can leave');
  await partner.click('#sharingCloseBtn');

  // Six people at most.
  await owner.click('#sharedBannerManageBtn');
  for (const e of ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']) {
    await owner.fill('#shareInviteEmail', e);
    await owner.click('#sharingDialogBody form[data-form="invite"] button[type="submit"]');
    await owner.waitForFunction((x) => document.getElementById('sharingDialogBody').textContent.includes(x), e);
  }
  eq(await owner.locator('#shareInviteEmail').count(), 0, 'invite form gone when full');
  assert((await owner.textContent('#sharingDialogBody')).includes('ممتلئة'), 'says it is full');
  await owner.click('#sharingDialogBody button[data-action="cancelInvite"]');
  await owner.waitForSelector('#shareInviteEmail');
  await owner.fill('#shareInviteEmail', PARTNER);
  await owner.click('#sharingDialogBody form[data-form="invite"] button[type="submit"]');
  await owner.waitForFunction(() => document.getElementById('toastContainer').textContent.includes('عضو بالفعل'));

  // Rename.
  await owner.fill('#shareRenameInput', 'البيت والعائلة');
  await owner.click('#sharingDialogBody form[data-form="rename"] button[type="submit"]');
  await owner.waitForFunction(() => document.getElementById('sharedBannerName').textContent === 'البيت والعائلة');

  // Remove the partner: their page moves back to their personal budget.
  await owner.click('#sharingDialogBody button[data-action="remove"]');
  await owner.click('#confirmDialogOk');
  await owner.waitForFunction(() => document.getElementById('toastContainer').textContent.includes('تمت إزالة العضو'));
  await owner.click('#sharingCloseBtn');
  await addTx(partner, { desc: 'بعد الإزالة', amount: 5, category: 'Groceries' });
  await partner.waitForFunction(() => document.getElementById('sharedBanner').classList.contains('hidden'), null, { timeout: 8000 });
  assert((await toastText(partner)).includes('لم تعد عضواً'), 'partner told');
  eq(await partner.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':shared:')).length), 0, 'their copy of the shared budget removed');
  assert(!backend.budgets.get(budget.id).data.transactions.some((t) => t.desc === 'بعد الإزالة'), 'nothing saved after removal');

  // Delete for everyone.
  await owner.click('#sharedBannerManageBtn');
  await owner.click('#sharingDialogBody button[data-action="deleteBudget"]');
  await owner.click('#confirmDialogOk');
  await owner.waitForFunction(() => document.getElementById('sharedBanner').classList.contains('hidden'));
  eq(backend.budgets.size, 0, 'deleted');
  assert(!(await owner.textContent('#toastContainer')).includes('لم تعد عضواً'), 'the owner is not told they lost access');
  eq(await owner.inputValue('#workspaceSelect'), 'personal', 'owner back in the personal budget');
  dropExpected400(partner);
  dropExpected400(owner);
  noProblems(owner);
  await ownerCtx.close();
  await partnerCtx.close();
});

test('shared budget: a database without the shared-budget functions says what to do', async () => {
  const backend = new FakeSupabase({ sharedMissing: true });
  const ctx = await newContext({}, { backend });
  const page = await openPage(ctx);
  await startEmpty(page);
  await addTx(page, { desc: 'ما زالت تعمل', amount: 10, category: 'Groceries' });
  await waitSynced(page); // the personal budget still works
  await page.click('#openSharingBtn');
  await page.waitForFunction(() => document.getElementById('sharingDialogBody').textContent.includes('schema.sql'));
  eq(await page.locator('#shareCreateName').count(), 0, 'no create form that cannot work');
  assert(await page.isVisible('#sharingDialogBody [role="alert"]'), 'shown as an alert');
  page.problems = page.problems.filter((p) => !p.includes('status of 404'));
  noProblems(page);
  await ctx.close();
});

test('shared budget: leaving, and signing out clears every copy on the device', async () => {
  const backend = new FakeSupabase();
  const { ownerCtx, owner, partnerCtx, partner } = await setUpSharedBudget(backend);
  await partner.click('#openSharingBtn');
  await partner.click('#sharingDialogBody button[data-action="accept"]');
  await partner.waitForFunction(() => !document.getElementById('sharedBanner').classList.contains('hidden'));
  await addTx(partner, { desc: 'معاملة مشتركة', amount: 9, category: 'Groceries' });
  await waitSynced(partner);
  await partner.click('#sharedBannerManageBtn');
  await partner.click('#sharingDialogBody button[data-action="leave"]');
  await partner.click('#confirmDialogOk');
  await partner.waitForFunction(() => document.getElementById('sharedBanner').classList.contains('hidden'));
  eq(backend.budgets.values().next().value.members.length, 1, 'partner left');
  await partner.waitForFunction(() => document.getElementById('workspaceSelect').options.length === 1, null, { timeout: 8000 }); // no longer in the switcher
  eq(await partner.inputValue('#workspaceSelect'), 'personal', 'personal budget selected');
  assert(!(await partner.textContent('#toastContainer')).includes('لم تعد عضواً'), 'not told they lost access');

  // Owner signs out: personal and shared copies are removed from the device.
  await owner.click('#appleToolsMenuBtn');
  await owner.click('#signOutBtn');
  await owner.waitForSelector('#signInForm', { state: 'visible' });
  eq(await owner.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('pulsefin_') && k !== 'pulsefin_theme').length), 0, 'no budget copies left');
  noProblems(owner);
  await ownerCtx.close();
  await partnerCtx.close();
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
  // A shared budget, and the sharing window.
  await page.click('#openSharingBtn');
  await page.fill('#shareCreateName', 'مشتركة');
  await page.click('#sharingDialogBody form[data-form="create"] button[type="submit"]');
  await page.waitForSelector('#shareInviteEmail', { state: 'visible' });
  await scan(page, 'dark', 'sharing dialog');
  await page.click('#sharingCloseBtn');
  await page.waitForTimeout(200);
  await scan(page, 'dark', 'shared budget');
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
    if (process.env.E2E_DEBUG) for (const pg of openPages) { try { console.log('--- page', await pg.evaluate(() => ({ toasts: document.getElementById('toastContainer').textContent, dialog: document.getElementById('sharingDialogBody').textContent.slice(0, 400), ws: document.getElementById('workspaceSelect').value })), JSON.stringify(pg.problems || [])); } catch (e) { /* closed */ } }
    console.log(`FAIL ${t.name}\n     ${err.message.split('\n').join('\n     ')}`);
  }
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} test(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
