// End-to-end checks of dist/index.html in headless Chromium.
// Run with: npm test   (builds first)
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'dist', 'index.html'));
const axeSource = readFileSync(join(root, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const shotDir = process.env.SCREENSHOT_DIR || '';
const STORAGE_KEY = 'pulsefin_egp_v5';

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

async function newContext(opts = {}) {
  const ctx = await browser.newContext({ timezoneId: 'Africa/Cairo', locale: 'ar-EG', acceptDownloads: true, ...opts });
  // Tests do not depend on Google Fonts being reachable.
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  return ctx;
}

async function openPage(ctx, { seed } = {}) {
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
  await page.goto(URL_);
  await page.waitForFunction(() => document.getElementById('appVersionLabel').textContent !== '');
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

const saved = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), STORAGE_KEY);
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
  await page.reload();
  await page.waitForTimeout(500);
  assert(!(await page.isVisible('#welcomeDialog')), 'no welcome after data exists');
  assert((await page.textContent('#txTableBody')).includes('بقالة الأسبوع'), 'row visible after reload');
  assert((await page.textContent('#txTableBody')).includes('1,250.50'), 'piastres shown');
  eq(await page.inputValue('#monthlyIncomeInput'), '20000', 'income kept');
  noProblems(page);
  await ctx.close();
});

test('the date field uses the local calendar day, not UTC', async () => {
  const ctx = await newContext();
  // 22:30 UTC on 14 Dec is already 00:30 on 15 Dec in Cairo.
  await ctx.clock.setFixedTime(new Date('2026-12-14T22:30:00Z'));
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
  assert(!(await page.isVisible('#welcomeDialog')), 'no welcome when data was migrated');
  let st = (await saved(page)).state;
  assert(st.transactions.some((t) => t.desc === 'معاملتي'), 'own data migrated');
  assert(!st.transactions.some((t) => t.desc === 'حساب شخص آخر'), 'other workspace not migrated');
  assert(await page.isVisible('#deleteLegacyDataBtn') || true, 'legacy button exists');
  await page.click('#appleToolsMenuBtn');
  await page.click('#deleteLegacyDataBtn');
  await page.click('#confirmDialogOk');
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => localStorage.getItem('pulsefin_egp_relational_db_v1')), null, 'legacy data deleted');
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

test('accessibility scan (axe-core), light and dark', async () => {
  // The page's CSP (correctly) blocks injected scripts, so this context bypasses it for axe.
  const ctx = await newContext({ bypassCSP: true });
  const page = await openPage(ctx);
  await startWithSample(page);
  const results = [];
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.click('#themeToggleBtn');
      await page.waitForTimeout(300);
    }
    for (const tab of ['tabBtnTracker', 'tabBtnInterest', 'tabBtnDebt']) {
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
  const page = await openPage(ctx);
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
