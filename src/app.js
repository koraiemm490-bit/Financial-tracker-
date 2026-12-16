    (function () {
      'use strict';

      // Chart.js is bundled into this page at build time. If it is ever missing,
      // the app keeps working and shows a short note in place of each chart.
      const CHARTS_AVAILABLE = typeof window.Chart === 'function';
      const APP_VERSION = '6.1.0';
      const SCHEMA_VERSION = 5;
      const STORAGE_KEY = 'pulsefin_egp_v5';
      // Keys written by earlier versions; read once for migration, never written.
      const LEGACY_DB_KEY = 'pulsefin_egp_relational_db_v1';
      const LEGACY_STATE_KEY = 'pulsefin_egp_arabic_suite_v4';
      const LEGACY_THEME_FLAG_KEY = 'pulsefin_option2_nile_theme_applied_v1';
      const LIMITS = {
        amount: 1e10,
        apr: 100,
        rate: 100,
        inflation: 100,
        months: 360,
        transactions: 20000,
        debts: 500,
        categories: 100,
        quickTemplates: 50
      };

      const CATEGORY_LABELS = {
        'Housing': 'السكن والإيجار',
        'Groceries': 'البقالة والسلع الغذائية',
        'Utilities': 'المرافق والاتصالات والإنترنت',
        'Transport': 'المواصلات والتنقل',
        'Dining': 'المطاعم والكافيهات',
        'Subscriptions': 'الاشتراكات الرقمية',
        'Shopping': 'التسوق والمشتريات',
        'Debt Repayment': 'سداد الديون والأقساط',
        'Savings': 'الادخار والشهادات',
        'Salary': 'الراتب والدخل'
      };

      const BUCKET_LABELS = {
        'Need': 'أساسيات',
        'Want': 'رغبات',
        'Savings/Debt': 'ادخار وديون',
        'Income': 'دخل (+)'
      };

      const METHOD_LABELS = {
        'Card': 'بطاقة بنكية',
        'Cash': 'نقدي (كاش)',
        'Bank Transfer': 'إنستا باي / تحويل بنكي',
        'Wallet': 'محفظة إلكترونية'
      };

      const ARABIC_MONTHS = {
        '01': 'يناير',
        '02': 'فبراير',
        '03': 'مارس',
        '04': 'أبريل',
        '05': 'مايو',
        '06': 'يونيو',
        '07': 'يوليو',
        '08': 'أغسطس',
        '09': 'سبتمبر',
        '10': 'أكتوبر',
        '11': 'نوفمبر',
        '12': 'ديسمبر'
      };

      const DEFAULT_CATEGORIES = [
        { name: 'Housing', bucket: 'Need', cap: 9500 },
        { name: 'Groceries', bucket: 'Need', cap: 6500 },
        { name: 'Utilities', bucket: 'Need', cap: 2000 },
        { name: 'Transport', bucket: 'Need', cap: 1800 },
        { name: 'Dining', bucket: 'Want', cap: 2500 },
        { name: 'Subscriptions', bucket: 'Want', cap: 1200 },
        { name: 'Shopping', bucket: 'Want', cap: 2500 },
        { name: 'Debt Repayment', bucket: 'Savings/Debt', cap: 4500 },
        { name: 'Savings', bucket: 'Savings/Debt', cap: 4500 }
      ];

      function getDefaultQuickTemplates() {
        return [
          { id: 'qt-1', label: 'إنترنت WE', type: 'expense', category: 'Utilities', bucket: 'Need', method: 'Wallet', amount: 650, desc: 'فاتورة إنترنت WE وموبايل' },
          { id: 'qt-2', label: 'سوبر ماركت', type: 'expense', category: 'Groceries', bucket: 'Need', method: 'Card', amount: 1200, desc: 'مشتريات سوبر ماركت وبقالة' },
          { id: 'qt-3', label: 'مواصلات', type: 'expense', category: 'Transport', bucket: 'Need', method: 'Wallet', amount: 250, desc: 'مواصلات وتنقل يومي' },
          { id: 'qt-4', label: 'كافيه', type: 'expense', category: 'Dining', bucket: 'Want', method: 'Card', amount: 450, desc: 'كافيه ومطعم' }
        ];
      }

      // =========================================================================
      // Dates: always the device's local calendar, never UTC
      // =========================================================================
      function pad2(n) { return String(n).padStart(2, '0'); }

      function toLocalIsoDate(d) {
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      }

      function todayLocal() { return toLocalIsoDate(new Date()); }

      function currentYm() { return todayLocal().slice(0, 7); }

      function shiftYm(ym, delta) {
        const p = String(ym).split('-');
        const d = new Date(Number(p[0]), Number(p[1]) - 1 + delta, 1);
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
      }

      function daysInYm(ym) {
        const p = String(ym).split('-');
        return new Date(Number(p[0]), Number(p[1]), 0).getDate();
      }

      function isValidYm(ym) {
        if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) return false;
        const m = Number(String(ym).slice(5, 7));
        return m >= 1 && m <= 12;
      }

      function isValidIsoDate(s) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
        const p = String(s).split('-').map(Number);
        const d = new Date(p[0], p[1] - 1, p[2]);
        return d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2];
      }

      // Number of calendar months from fromYm to toYm, both included.
      function monthSpan(fromYm, toYm) {
        const a = String(fromYm).split('-').map(Number);
        const b = String(toYm).split('-').map(Number);
        return Math.max(1, (b[0] - a[0]) * 12 + (b[1] - a[1]) + 1);
      }

      function newId(prefix) {
        const rnd = (window.crypto && typeof window.crypto.randomUUID === 'function')
          ? window.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
          : Math.random().toString(36).slice(2, 14);
        return prefix + '-' + Date.now().toString(36) + '-' + rnd;
      }

      function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

      // =========================================================================
      // State shape
      // =========================================================================
      function getEmptyState() {
        const ym = currentYm();
        return {
          schemaVersion: SCHEMA_VERSION,
          currency: 'EGP',
          isSample: false,
          lastBackupAt: '',
          quickTemplates: getDefaultQuickTemplates(),
          theme: 'light',
          trackerSubView: 'daily',
          budgetMode: '503020',
          activeMonth: ym,
          compareMonthA: ym,
          compareMonthB: shiftYm(ym, -1),
          monthlyIncomeBaseline: 0,
          categories: deepClone(DEFAULT_CATEGORIES),
          transactions: [],
          compound: { principal: 50000, monthly: 4000, rate: 22, freq: 12, months: 24, inflation: 12 },
          loan: { balance: 65000, apr: 26.5, payment: 2200, extra: 1000 },
          debtExtraBudget: 2000,
          debts: []
        };
      }

      // Example data, dated relative to today so it always looks current.
      // Each row: [day of month, type, description, category, bucket, payment method, amount]
      const SAMPLE_MONTHS = [
        [ // two months ago
          [1, 'income', 'الراتب الشهري الأساسي', 'Salary', 'Income', 'Bank Transfer', 33500],
          [2, 'expense', 'إيجار السكن الشهري', 'Housing', 'Need', 'Bank Transfer', 9000],
          [6, 'expense', 'مشتريات البقالة واللحوم', 'Groceries', 'Need', 'Card', 5600],
          [8, 'expense', 'فواتير الكهرباء والإنترنت', 'Utilities', 'Need', 'Wallet', 2100],
          [11, 'expense', 'تنقلات وسفر الساحل', 'Transport', 'Need', 'Wallet', 1600],
          [15, 'expense', 'مطاعم وكافيهات على البحر', 'Dining', 'Want', 'Card', 2700],
          [17, 'expense', 'اشتراكات تطبيقات وخدمات رقمية', 'Subscriptions', 'Want', 'Card', 1100],
          [20, 'expense', 'تسوق ومستلزمات شخصية', 'Shopping', 'Want', 'Card', 2300],
          [24, 'expense', 'سداد الأقساط الشهرية', 'Debt Repayment', 'Savings/Debt', 'Bank Transfer', 3800],
          [28, 'expense', 'ادخار شهري', 'Savings', 'Savings/Debt', 'Bank Transfer', 3200]
        ],
        [ // last month
          [1, 'income', 'الراتب الشهري الأساسي', 'Salary', 'Income', 'Bank Transfer', 35000],
          [2, 'expense', 'إيجار السكن وصيانة العقار', 'Housing', 'Need', 'Bank Transfer', 9000],
          [5, 'expense', 'مشتريات السوبر ماركت والسلع التموينية', 'Groceries', 'Need', 'Card', 5950],
          [7, 'expense', 'باقة الإنترنت وفاتورة الكهرباء والمياه', 'Utilities', 'Need', 'Wallet', 1900],
          [9, 'expense', 'مواصلات وتنقلات داخلية', 'Transport', 'Need', 'Wallet', 1500],
          [12, 'expense', 'عشاء عائلي وكافيهات', 'Dining', 'Want', 'Card', 2450],
          [14, 'expense', 'اشتراكات الخدمات السحابية والمنصات', 'Subscriptions', 'Want', 'Card', 950],
          [18, 'expense', 'مشتريات منزلية وإكسسوارات', 'Shopping', 'Want', 'Card', 2800],
          [21, 'expense', 'سداد قسط البطاقة الائتمانية', 'Debt Repayment', 'Savings/Debt', 'Bank Transfer', 4000],
          [25, 'expense', 'إيداع في حساب الادخار', 'Savings', 'Savings/Debt', 'Bank Transfer', 3500]
        ],
        [ // this month (only days up to today are used)
          [1, 'income', 'الراتب الشهري الأساسي', 'Salary', 'Income', 'Bank Transfer', 35000],
          [2, 'expense', 'إيجار السكن وصيانة العقار', 'Housing', 'Need', 'Bank Transfer', 9000],
          [4, 'expense', 'مشتريات البقالة والمنزل الأسبوعية', 'Groceries', 'Need', 'Card', 5400],
          [6, 'expense', 'الإنترنت الأرضي وفواتير الكهرباء والموبايل', 'Utilities', 'Need', 'Wallet', 1750],
          [8, 'expense', 'رحلات التنقل اليومية والمواصلات', 'Transport', 'Need', 'Wallet', 1350],
          [10, 'expense', 'كافيه ومطعم في عطلة نهاية الأسبوع', 'Dining', 'Want', 'Card', 1850],
          [11, 'expense', 'اشتراكات رقمية والتخزين السحابي', 'Subscriptions', 'Want', 'Card', 950],
          [12, 'expense', 'ملابس ومستلزمات إلكترونية', 'Shopping', 'Want', 'Card', 2100],
          [13, 'expense', 'دفعة سداد البطاقة الائتمانية والأقساط', 'Debt Repayment', 'Savings/Debt', 'Bank Transfer', 4200],
          [14, 'expense', 'تحويل لصندوق الطوارئ وشهادة الادخار', 'Savings', 'Savings/Debt', 'Bank Transfer', 4000]
        ]
      ];

      function buildSampleState() {
        const s = getEmptyState();
        const ym0 = currentYm();
        const months = [shiftYm(ym0, -2), shiftYm(ym0, -1), ym0];
        const todayDay = new Date().getDate();
        s.isSample = true;
        s.monthlyIncomeBaseline = 35000;
        SAMPLE_MONTHS.forEach(function (rows, idx) {
          const ym = months[idx];
          rows.forEach(function (r) {
            if (idx === 2 && r[0] > todayDay) return;
            s.transactions.push({
              id: newId('tx'),
              type: r[1],
              date: ym + '-' + pad2(Math.min(r[0], daysInYm(ym))),
              desc: r[2],
              category: r[3],
              bucket: r[4],
              method: r[5],
              amount: r[6]
            });
          });
        });
        s.transactions.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
        s.debts = [
          { id: newId('debt'), name: 'بطاقة ائتمان', balance: 32000, apr: 28.5, minPay: 1100 },
          { id: newId('debt'), name: 'تقسيط مشتريات استهلاكية', balance: 14500, apr: 21.0, minPay: 650 },
          { id: newId('debt'), name: 'قرض شخصي بنكي', balance: 55000, apr: 18.5, minPay: 1650 }
        ];
        s.activeMonth = ym0;
        s.compareMonthA = months[1];
        s.compareMonthB = months[0];
        return s;
      }

      let state = null;
      let editingTxId = null;
      let editingDebtId = null;
      const charts = {
        spendingDoughnut: null,
        budgetVsActual: null,
        momComparison: null,
        compound: null,
        loanAmort: null,
        debtStrategy: null
      };

      // =========================================================================
      // Validation of stored and imported data
      // Out-of-range numbers are clamped to the nearest allowed value. Rows that
      // cannot be repaired (no valid date or amount) are dropped and counted.
      // =========================================================================
      const EXPENSE_BUCKETS = ['Need', 'Want', 'Savings/Debt'];
      const ALLOWED_METHODS = ['Card', 'Cash', 'Bank Transfer', 'Wallet'];

      function clampNum(v, min, max) {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        if (!Number.isFinite(n)) return null;
        return Math.min(max, Math.max(min, n));
      }

      function clampOr(v, min, max, fallback) {
        const n = clampNum(v, min, max);
        return n === null ? fallback : n;
      }

      function roundMoney(n) { return Math.round(n * 100) / 100; }

      function cleanText(v, maxLen) {
        return String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, maxLen);
      }

      function cleanId(v) {
        return String(v == null ? '' : v).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      }

      function categoryBucket(categoryName, categories) {
        const cat = (categories || []).find(function (c) { return c.name === categoryName; });
        return cat ? cat.bucket : 'Need';
      }

      // Income always sits in the Income bucket; expenses never do.
      function reconcileTxKind(type, bucket, category, categories) {
        if (type === 'income') return { type: 'income', bucket: 'Income' };
        if (EXPENSE_BUCKETS.indexOf(bucket) !== -1) return { type: 'expense', bucket: bucket };
        return { type: 'expense', bucket: categoryBucket(category, categories) };
      }

      // Account id of the member who paid (shared budgets), or undefined.
      function cleanMemberId(v) {
        return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : undefined;
      }

      function normalizeState(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        if (!Array.isArray(raw.transactions)) return null;
        const out = getEmptyState();
        let skipped = 0;
        const seenIds = {};
        function uniqueId(v, prefix) {
          let id = cleanId(v);
          if (!id || seenIds[id]) id = newId(prefix);
          seenIds[id] = true;
          return id;
        }

        out.theme = raw.theme === 'dark' ? 'dark' : 'light';
        out.isSample = raw.isSample === true;
        out.lastBackupAt = (typeof raw.lastBackupAt === 'string' && !isNaN(Date.parse(raw.lastBackupAt))) ? raw.lastBackupAt : '';
        out.trackerSubView = ['daily', 'mom', 'all'].indexOf(raw.trackerSubView) !== -1 ? raw.trackerSubView : 'daily';
        out.budgetMode = raw.budgetMode === 'zerobased' ? 'zerobased' : '503020';
        if (raw.activeMonth === 'ALL' || isValidYm(raw.activeMonth)) out.activeMonth = raw.activeMonth;
        if (isValidYm(raw.compareMonthA)) out.compareMonthA = raw.compareMonthA;
        if (isValidYm(raw.compareMonthB)) out.compareMonthB = raw.compareMonthB;
        out.monthlyIncomeBaseline = clampOr(raw.monthlyIncomeBaseline, 0, LIMITS.amount, 0);

        if (Array.isArray(raw.categories) && raw.categories.length > 0) {
          const seenNames = {};
          const cats = [];
          raw.categories.slice(0, LIMITS.categories).forEach(function (c) {
            if (!c || typeof c !== 'object') { skipped++; return; }
            const name = cleanText(c.name, 60);
            if (!name || name === 'Salary' || seenNames[name.toLowerCase()]) { skipped++; return; }
            seenNames[name.toLowerCase()] = true;
            cats.push({
              name: name,
              label: cleanText(c.label, 60) || CATEGORY_LABELS[name] || name,
              bucket: EXPENSE_BUCKETS.indexOf(c.bucket) !== -1 ? c.bucket : 'Need',
              cap: clampOr(c.cap, 0, LIMITS.amount, 0)
            });
          });
          if (cats.length > 0) out.categories = cats;
        }

        raw.transactions.forEach(function (t, i) {
          if (i >= LIMITS.transactions) { skipped++; return; }
          if (!t || typeof t !== 'object') { skipped++; return; }
          const amount = clampNum(t.amount, 0, LIMITS.amount);
          if (amount === null || amount <= 0 || !isValidIsoDate(t.date)) { skipped++; return; }
          const type = t.type === 'income' ? 'income' : 'expense';
          const category = cleanText(t.category, 60) || (type === 'income' ? 'Salary' : out.categories[0].name);
          const kind = reconcileTxKind(type, t.bucket, category, out.categories);
          out.transactions.push({
            id: uniqueId(t.id, 'tx'),
            type: kind.type,
            date: t.date,
            desc: cleanText(t.desc, 120) || 'معاملة',
            category: category,
            bucket: kind.bucket,
            method: ALLOWED_METHODS.indexOf(t.method) !== -1 ? t.method : 'Card',
            amount: roundMoney(amount),
            by: cleanMemberId(t.by)
          });
        });

        if (Array.isArray(raw.debts)) {
          raw.debts.forEach(function (d, i) {
            if (i >= LIMITS.debts || !d || typeof d !== 'object') { skipped++; return; }
            const bal = clampNum(d.balance, 0, LIMITS.amount);
            const minPay = clampNum(d.minPay !== undefined ? d.minPay : d.minPayment, 1, LIMITS.amount);
            if (bal === null || minPay === null) { skipped++; return; }
            out.debts.push({
              id: uniqueId(d.id, 'debt'),
              name: cleanText(d.name, 80) || 'حساب دين',
              balance: roundMoney(bal),
              apr: clampOr(d.apr, 0, LIMITS.apr, 0),
              minPay: roundMoney(minPay)
            });
          });
        }

        if (Array.isArray(raw.quickTemplates)) {
          out.quickTemplates = [];
          raw.quickTemplates.forEach(function (q, i) {
            if (i >= LIMITS.quickTemplates || !q || typeof q !== 'object') { skipped++; return; }
            const amount = clampNum(q.amount, 0, LIMITS.amount);
            const label = cleanText(q.label, 40);
            if (!label || amount === null || amount <= 0) { skipped++; return; }
            const type = q.type === 'income' ? 'income' : 'expense';
            const category = cleanText(q.category, 60) || (type === 'income' ? 'Salary' : out.categories[0].name);
            const kind = reconcileTxKind(type, q.bucket, category, out.categories);
            out.quickTemplates.push({
              id: uniqueId(q.id, 'qt'),
              label: label,
              type: kind.type,
              category: category,
              bucket: kind.bucket,
              method: ALLOWED_METHODS.indexOf(q.method) !== -1 ? q.method : 'Wallet',
              amount: roundMoney(amount),
              desc: cleanText(q.desc, 120) || label
            });
          });
        }

        const sp = raw.surveyProfile;
        if (sp && typeof sp === 'object') {
          const spIncome = clampNum(sp.income, 0, LIMITS.amount);
          const pcts = [clampNum(sp.needsPct, 0, 100), clampNum(sp.wantsPct, 0, 100), clampNum(sp.savingsDebtPct, 0, 100)];
          const pctsValid = pcts.every(function (p) { return p !== null; }) && Math.abs(pcts[0] + pcts[1] + pcts[2] - 100) < 0.5;
          if (spIncome && pctsValid) {
            out.surveyProfile = {
              income: spIncome,
              monthlyExpenses: clampOr(sp.monthlyExpenses, 0, LIMITS.amount, 0),
              totalDebt: clampOr(sp.totalDebt, 0, LIMITS.amount, 0),
              monthlyDebtPay: clampOr(sp.monthlyDebtPay, 0, LIMITS.amount, 0),
              debtType: ['zero_apr', 'high_apr', 'none'].indexOf(sp.debtType) !== -1 ? sp.debtType : 'none',
              primaryGoal: ['debt_free', 'emergency_fund', 'expense_control', 'wealth_growth'].indexOf(sp.primaryGoal) !== -1 ? sp.primaryGoal : 'expense_control',
              caseId: cleanText(sp.caseId, 50),
              source: sp.source === 'live' ? 'live' : 'survey',
              needsPct: pcts[0],
              wantsPct: pcts[1],
              savingsDebtPct: pcts[2]
            };
          }
        }

        const cp = (raw.compound && typeof raw.compound === 'object') ? raw.compound : null;
        if (cp) {
          // Versions before 5 stored the month count in a field called "years".
          const monthsRaw = cp.months !== undefined ? cp.months : cp.years;
          out.compound = {
            principal: clampOr(cp.principal, 0, LIMITS.amount, out.compound.principal),
            monthly: clampOr(cp.monthly, 0, LIMITS.amount, out.compound.monthly),
            rate: clampOr(cp.rate, 0, LIMITS.rate, out.compound.rate),
            freq: [1, 4, 12, 365].indexOf(Number(cp.freq)) !== -1 ? Number(cp.freq) : 12,
            months: Math.round(clampOr(monthsRaw, 1, LIMITS.months, out.compound.months)),
            inflation: clampOr(cp.inflation, 0, LIMITS.inflation, out.compound.inflation)
          };
        }

        const ln = (raw.loan && typeof raw.loan === 'object') ? raw.loan : null;
        if (ln) {
          out.loan = {
            balance: clampOr(ln.balance, 1, LIMITS.amount, out.loan.balance),
            apr: clampOr(ln.apr, 0, LIMITS.apr, out.loan.apr),
            payment: clampOr(ln.payment, 1, LIMITS.amount, out.loan.payment),
            extra: clampOr(ln.extra, 0, LIMITS.amount, out.loan.extra)
          };
        }

        out.debtExtraBudget = clampOr(raw.debtExtraBudget, 0, LIMITS.amount, out.debtExtraBudget);
        return { state: out, skipped: skipped };
      }

      // Protects spreadsheet apps from formulas hidden in exported text.
      function sanitizeCsvCell(val) {
        let str = String(val == null ? '' : val).replace(/"/g, '""');
        if (/^[=+\-@\t\r]/.test(str)) {
          str = "'" + str;
        }
        return '"' + str + '"';
      }

      // =========================================================================
      // Storage and sync. A budget is either the person's own ("personal") or a
      // shared budget that up to 6 people see and edit. Each is saved in the
      // account (Supabase, see account.js), with a copy in this browser so the
      // app opens fast and keeps working without a connection. A change goes to
      // the browser copy at once and to the account shortly after; changes that
      // could not be sent yet are marked "dirty" and sent later.
      //
      // Every save names the revision it was based on. If someone else (another
      // device, or another member) saved in between, the server refuses; the app
      // then merges both sets of changes (see mergeValue) and saves the result,
      // so nobody's change is silently lost.
      // =========================================================================
      const Account = window.PulseFinAccount || null;
      const THEME_HINT_KEY = 'pulsefin_theme';
      const LAST_WS_PREFIX = 'pulsefin_last_ws:';
      const BUDGETS_CACHE_PREFIX = 'pulsefin_budgets:';
      const MAX_SHARED_MEMBERS = 6;
      // View settings that belong to this device, not to the budget: another
      // member or device changing them never changes what this page shows.
      const DEVICE_PREFS = ['theme', 'trackerSubView', 'activeMonth', 'compareMonthA', 'compareMonthB'];
      let currentUserId = null;
      let currentWs = { kind: 'personal', id: null };
      let wsToken = 0; // changes whenever another budget is opened
      let sharing = { budgets: [], invites: [], loaded: false, needsUpdate: false };
      let notifiedInvites = {};
      let cacheKey = null;
      let baseRevision = 0;
      let baseStateJson = null; // the budget as last loaded from or saved to the account
      let dirty = false;
      let sessionReady = false;
      let saveTimer = null;
      let lastSavedStateJson = '';
      let storageProblem = null; // null | 'unavailable' | 'full' | 'too_large'
      let syncPhase = 'idle'; // idle | saving | saved | offline | conflict | error
      let uploadTimer = null;
      let uploadPromise = null;
      let retryDelay = 0;
      let lastRefreshAt = 0;
      let pendingDeviceCleanup = null;
      let resolvingConflict = false;

      function storageGet(key) {
        try {
          return window.localStorage.getItem(key);
        } catch (err) {
          console.error('PulseFin: storage read failed', err);
          setStorageProblem('unavailable');
          return null;
        }
      }

      function storageSet(key, value) {
        try {
          window.localStorage.setItem(key, value);
        } catch (err) { /* not important for these small values */ }
      }

      function storageRemove(key) {
        try {
          window.localStorage.removeItem(key);
        } catch (err) {
          console.error('PulseFin: could not remove ' + key, err);
        }
      }

      function isQuotaError(err) {
        return Boolean(err) && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
      }

      function parseSavedRecord(raw) {
        let parsed = null;
        try {
          parsed = safeJsonParse(raw);
        } catch (err) {
          return null;
        }
        if (!parsed || typeof parsed !== 'object') return null;
        return normalizeState(parsed.state && typeof parsed.state === 'object' ? parsed.state : parsed);
      }

      function wsCacheKey(ws) {
        return STORAGE_KEY + ':' + currentUserId + (ws.kind === 'shared' ? ':shared:' + ws.id : '');
      }

      // This browser's copy of the open budget: { state, baseRevision, dirty, baseJson } or null.
      function readCache() {
        const raw = storageGet(cacheKey);
        if (!raw) return null;
        let rec = null;
        try {
          rec = safeJsonParse(raw);
        } catch (err) {
          rec = null;
        }
        const res = rec && rec.userId === currentUserId ? parseSavedRecord(raw) : null;
        if (!res) {
          // Keep the unreadable copy aside instead of losing it.
          try {
            window.localStorage.setItem(cacheKey + '_unreadable_' + Date.now(), raw);
          } catch (err) { /* nothing more to do */ }
          storageRemove(cacheKey);
          return null;
        }
        const rev = Number(rec.baseRevision);
        return {
          state: res.state,
          baseRevision: Number.isSafeInteger(rev) && rev > 0 ? rev : 0,
          dirty: rec.dirty === true,
          baseJson: rec.base && typeof rec.base === 'object' ? JSON.stringify(rec.base) : null
        };
      }

      function writeCache() {
        if (!cacheKey) return true;
        const payload = '{"app":"pulsefin-egp","schemaVersion":' + SCHEMA_VERSION +
          ',"userId":' + JSON.stringify(currentUserId) + ',"baseRevision":' + baseRevision + ',"dirty":' + (dirty ? 'true' : 'false') +
          ',"savedAt":' + JSON.stringify(new Date().toISOString()) +
          // The account's copy is kept only while there are unsent changes, for merging.
          ',"base":' + (dirty && baseStateJson ? baseStateJson : 'null') +
          ',"state":' + lastSavedStateJson + '}';
        try {
          window.localStorage.setItem(cacheKey, payload);
          if (storageProblem === 'full' || storageProblem === 'unavailable') setStorageProblem(null);
          return true;
        } catch (err) {
          console.error('PulseFin: could not save the copy on this device', err);
          setStorageProblem(isQuotaError(err) ? 'full' : 'unavailable');
          return false;
        }
      }

      // Every key this person has in this browser.
      function userStorageKeys() {
        const keys = [];
        try {
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && (k.indexOf(STORAGE_KEY + ':' + currentUserId) === 0 || k === LAST_WS_PREFIX + currentUserId || k === BUDGETS_CACHE_PREFIX + currentUserId)) keys.push(k);
          }
        } catch (err) { /* storage unavailable */ }
        return keys;
      }

      // Unsent changes in any of this person's budgets on this device.
      function hasUnsentChanges() {
        if (dirty) return true;
        return userStorageKeys().some(function (k) {
          if (k === cacheKey || k.indexOf(STORAGE_KEY + ':') !== 0) return false;
          try {
            const rec = JSON.parse(storageGet(k));
            return Boolean(rec && rec.dirty === true);
          } catch (err) {
            return false;
          }
        });
      }

      // Data from using the app on this device without an account (the
      // previous device-only version, or older versions).
      function hasRealData(s) {
        return Boolean(s) && !s.isSample && (s.transactions.length > 0 || s.debts.length > 0 || Number(s.monthlyIncomeBaseline) > 0);
      }

      function findDeviceData() {
        const raw = storageGet(STORAGE_KEY);
        if (raw) {
          const res = parseSavedRecord(raw);
          if (res && hasRealData(res.state)) return { state: res.state, keys: [STORAGE_KEY] };
        }
        const migrated = migrateLegacyData();
        if (migrated && hasRealData(migrated)) return { state: migrated, keys: [LEGACY_DB_KEY, LEGACY_STATE_KEY, LEGACY_THEME_FLAG_KEY] };
        return null;
      }

      // The previous version kept several demo "accounts" in one record and
      // started with demo data. Only the signed-in person's own workspace is
      // carried over, and only if it holds more than the untouched demo data.
      function looksLikeUntouchedDemo(ws) {
        if (!ws || !Array.isArray(ws.transactions)) return true;
        const demoIds = [];
        for (let i = 1; i <= 30; i++) demoIds.push('tx-' + i);
        const ids = ws.transactions.map(function (t) { return t && t.id; }).sort().join(',');
        return ids === demoIds.sort().join(',');
      }

      function migrateLegacyData() {
        let candidate = null;
        const rawDb = storageGet(LEGACY_DB_KEY);
        if (rawDb) {
          try {
            const db = safeJsonParse(rawDb);
            if (db && db.workspaces && typeof db.workspaces === 'object') {
              const owner = (typeof db.activeUserId === 'string' && db.workspaces[db.activeUserId]) ? db.activeUserId : 'u-admin';
              candidate = db.workspaces[owner] || null;
            }
          } catch (err) {
            console.error('PulseFin: previous-version data could not be read', err);
          }
        }
        if (!candidate) {
          const rawOld = storageGet(LEGACY_STATE_KEY);
          if (rawOld) {
            try {
              candidate = safeJsonParse(rawOld);
            } catch (err) {
              console.error('PulseFin: previous-version data could not be read', err);
            }
          }
        }
        if (!candidate || looksLikeUntouchedDemo(candidate)) return null;
        const res = normalizeState(candidate);
        return res ? res.state : null;
      }

      function hasLegacyData() {
        return Boolean(storageGet(LEGACY_DB_KEY) || storageGet(LEGACY_STATE_KEY));
      }

      function deleteLegacyData() {
        [LEGACY_DB_KEY, LEGACY_STATE_KEY, LEGACY_THEME_FLAG_KEY].forEach(storageRemove);
        // The previous version also mirrored its data into IndexedDB.
        try {
          if (window.indexedDB) window.indexedDB.deleteDatabase('PulseFinEGPDatabase');
        } catch (err) {
          console.error('PulseFin: could not remove the old IndexedDB copy', err);
        }
      }

      // -------------------------------------------------------------------------
      // Merging. base = the account's copy this page started from, local = this
      // page, remote = the account's newer copy. Lists of items with an id (or a
      // name, for categories) are merged item by item: additions on either side
      // are kept, a deletion wins over an unchanged item, and an item changed on
      // both sides is merged field by field (this page wins a field changed on
      // both sides).
      // -------------------------------------------------------------------------
      function stableKey(v) {
        if (Array.isArray(v)) return '[' + v.map(stableKey).join(',') + ']';
        if (v && typeof v === 'object') {
          return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; }).map(function (k) {
            return JSON.stringify(k) + ':' + stableKey(v[k]);
          }).join(',') + '}';
        }
        return JSON.stringify(v === undefined ? null : v);
      }
      function same(a, b) { return stableKey(a) === stableKey(b); }
      function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

      function idKeyOf(lists) {
        const keys = ['id', 'name'];
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          const ok = lists.every(function (list) {
            return list.every(function (x) { return isPlainObject(x) && typeof x[key] === 'string' && x[key] !== ''; });
          });
          if (ok) return key;
        }
        return null;
      }

      function mergeById(b, l, r, key) {
        const index = function (list) {
          const m = new Map();
          list.forEach(function (x) { if (!m.has(x[key])) m.set(x[key], x); });
          return m;
        };
        const B = index(b);
        const L = index(l);
        const R = index(r);
        const out = [];
        const seen = new Set();
        function take(id) {
          if (seen.has(id)) return;
          seen.add(id);
          const bv = B.get(id);
          const lv = L.get(id);
          const rv = R.get(id);
          let v;
          if (lv && rv) v = mergeValue(bv, lv, rv);
          else if (lv) v = bv && same(lv, bv) ? undefined : lv; // deleted elsewhere, unless changed here
          else if (rv) v = bv && same(rv, bv) ? undefined : rv; // deleted here, unless changed elsewhere
          if (v !== undefined) out.push(v);
        }
        r.forEach(function (x) { take(x[key]); });
        l.forEach(function (x) { take(x[key]); });
        return out;
      }

      function mergeValue(b, l, r) {
        if (same(l, r)) return l;
        if (same(l, b)) return r;
        if (same(r, b)) return l;
        if (Array.isArray(l) && Array.isArray(r)) {
          const base = Array.isArray(b) ? b : [];
          const key = idKeyOf([base, l, r]);
          return key ? mergeById(base, l, r, key) : l;
        }
        if (isPlainObject(l) && isPlainObject(r)) {
          const base = isPlainObject(b) ? b : {};
          const out = {};
          Object.keys(Object.assign({}, l, r)).forEach(function (k) {
            const v = mergeValue(base[k], l[k], r[k]);
            if (v !== undefined) out[k] = v;
          });
          return out;
        }
        return l;
      }

      function sortByDateDesc(list) {
        list.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
      }

      // Device view settings from `source` (and the remembered theme) onto `target`.
      function applyDevicePrefs(target, source) {
        if (source) {
          DEVICE_PREFS.forEach(function (k) {
            if (source[k] !== undefined) target[k] = source[k];
          });
        }
        const hint = storageGet(THEME_HINT_KEY);
        if (hint === 'dark' || hint === 'light') target.theme = hint;
      }

      // -------------------------------------------------------------------------
      // Saving
      // -------------------------------------------------------------------------
      // Saves are batched: many quick changes (typing, dragging a slider) cause
      // one write shortly after the last change, and any pending write is
      // flushed when the page is hidden or closed.
      function saveState() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, 300);
      }

      function flushSave() {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        if (!state || !cacheKey) return true;
        state.schemaVersion = SCHEMA_VERSION;
        const stateJson = JSON.stringify(state);
        if (stateJson === lastSavedStateJson) return true;
        lastSavedStateJson = stateJson;
        dirty = true;
        const ok = writeCache();
        if (sessionReady && (syncPhase === 'saved' || syncPhase === 'idle')) setSyncPhase('saving');
        scheduleUpload(1000);
        return ok;
      }

      function scheduleUpload(delay) {
        if (!sessionReady) return;
        if (uploadTimer) clearTimeout(uploadTimer);
        uploadTimer = setTimeout(function () {
          uploadTimer = null;
          uploadNow();
        }, delay);
      }

      function wsLoad(ws) {
        return ws.kind === 'shared' ? Account.loadSharedBudget(ws.id) : Account.loadWorkspace();
      }

      function wsSave(ws, data, revision) {
        return ws.kind === 'shared' ? Account.saveSharedBudget(ws.id, data, revision) : Account.saveWorkspace(data, revision);
      }

      // Sends unsent changes to the account. Resolves when done (or failed).
      function uploadNow() {
        if (uploadTimer) {
          clearTimeout(uploadTimer);
          uploadTimer = null;
        }
        if (uploadPromise) return uploadPromise;
        if (saveTimer) flushSave();
        if (!sessionReady || !dirty || syncPhase === 'conflict' || resolvingConflict || !Account) {
          if (sessionReady && !dirty && syncPhase !== 'conflict' && !resolvingConflict) setSyncPhase('saved');
          return Promise.resolve();
        }
        const sentJson = lastSavedStateJson;
        const token = wsToken;
        setSyncPhase('saving');
        uploadPromise = wsSave(currentWs, JSON.parse(sentJson), baseRevision).then(function (res) {
          uploadPromise = null;
          if (token !== wsToken) return; // another budget was opened meanwhile
          if (res.error) return handleSyncError(res.error);
          baseRevision = Number(res.data && res.data.revision) || baseRevision + 1;
          baseStateJson = sentJson;
          retryDelay = 0;
          if (lastSavedStateJson === sentJson && !saveTimer) dirty = false;
          writeCache();
          if (!dirty && pendingDeviceCleanup) {
            pendingDeviceCleanup.forEach(storageRemove);
            pendingDeviceCleanup = null;
            renderBackupInfo();
          }
          if (storageProblem === 'too_large') setStorageProblem(null);
          if (dirty) scheduleUpload(300);
          setSyncPhase(dirty ? 'saving' : 'saved');
        });
        return uploadPromise;
      }

      function retryLater() {
        retryDelay = Math.min(Math.max(5000, retryDelay * 2), 120000);
        scheduleUpload(retryDelay);
      }

      function handleSyncError(error) {
        const kind = error && error.kind;
        if (kind === 'conflict') return resolveConflict();
        if (kind === 'not_member') return lostAccess(currentWs);
        if (kind === 'disabled') {
          stopSync();
          Account.showDisabled();
          return;
        }
        if (kind === 'auth') {
          stopSync();
          Account.sessionExpired();
          return;
        }
        if (kind === 'too_large') {
          setSyncPhase('error');
          setStorageProblem('too_large');
          return;
        }
        if (kind === 'offline') {
          if (syncPhase !== 'offline') showToast('لا يوجد اتصال. تغييراتك محفوظة على هذا الجهاز وستُرفع إلى حسابك تلقائياً.', 'warn');
          setSyncPhase('offline');
        } else {
          console.error('PulseFin: saving to the account failed', error);
          setSyncPhase('error');
        }
        retryLater();
      }

      function stopSync() {
        sessionReady = false;
        if (uploadTimer) clearTimeout(uploadTimer);
        uploadTimer = null;
      }

      // Shows a copy from the account. The device's view settings are kept.
      function adoptState(remoteState, revision, prefsSource) {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        baseStateJson = JSON.stringify(remoteState);
        applyDevicePrefs(remoteState, prefsSource);
        state = remoteState;
        baseRevision = revision;
        dirty = false;
        lastSavedStateJson = JSON.stringify(state);
        if (editingTxId && !state.transactions.some(function (t) { return t.id === editingTxId; })) editingTxId = null;
        if (editingDebtId && !state.debts.some(function (d) { return d.id === editingDebtId; })) editingDebtId = null;
        writeCache();
        syncInputsFromState();
        renderAll();
        setSyncPhase('saved');
      }

      // Someone else saved while this page had unsent changes: merge.
      async function resolveConflict() {
        if (resolvingConflict) return;
        resolvingConflict = true;
        const token = wsToken;
        const ws = currentWs;
        const res = await wsLoad(ws);
        if (token !== wsToken) {
          resolvingConflict = false;
          return;
        }
        if (res.error) {
          resolvingConflict = false;
          if (res.error.kind === 'offline') {
            setSyncPhase('offline');
            retryLater();
            return;
          }
          return handleSyncError(res.error);
        }
        const remote = res.data;
        if (!remote) {
          // Nothing in the account any more: send this page's copy as the first save.
          resolvingConflict = false;
          baseRevision = 0;
          return uploadNow();
        }
        const parsed = normalizeState(remote.data);
        const remoteState = parsed ? parsed.state : getEmptyState();
        const local = JSON.parse(lastSavedStateJson);
        if (same(remoteState, local)) {
          // Both copies are the same (e.g. two tabs saved the same change).
          resolvingConflict = false;
          baseRevision = remote.revision;
          baseStateJson = JSON.stringify(remoteState);
          dirty = false;
          writeCache();
          setSyncPhase('saved');
          return;
        }
        if (baseStateJson) {
          const merged = normalizeState(mergeValue(JSON.parse(baseStateJson), local, remoteState));
          if (merged) {
            resolvingConflict = false;
            if (saveTimer) flushSave();
            applyDevicePrefs(merged.state, state);
            sortByDateDesc(merged.state.transactions);
            const remoteJson = JSON.stringify(remoteState);
            state = merged.state;
            baseRevision = remote.revision;
            baseStateJson = remoteJson;
            lastSavedStateJson = JSON.stringify(state);
            dirty = true;
            if (editingTxId && !state.transactions.some(function (t) { return t.id === editingTxId; })) editingTxId = null;
            writeCache();
            syncInputsFromState();
            renderAll();
            showToast(ws.kind === 'shared' ? 'وصلت تغييرات من عضو آخر، ودُمجت مع تغييراتك' : 'دُمجت تغييراتك مع تغييرات حُفظت من جهاز آخر', 'ok');
            return uploadNow();
          }
        }
        // No copy to merge against (an old device copy): ask which to keep.
        setSyncPhase('conflict');
        const choice = await askConfirm({
          title: 'تغيّرت البيانات من مكان آخر',
          message: 'حُفظت نسخة أحدث في الحساب من جهاز أو نافذة أخرى، وفي هذه الصفحة تغييرات لم تُرفع بعد. أي نسخة تريد الاحتفاظ بها؟ يمكنك التراجع بعد الاختيار.',
          confirmLabel: 'استخدم النسخة المحفوظة في الحساب',
          extraLabel: 'احتفظ بنسخة هذه الصفحة',
          cancelLabel: 'قرر لاحقاً'
        });
        resolvingConflict = false;
        if (token !== wsToken) return;
        if (choice === 'confirm') {
          rememberForUndo();
          adoptState(remoteState, remote.revision, state);
          showToast('تم تحميل النسخة المحفوظة في الحساب', 'ok', undoAction());
        } else if (choice === 'extra') {
          baseRevision = remote.revision;
          baseStateJson = JSON.stringify(remoteState);
          setSyncPhase('saving');
          writeCache();
          uploadNow();
        }
        // "Decide later": the status button in the header asks again.
      }

      // Picks up changes saved elsewhere (another device or member).
      async function refreshFromAccount() {
        if (!sessionReady || !Account) return;
        if (dirty) {
          scheduleUpload(0);
          return;
        }
        if (uploadPromise || syncPhase === 'conflict' || resolvingConflict || Date.now() - lastRefreshAt < 5000) return;
        lastRefreshAt = Date.now();
        refreshSharing();
        const token = wsToken;
        const res = await wsLoad(currentWs);
        if (token !== wsToken) return;
        if (res.error) {
          if (res.error.kind === 'offline') setSyncPhase('offline');
          else if (['disabled', 'auth', 'not_member'].indexOf(res.error.kind) !== -1) handleSyncError(res.error);
          return;
        }
        if (dirty || !res.data || res.data.revision === baseRevision) {
          if (!dirty && syncPhase === 'offline') setSyncPhase('saved');
          return;
        }
        const parsed = normalizeState(res.data.data);
        if (!parsed) return;
        adoptState(parsed.state, res.data.revision, state);
        undoSnapshot = null;
        showToast(currentWs.kind === 'shared' ? 'تم تحديث الميزانية المشتركة بآخر تغييرات الأعضاء' : 'تم تحديث بياناتك بآخر تغييرات من جهاز آخر', 'ok');
      }

      const SYNC_TEXTS = {
        idle: 'جارٍ التحميل…',
        saving: 'جارٍ الحفظ…',
        saved: 'محفوظ في حسابك',
        offline: 'غير متصل — محفوظ على الجهاز',
        conflict: 'اختر النسخة التي تحتفظ بها',
        error: 'تعذر الحفظ — أعد المحاولة'
      };

      function setSyncPhase(phase) {
        syncPhase = phase;
        const btn = document.getElementById('syncStatus');
        if (!btn) return;
        btn.setAttribute('data-phase', phase);
        document.getElementById('syncStatusText').textContent = SYNC_TEXTS[phase] || '';
        const hints = {
          offline: 'اضغط لإعادة المحاولة الآن',
          conflict: 'اضغط لاختيار النسخة',
          error: 'اضغط لإعادة المحاولة'
        };
        btn.setAttribute('title', hints[phase] || SYNC_TEXTS[phase] || '');
      }

      function setStorageProblem(kind) {
        storageProblem = kind;
        const el = document.getElementById('storageBanner');
        const textEl = document.getElementById('storageBannerText');
        if (!el || !textEl) return;
        const texts = {
          unavailable: 'لا يستطيع هذا المتصفح الاحتفاظ بنسخة من بياناتك على الجهاز (ربما لأن التصفح الخاص مفعّل). بياناتك تُحفظ في حسابك ما دام الاتصال متاحاً، لكن أي تغيير يتم دون اتصال سيضيع عند إغلاق الصفحة.',
          full: 'مساحة التخزين في المتصفح ممتلئة، فلم تُحفظ نسخة الجهاز. بياناتك ما زالت تُحفظ في حسابك عند توفر الاتصال. نزّل نسخة احتياطية احتياطاً.',
          too_large: 'البيانات أكبر من الحد المسموح بحفظه في الحساب، فلم تُحفظ آخر التغييرات في الحساب. نزّل نسخة احتياطية، ثم احذف معاملات قديمة لا تحتاجها.'
        };
        if (!kind) {
          el.classList.add('hidden');
          return;
        }
        textEl.textContent = texts[kind];
        el.classList.remove('hidden');
      }

      // Another tab of the app saved the same budget: load its data so the two never overwrite each other.
      window.addEventListener('storage', function (evt) {
        if (!cacheKey || evt.key !== cacheKey || !evt.newValue || !state) return;
        let rec = null;
        try {
          rec = safeJsonParse(evt.newValue);
        } catch (err) {
          return;
        }
        if (!rec || rec.userId !== currentUserId) return;
        const res = parseSavedRecord(evt.newValue);
        if (!res) return;
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        const incomingJson = JSON.stringify(res.state);
        const changed = incomingJson !== lastSavedStateJson;
        state = res.state;
        lastSavedStateJson = incomingJson;
        baseRevision = Number(rec.baseRevision) || 0;
        dirty = rec.dirty === true;
        baseStateJson = dirty ? (rec.base && typeof rec.base === 'object' ? JSON.stringify(rec.base) : null) : incomingJson;
        if (!dirty && uploadTimer) {
          clearTimeout(uploadTimer);
          uploadTimer = null;
        }
        if (!dirty && syncPhase !== 'conflict') setSyncPhase('saved');
        if (!changed) return;
        undoSnapshot = null;
        editingTxId = null;
        editingDebtId = null;
        syncInputsFromState();
        renderAll();
        showToast('تم تحديث البيانات من نافذة أخرى مفتوحة لنفس التطبيق', 'ok');
      });

      window.addEventListener('pagehide', flushSave);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') flushSave();
        else refreshFromAccount();
      });
      window.addEventListener('online', function () {
        if (!sessionReady) return;
        if (dirty) scheduleUpload(0);
        else refreshFromAccount();
      });
      // While the page is open, check for other members' changes once a minute.
      setInterval(function () {
        if (sessionReady && document.visibilityState === 'visible') refreshFromAccount();
      }, 60000);

      // -------------------------------------------------------------------------
      // Opening a budget
      // -------------------------------------------------------------------------
      function setAdminEnabled(on) {
        adminEnabled = on;
        const list = document.getElementById('mainTablist');
        if (list) {
          list.classList.toggle('sm:grid-cols-3', !on);
          list.classList.toggle('sm:grid-cols-4', on);
        }
        showView(on || activeView !== 'viewAdmin' ? activeView : 'viewTracker', false);
      }

      function revealApp() {
        Account.showApp();
        renderWorkspaceSwitcher();
        fillPaidBySelect();
        syncInputsFromState();
        showView(activeView, false);
        renderAll();
      }

      function useCached(cached) {
        state = cached.state;
        baseRevision = cached.baseRevision;
        dirty = cached.dirty;
        lastSavedStateJson = JSON.stringify(state);
        baseStateJson = cached.dirty ? cached.baseJson : lastSavedStateJson;
      }

      async function openWorkspace(ws, opts) {
        const initial = Boolean(opts && opts.initial);
        const token = ++wsToken;
        stopSync();
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        resolvingConflict = false;
        retryDelay = 0;
        lastRefreshAt = 0;
        currentWs = ws;
        cacheKey = wsCacheKey(ws);
        storageSet(LAST_WS_PREFIX + currentUserId, ws.kind === 'shared' ? ws.id : 'personal');
        undoSnapshot = null;
        editingTxId = null;
        editingDebtId = null;
        const cached = readCache();
        if (initial) Account.showLoading('جارٍ تحميل بياناتك…');
        else setSyncPhase('idle');

        const res = await wsLoad(ws);
        if (token !== wsToken) return;
        if (res.error) {
          if (res.error.kind === 'disabled') return Account.showDisabled();
          if (res.error.kind === 'auth') return Account.sessionExpired();
          if (res.error.kind === 'not_member') return lostAccess(ws);
          if (!cached) {
            if (initial || ws.kind === 'personal') return Account.showConnectionProblem();
            showToast('تعذر فتح هذه الميزانية الآن لعدم وجود اتصال.', 'warn');
            return openWorkspace({ kind: 'personal', id: null }, {});
          }
          // No connection: open this device's copy and send changes later.
          useCached(cached);
          sessionReady = true;
          revealApp();
          setSyncPhase('offline');
          showToast('لا يوجد اتصال. تعرض الصفحة النسخة المحفوظة على هذا الجهاز.', 'warn');
          retryLater();
          return;
        }

        const remote = res.data;
        sessionReady = true;
        if (remote) {
          const parsed = normalizeState(remote.data);
          const remoteState = parsed ? parsed.state : getEmptyState();
          if (cached && cached.dirty) {
            // Changes made here while offline: send them (merging if the account moved on).
            useCached(cached);
            revealApp();
            if (cached.baseRevision === remote.revision) uploadNow();
            else resolveConflict();
          } else {
            adoptState(remoteState, remote.revision, cached ? cached.state : null);
            revealApp();
          }
          if (ws.kind === 'personal') maybeRemindBackup();
          return;
        }
        if (ws.kind === 'shared') return lostAccess(ws);

        // Nothing saved in the personal account yet.
        baseRevision = 0;
        baseStateJson = null;
        if (cached) {
          state = cached.state;
          dirty = true;
          lastSavedStateJson = JSON.stringify(state);
          revealApp();
          uploadNow();
          return;
        }
        state = getEmptyState();
        applyDevicePrefs(state, null);
        dirty = false;
        lastSavedStateJson = '';
        revealApp();
        setSyncPhase('saved');
        if (!initial) return;
        const device = findDeviceData();
        if (!device) {
          openWelcome();
          return;
        }
        const choice = await askConfirm({
          title: 'وجدنا بيانات محفوظة على هذا الجهاز',
          message: 'في هذا المتصفح بيانات من استخدامك للتطبيق قبل إنشاء الحساب (' + device.state.transactions.length + ' معاملة و' +
            device.state.debts.length + ' دين). هل تريد نقلها إلى حسابك؟ بعد نقلها تُحذف النسخة القديمة من هذا المتصفح.',
          confirmLabel: 'نقل البيانات إلى حسابي',
          cancelLabel: 'ابدأ بدونها'
        });
        if (token !== wsToken) return;
        if (choice === 'confirm') {
          state = device.state;
          pendingDeviceCleanup = device.keys;
          flushSave();
          syncInputsFromState();
          renderAll();
          showToast('تم نقل بياناتك إلى حسابك', 'ok');
        } else {
          openWelcome();
        }
      }

      async function switchWorkspace(ws) {
        if (ws.kind === currentWs.kind && ws.id === currentWs.id) return;
        flushSave();
        if (dirty) await uploadNow();
        if (dirty) showToast('بعض التغييرات لم تُرفع بعد لعدم وجود اتصال، وستُرفع عند فتح هذه الميزانية مرة أخرى.', 'warn');
        await openWorkspace(ws, {});
      }

      // The shared budget was deleted, or this person was removed from it.
      function lostAccess(ws) {
        storageRemove(wsCacheKey(ws));
        sharing.budgets = sharing.budgets.filter(function (b) { return b.id !== ws.id; });
        renderWorkspaceSwitcher();
        showToast('لم تعد عضواً في هذه الميزانية المشتركة (ربما حذفها صاحبها أو أزالك منها). فُتحت ميزانيتك الشخصية.', 'warn');
        refreshSharing();
        return openWorkspace({ kind: 'personal', id: null }, {});
      }

      async function beginSession(user, account) {
        currentUserId = user.id;
        document.getElementById('accountEmailLabel').textContent = user.email || '';
        setAdminEnabled(Boolean(account && account.is_admin));
        Account.showLoading('جارٍ تحميل بياناتك…');
        await refreshSharing();
        const last = storageGet(LAST_WS_PREFIX + user.id);
        let ws = { kind: 'personal', id: null };
        if (last && last !== 'personal' && sharing.budgets.some(function (b) { return b.id === last; })) ws = { kind: 'shared', id: last };
        await openWorkspace(ws, { initial: true });
        notifyInvites();
      }

      // -------------------------------------------------------------------------
      // Shared budgets: list, switcher, members, "paid by" and contributions
      // -------------------------------------------------------------------------
      function currentBudget() {
        if (currentWs.kind !== 'shared') return null;
        return sharing.budgets.find(function (b) { return b.id === currentWs.id; }) || null;
      }

      let lastMembersRefreshAt = 0;

      function memberLabel(userId) {
        if (userId === currentUserId) return 'أنت';
        const b = currentBudget();
        const m = b && b.members.find(function (x) { return x.user_id === userId; });
        if (!m) return 'عضو سابق';
        return String(m.email || '').split('@')[0] || 'عضو';
      }

      async function refreshSharing() {
        if (!Account || !currentUserId) return;
        const results = await Promise.all([Account.listBudgets(), Account.myInvites()]);
        const list = results[0];
        const invites = results[1];
        if (list.error) {
          sharing.needsUpdate = list.error.kind === 'needs_update';
          if (sharing.needsUpdate && isSharingDialogOpen()) renderSharingDialog();
          if (!sharing.loaded) {
            // Offline: use the list saved on this device.
            try {
              const saved = JSON.parse(storageGet(BUDGETS_CACHE_PREFIX + currentUserId) || '[]');
              if (Array.isArray(saved)) sharing.budgets = saved;
            } catch (err) { /* ignore */ }
          }
          return;
        }
        sharing.needsUpdate = false;
        sharing.budgets = Array.isArray(list.data) ? list.data : [];
        if (!invites.error) sharing.invites = Array.isArray(invites.data) ? invites.data : [];
        sharing.loaded = true;
        storageSet(BUDGETS_CACHE_PREFIX + currentUserId, JSON.stringify(sharing.budgets));
        renderWorkspaceSwitcher();
        renderSharingBadge();
        fillPaidBySelect();
        renderSharedBanner();
        if (isSharingDialogOpen()) renderSharingDialog();
        if (sessionReady && currentWs.kind === 'shared' && !currentBudget()) lostAccess(currentWs);
        notifyInvites();
      }

      function notifyInvites() {
        if (!sessionReady) return;
        sharing.invites.forEach(function (inv) {
          if (notifiedInvites[inv.id]) return;
          notifiedInvites[inv.id] = true;
          showToast('دعوة للانضمام إلى الميزانية المشتركة "' + inv.budget_name + '"', 'ok', { label: 'عرض', onClick: openSharingDialog });
        });
      }

      function renderWorkspaceSwitcher() {
        const sel = document.getElementById('workspaceSelect');
        if (!sel) return;
        sel.textContent = '';
        const personal = document.createElement('option');
        personal.value = 'personal';
        personal.textContent = 'ميزانيتي الشخصية';
        sel.appendChild(personal);
        sharing.budgets.forEach(function (b) {
          const opt = document.createElement('option');
          opt.value = b.id;
          opt.textContent = '👥 ' + b.name;
          sel.appendChild(opt);
        });
        sel.value = currentWs.kind === 'shared' ? currentWs.id : 'personal';
      }

      function renderSharingBadge() {
        const badge = document.getElementById('sharingBadge');
        const btn = document.getElementById('openSharingBtn');
        if (!badge || !btn) return;
        const n = sharing.invites.length;
        badge.textContent = String(n);
        badge.classList.toggle('hidden', n === 0);
        btn.setAttribute('aria-label', n ? 'المشاركة: ' + n + (n === 1 ? ' دعوة جديدة' : ' دعوات جديدة') : 'المشاركة والميزانيات المشتركة');
      }

      function fillPaidBySelect() {
        const wrap = document.getElementById('txPaidByWrap');
        const sel = document.getElementById('txPaidBy');
        if (!wrap || !sel) return;
        const b = currentBudget();
        wrap.classList.toggle('hidden', !b);
        if (!b) return;
        const previous = sel.value;
        sel.textContent = '';
        b.members.forEach(function (m) {
          const opt = document.createElement('option');
          opt.value = m.user_id;
          opt.textContent = m.user_id === currentUserId ? 'أنت (' + m.email + ')' : m.email;
          sel.appendChild(opt);
        });
        sel.value = b.members.some(function (m) { return m.user_id === previous; }) ? previous : currentUserId;
      }

      // Who a new transaction is recorded for (shared budgets only).
      function paidByForNewTx(fromForm) {
        if (!currentBudget()) return undefined;
        const sel = document.getElementById('txPaidBy');
        return fromForm && sel && sel.value ? sel.value : currentUserId;
      }

      function renderSharedBanner() {
        const el = document.getElementById('sharedBanner');
        if (!el) return;
        const b = currentBudget();
        el.classList.toggle('hidden', !b);
        if (!b || !state) return;
        document.getElementById('sharedBannerName').textContent = b.name;
        document.getElementById('sharedBannerMembers').textContent =
          b.members.length + ' ' + (b.members.length === 1 ? 'عضو' : 'أعضاء') + ': ' + b.members.map(function (m) { return m.email; }).join('، ');
        const ym = state.activeMonth || 'ALL';
        document.getElementById('sharedContribTitle').textContent = 'مساهمة كل عضو (' + formatMonthLabel(ym) + ')';
        const totals = {};
        const order = b.members.map(function (m) { return m.user_id; });
        state.transactions.forEach(function (t) {
          if (ym !== 'ALL' && t.date.slice(0, 7) !== ym) return;
          const key = t.by ? t.by : '';
          if (!totals[key]) totals[key] = { expense: 0, income: 0, count: 0 };
          totals[key][t.type === 'income' ? 'income' : 'expense'] += Number(t.amount) || 0;
          totals[key].count++;
          if (order.indexOf(key) === -1) order.push(key);
        });
        // Someone new paid for something: fetch the member list again (at most every 15 s).
        const unknown = order.some(function (key) { return key && !b.members.some(function (m) { return m.user_id === key; }); });
        if (unknown && Date.now() - lastMembersRefreshAt > 15000) {
          lastMembersRefreshAt = Date.now();
          const before = JSON.stringify(b.members);
          refreshSharing().then(function () {
            const now = currentBudget();
            if (now && JSON.stringify(now.members) !== before) renderTrackerAndKpis();
          });
        }
        const allExpense = Object.keys(totals).reduce(function (s, k) { return s + totals[k].expense; }, 0);
        const grid = document.getElementById('sharedContribGrid');
        grid.textContent = '';
        order.forEach(function (key) {
          const t = totals[key] || { expense: 0, income: 0, count: 0 };
          if (key === '' && t.count === 0) return;
          const card = document.createElement('div');
          card.className = 'rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1';
          const name = document.createElement('p');
          name.className = 'text-xs font-bold text-white truncate';
          name.textContent = key === '' ? 'بدون تحديد' : memberLabel(key);
          const paid = document.createElement('p');
          paid.className = 'text-[11px] text-slate-300';
          paid.textContent = 'مصروفات دفعها: ' + formatAmount(t.expense) + (allExpense > 0 ? ' (' + Math.round(t.expense / allExpense * 100) + '%)' : '');
          const inc = document.createElement('p');
          inc.className = 'text-[11px] text-emerald-300';
          inc.textContent = 'دخل أضافه: ' + formatAmount(t.income);
          card.appendChild(name);
          card.appendChild(paid);
          card.appendChild(inc);
          grid.appendChild(card);
        });
      }

      // -------------------------------------------------------------------------
      // The sharing window
      // -------------------------------------------------------------------------
      const SHARE_ERRORS = {
        offline: 'تعذر الاتصال بالخادم. حاول مرة أخرى.',
        budget_full: 'الميزانية المشتركة ممتلئة: ' + MAX_SHARED_MEMBERS + ' أشخاص كحد أقصى، بما فيهم الدعوات المنتظرة.',
        already_member: 'صاحب هذا البريد عضو بالفعل.',
        already_invited: 'أُرسلت دعوة لهذا البريد من قبل.',
        invalid_email: 'اكتب بريداً إلكترونياً صحيحاً.',
        invalid_name: 'اكتب اسماً للميزانية (حتى 60 حرفاً).',
        limit_reached: 'وصلت إلى الحد الأقصى لعدد الميزانيات المشتركة.',
        not_owner: 'هذا الإجراء لصاحب الميزانية فقط.',
        not_member: 'لم تعد عضواً في هذه الميزانية.',
        email_not_confirmed: 'أكّد بريدك الإلكتروني أولاً، ثم اقبل الدعوة.',
        not_allowed: 'لم يعد هذا الإجراء متاحاً (ربما أُلغيت الدعوة أو تغيّرت العضوية).',
        owner_cannot_leave: 'صاحب الميزانية لا يستطيع مغادرتها، لكن يستطيع حذفها.',
        invalid: 'البيانات غير صالحة.',
        needs_update: 'المشاركة غير مفعّلة بعد في قاعدة البيانات. على مسؤول التطبيق تشغيل الملف supabase/schema.sql في Supabase (SQL Editor ثم Run)، ثم إعادة تحميل الصفحة.'
      };
      function shareError(err) {
        return SHARE_ERRORS[err && err.kind] || 'تعذر إتمام العملية. حاول مرة أخرى.';
      }

      function isSharingDialogOpen() {
        const d = document.getElementById('sharingDialog');
        return Boolean(d) && !d.classList.contains('hidden');
      }

      async function openSharingDialog() {
        renderSharingDialog();
        if (!isSharingDialogOpen()) openDialog(document.getElementById('sharingDialog'), document.getElementById('sharingCloseBtn'));
        await refreshSharing();
      }

      function closeSharingDialog() {
        closeDialog(document.getElementById('sharingDialog'));
      }

      function h(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
      }
      const BTN_PRIMARY = 'min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition';
      const BTN_SECONDARY = 'min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 transition';
      const BTN_DANGER = 'min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white transition';
      const INPUT_CLS = 'min-h-[40px] w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-emerald-500';
      function actionBtn(label, cls, action, id, ariaLabel) {
        const b = h('button', cls, label);
        b.type = 'button';
        b.setAttribute('data-action', action);
        if (id) b.setAttribute('data-id', id);
        if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
        return b;
      }
      function section(title) {
        const s = h('section', 'space-y-3 border-t border-slate-800 pt-4');
        s.appendChild(h('h3', 'text-sm font-bold text-white', title));
        return s;
      }

      function renderSharingDialog() {
        const body = document.getElementById('sharingDialogBody');
        if (!body) return;
        // A background refresh redraws this window: keep what the person was typing.
        const viewKey = currentWs.kind + ':' + (currentWs.id || '');
        const kept = {};
        let focusedId = '';
        if (body.getAttribute('data-view') === viewKey) {
          body.querySelectorAll('input[id]').forEach(function (el) {
            kept[el.id] = el.type === 'checkbox' ? el.checked : el.value;
          });
          if (document.activeElement && body.contains(document.activeElement)) focusedId = document.activeElement.id || '';
        }
        body.setAttribute('data-view', viewKey);
        body.textContent = '';
        body.appendChild(h('p', 'text-xs text-slate-400 leading-relaxed',
          'في الميزانية المشتركة يرى كل الأعضاء كل معاملاتها وديونها وإعداداتها ويعدّلونها، ويُسجَّل مع كل معاملة من دفعها. ميزانيتك الشخصية تبقى خاصة بك ولا يراها أحد. الحد الأقصى ' + MAX_SHARED_MEMBERS + ' أشخاص في الميزانية الواحدة.'));

        if (sharing.needsUpdate) {
          const warn = h('p', 'rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200 leading-relaxed', SHARE_ERRORS.needs_update);
          warn.setAttribute('role', 'alert');
          body.appendChild(warn);
          return;
        }

        // Invitations waiting for this person.
        if (sharing.invites.length) {
          const s = section('دعوات لك');
          sharing.invites.forEach(function (inv) {
            const row = h('div', 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/40 bg-slate-950/60 p-3');
            const txt = h('div', 'text-xs');
            txt.appendChild(h('p', 'font-bold text-white', inv.budget_name));
            txt.appendChild(h('p', 'text-slate-400', 'من: ' + (inv.invited_by || '—')));
            const btns = h('div', 'flex gap-2');
            btns.appendChild(actionBtn('قبول', BTN_PRIMARY, 'accept', inv.id, 'قبول دعوة ' + inv.budget_name));
            btns.appendChild(actionBtn('رفض', BTN_SECONDARY, 'decline', inv.id, 'رفض دعوة ' + inv.budget_name));
            row.appendChild(txt);
            row.appendChild(btns);
            s.appendChild(row);
          });
          body.appendChild(s);
        }

        // The open shared budget.
        const b = currentBudget();
        if (b) {
          const s = section('الميزانية المفتوحة: ' + b.name);
          const list = h('ul', 'space-y-2');
          b.members.forEach(function (m) {
            const li = h('li', 'flex flex-wrap items-center justify-between gap-2 text-xs');
            const who = h('span', 'text-slate-200 break-all', m.email + (m.user_id === currentUserId ? ' (أنت)' : '') + (m.is_owner ? ' — صاحب الميزانية' : ''));
            li.appendChild(who);
            if (b.is_owner && !m.is_owner) li.appendChild(actionBtn('إزالة', BTN_SECONDARY, 'remove', m.user_id, 'إزالة ' + m.email));
            list.appendChild(li);
          });
          s.appendChild(list);
          if (b.is_owner) {
            if (b.invites.length) {
              s.appendChild(h('p', 'text-xs font-semibold text-slate-300', 'دعوات بانتظار القبول'));
              const inv = h('ul', 'space-y-2');
              b.invites.forEach(function (i) {
                const li = h('li', 'flex flex-wrap items-center justify-between gap-2 text-xs');
                li.appendChild(h('span', 'text-slate-400 break-all', i.email));
                li.appendChild(actionBtn('إلغاء الدعوة', BTN_SECONDARY, 'cancelInvite', i.id, 'إلغاء دعوة ' + i.email));
                inv.appendChild(li);
              });
              s.appendChild(inv);
            }
            if (b.members.length + b.invites.length < MAX_SHARED_MEMBERS) {
              const form = h('form', 'space-y-2');
              form.setAttribute('data-form', 'invite');
              form.noValidate = true;
              const label = h('label', 'block text-xs font-semibold text-slate-300', 'دعوة شخص بالبريد الإلكتروني');
              label.htmlFor = 'shareInviteEmail';
              const row = h('div', 'flex gap-2');
              const input = h('input', INPUT_CLS);
              input.id = 'shareInviteEmail';
              input.type = 'email';
              input.dir = 'ltr';
              input.autocomplete = 'off';
              const send = h('button', BTN_PRIMARY + ' whitespace-nowrap shrink-0', 'إرسال الدعوة');
              send.type = 'submit';
              row.appendChild(input);
              row.appendChild(send);
              form.appendChild(label);
              form.appendChild(row);
              form.appendChild(h('p', 'text-[11px] text-slate-400 leading-relaxed', 'تظهر الدعوة لصاحب هذا البريد عند تسجيل دخوله إلى التطبيق. إن لم يكن لديه حساب، فاطلب منه إنشاء حساب بنفس البريد ثم قبول الدعوة.'));
              s.appendChild(form);
            } else {
              s.appendChild(h('p', 'text-xs text-amber-300', 'الميزانية ممتلئة (' + MAX_SHARED_MEMBERS + ' أشخاص بما فيهم الدعوات المنتظرة).'));
            }
            const rename = h('form', 'flex gap-2 items-end');
            rename.setAttribute('data-form', 'rename');
            rename.noValidate = true;
            const rwrap = h('div', 'flex-1 space-y-1');
            const rlabel = h('label', 'block text-xs font-semibold text-slate-300', 'اسم الميزانية');
            rlabel.htmlFor = 'shareRenameInput';
            const rinput = h('input', INPUT_CLS);
            rinput.id = 'shareRenameInput';
            rinput.maxLength = 60;
            rinput.value = b.name;
            rwrap.appendChild(rlabel);
            rwrap.appendChild(rinput);
            const rbtn = h('button', BTN_SECONDARY + ' whitespace-nowrap shrink-0', 'حفظ الاسم');
            rbtn.type = 'submit';
            rename.appendChild(rwrap);
            rename.appendChild(rbtn);
            s.appendChild(rename);
            s.appendChild(actionBtn('حذف الميزانية المشتركة لكل الأعضاء', BTN_DANGER, 'deleteBudget', b.id));
          } else {
            s.appendChild(actionBtn('مغادرة هذه الميزانية', BTN_DANGER, 'leave', b.id));
          }
          body.appendChild(s);
        }

        // All shared budgets.
        if (sharing.budgets.length) {
          const s = section('ميزانياتك المشتركة');
          sharing.budgets.forEach(function (bb) {
            const row = h('div', 'flex flex-wrap items-center justify-between gap-2 text-xs');
            const isOpen = currentWs.kind === 'shared' && currentWs.id === bb.id;
            row.appendChild(h('span', 'text-slate-200', bb.name + ' — ' + bb.members.length + ' ' + (bb.members.length === 1 ? 'عضو' : 'أعضاء') + (bb.is_owner ? ' (أنت صاحبها)' : '')));
            if (isOpen) row.appendChild(h('span', 'text-emerald-300 font-semibold', 'مفتوحة الآن'));
            else row.appendChild(actionBtn('فتح', BTN_SECONDARY, 'open', bb.id, 'فتح ' + bb.name));
            s.appendChild(row);
          });
          if (currentWs.kind === 'shared') s.appendChild(actionBtn('العودة إلى ميزانيتي الشخصية', BTN_SECONDARY, 'openPersonal'));
          body.appendChild(s);
        }

        // Create a new one.
        const c = section('ميزانية مشتركة جديدة');
        const form = h('form', 'space-y-2');
        form.setAttribute('data-form', 'create');
        form.noValidate = true;
        const label = h('label', 'block text-xs font-semibold text-slate-300', 'اسم الميزانية');
        label.htmlFor = 'shareCreateName';
        const input = h('input', INPUT_CLS);
        input.id = 'shareCreateName';
        input.maxLength = 60;
        input.placeholder = 'مثلاً: ميزانية البيت';
        form.appendChild(label);
        form.appendChild(input);
        if (currentWs.kind === 'personal' && state && state.transactions.length > 0 && !state.isSample) {
          const lab = h('label', 'flex items-start gap-2 text-xs text-slate-300');
          const cb = h('input', 'mt-0.5 w-4 h-4 accent-emerald-500');
          cb.type = 'checkbox';
          cb.id = 'shareCreateCopy';
          lab.appendChild(cb);
          lab.appendChild(h('span', '', 'ابدأها بنسخة من ميزانيتي الشخصية (سيراها كل الأعضاء). بدون ذلك تبدأ فارغة.'));
          form.appendChild(lab);
        }
        const create = h('button', BTN_PRIMARY, 'إنشاء الميزانية المشتركة');
        create.type = 'submit';
        form.appendChild(create);
        c.appendChild(form);
        body.appendChild(c);

        Object.keys(kept).forEach(function (id) {
          const el = document.getElementById(id);
          if (!el || !body.contains(el)) return;
          if (el.type === 'checkbox') el.checked = kept[id]; else el.value = kept[id];
        });
        if (focusedId) {
          const f = document.getElementById(focusedId);
          if (f && body.contains(f)) f.focus();
        }
      }

      async function sharingAction(action, id) {
        const b = currentBudget();
        if (action === 'accept') {
          const res = await Account.acceptInvite(id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
          closeSharingDialog();
          await switchWorkspace({ kind: 'shared', id: res.data.budget_id });
          showToast('انضممت إلى الميزانية المشتركة', 'ok');
        } else if (action === 'decline') {
          const res = await Account.declineInvite(id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
          renderSharingDialog();
        } else if (action === 'open' || action === 'openPersonal') {
          closeSharingDialog();
          await switchWorkspace(action === 'open' ? { kind: 'shared', id: id } : { kind: 'personal', id: null });
        } else if (action === 'cancelInvite') {
          const res = await Account.cancelInvite(id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
        } else if (action === 'remove' && b) {
          const m = b.members.find(function (x) { return x.user_id === id; });
          const choice = await askConfirm({
            title: 'إزالة ' + (m ? m.email : 'العضو') + '؟',
            message: 'لن يرى هذه الميزانية بعد الآن ولن يستطيع تعديلها. تبقى المعاملات التي أضافها.',
            confirmLabel: 'إزالة',
            cancelLabel: 'إلغاء',
            danger: true
          });
          if (choice !== 'confirm') return;
          const res = await Account.removeMember(b.id, id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
          showToast('تمت إزالة العضو', 'ok');
        } else if (action === 'leave' && b) {
          const choice = await askConfirm({
            title: 'مغادرة "' + b.name + '"؟',
            message: 'لن ترى هذه الميزانية بعد الآن. يمكن لصاحبها دعوتك مرة أخرى.',
            confirmLabel: 'مغادرة',
            cancelLabel: 'إلغاء',
            danger: true
          });
          if (choice !== 'confirm') return;
          const res = await Account.leaveBudget(b.id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          storageRemove(wsCacheKey(currentWs));
          closeSharingDialog();
          // Leave the budget first, so the refreshed list does not look like lost access.
          await openWorkspace({ kind: 'personal', id: null }, {});
          await refreshSharing();
          showToast('غادرت الميزانية المشتركة', 'ok');
        } else if (action === 'deleteBudget' && b) {
          const choice = await askConfirm({
            title: 'حذف "' + b.name + '" لكل الأعضاء؟',
            message: 'ستُحذف هذه الميزانية المشتركة وكل بياناتها نهائياً، ولن يراها أي عضو بعد الآن. ننصح بتنزيل نسخة احتياطية أولاً.',
            confirmLabel: 'حذف نهائياً',
            extraLabel: 'تنزيل نسخة احتياطية',
            cancelLabel: 'إلغاء',
            danger: true
          });
          if (choice === 'extra') return downloadBackup();
          if (choice !== 'confirm') return;
          const res = await Account.deleteSharedBudget(b.id);
          if (res.error) return showToast(shareError(res.error), 'warn');
          storageRemove(wsCacheKey(currentWs));
          closeSharingDialog();
          // Leave the budget first, so the refreshed list does not look like lost access.
          await openWorkspace({ kind: 'personal', id: null }, {});
          await refreshSharing();
          showToast('حُذفت الميزانية المشتركة', 'ok');
        }
      }

      async function sharingSubmit(kind, form) {
        const b = currentBudget();
        const busy = function (on) { form.querySelectorAll('button, input').forEach(function (el) { el.disabled = on; }); };
        if (kind === 'invite' && b) {
          const email = document.getElementById('shareInviteEmail').value.trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast(SHARE_ERRORS.invalid_email, 'warn');
          busy(true);
          const res = await Account.invite(b.id, email);
          busy(false);
          if (res.error) return showToast(shareError(res.error), 'warn');
          const inviteInput = document.getElementById('shareInviteEmail');
          if (inviteInput) inviteInput.value = '';
          await refreshSharing();
          showToast('أُرسلت الدعوة إلى ' + email + '. ستظهر له عند تسجيل دخوله بهذا البريد.', 'ok');
        } else if (kind === 'rename' && b) {
          const name = document.getElementById('shareRenameInput').value.trim();
          if (!name) return showToast(SHARE_ERRORS.invalid_name, 'warn');
          busy(true);
          const res = await Account.renameBudget(b.id, name);
          busy(false);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
          showToast('تم تغيير الاسم', 'ok');
        } else if (kind === 'create') {
          const name = document.getElementById('shareCreateName').value.trim();
          if (!name) return showToast(SHARE_ERRORS.invalid_name, 'warn');
          const copy = document.getElementById('shareCreateCopy');
          let data;
          if (copy && copy.checked) {
            flushSave();
            data = JSON.parse(lastSavedStateJson || JSON.stringify(state));
            data.lastBackupAt = '';
          } else {
            data = getEmptyState();
          }
          data.isSample = false;
          busy(true);
          const res = await Account.createSharedBudget(name, data);
          busy(false);
          if (res.error) return showToast(shareError(res.error), 'warn');
          await refreshSharing();
          await switchWorkspace({ kind: 'shared', id: res.data.id });
          await openSharingDialog();
          const invite = document.getElementById('shareInviteEmail');
          if (invite) invite.focus();
          showToast('أُنشئت الميزانية المشتركة. ادعُ الأعضاء بالبريد الإلكتروني.', 'ok');
        }
      }

      // -------------------------------------------------------------------------
      // Signing out and deleting the account
      // -------------------------------------------------------------------------
      async function signOutFlow() {
        flushSave();
        if (dirty) await uploadNow();
        if (hasUnsentChanges()) {
          const choice = await askConfirm({
            title: 'تغييرات لم تصل إلى حسابك',
            message: 'بعض تغييراتك الأخيرة محفوظة على هذا الجهاز فقط ولم تُرفع إلى حسابك بعد (لا يوجد اتصال). تسجيل الخروج يحذف نسخة الجهاز، فتضيع هذه التغييرات. نزّل نسخة احتياطية أو انتظر عودة الاتصال.',
            confirmLabel: 'تسجيل الخروج على أي حال',
            extraLabel: 'تنزيل نسخة احتياطية',
            cancelLabel: 'إلغاء',
            danger: true
          });
          if (choice === 'extra') {
            downloadBackup();
            return;
          }
          if (choice !== 'confirm') return;
        }
        stopSync();
        userStorageKeys().forEach(storageRemove);
        cacheKey = null;
        Account.signOut();
      }

      async function deleteAccountFlow() {
        const owned = sharing.budgets.filter(function (b) { return b.is_owner; });
        const choice = await askConfirm({
          title: 'حذف حسابك نهائياً؟',
          message: 'سيُحذف حسابك وكل بياناتك المحفوظة فيه من الخادم ومن هذا المتصفح، ولا يمكن استرجاعها.' +
            (owned.length ? ' وستُحذف أيضاً ' + (owned.length === 1 ? 'الميزانية المشتركة التي أنشأتها' : owned.length + ' ميزانيات مشتركة أنشأتها') + ' لكل أعضائها.' : '') +
            ' ننصحك بتنزيل نسخة احتياطية أولاً.',
          confirmLabel: 'حذف الحساب نهائياً',
          extraLabel: 'تنزيل نسخة احتياطية',
          cancelLabel: 'إلغاء',
          danger: true
        });
        if (choice === 'extra') {
          downloadBackup();
          return;
        }
        if (choice !== 'confirm') return;
        const res = await Account.deleteAccount();
        if (res.error) {
          showToast(res.error.kind === 'offline' ? 'تعذر الاتصال بالخادم. حاول مرة أخرى.' : 'تعذر حذف الحساب. حاول مرة أخرى.', 'warn');
          return;
        }
        stopSync();
        userStorageKeys().forEach(storageRemove);
        cacheKey = null;
        Account.signOut();
      }

      function applyTheme() {
        const isLight = state.theme !== 'dark';
        const htmlEl = document.documentElement;
        htmlEl.classList.toggle('light', isLight);
        htmlEl.classList.toggle('dark', !isLight);
        const lbl = document.getElementById('themeToggleLabel');
        if (lbl) lbl.textContent = isLight ? 'الوضع الليلي' : 'الوضع النهاري';
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', isLight ? '#F7F3EB' : '#060b14');
        // Remembered so the sign-in screen opens in the same theme next time.
        try {
          window.localStorage.setItem(THEME_HINT_KEY, isLight ? 'light' : 'dark');
        } catch (err) { /* not important */ }
      }

      function applyTrackerSubView() {
        const mode = state.trackerSubView || 'daily';
        const dailyEl = document.getElementById('trackerMainWorkspace');
        const momEl = document.getElementById('monthComparisonSection');
        const btnDaily = document.getElementById('subViewDailyBtn');
        const btnMom = document.getElementById('subViewMomBtn');
        const btnAll = document.getElementById('subViewAllBtn');

        const activeCls = 'min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950 transition';
        const idleCls = 'min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-300 hover:text-white transition';

        setPressed(btnDaily.id, mode === 'daily', activeCls, idleCls);
        setPressed(btnMom.id, mode === 'mom', activeCls, idleCls);
        setPressed(btnAll.id, mode === 'all', activeCls, idleCls);

        if (mode === 'daily') {
          dailyEl.classList.remove('hidden');
          momEl.classList.add('hidden');
        } else if (mode === 'mom') {
          dailyEl.classList.add('hidden');
          momEl.classList.remove('hidden');
          renderMonthComparison();
        } else {
          dailyEl.classList.remove('hidden');
          momEl.classList.remove('hidden');
          renderMonthComparison();
        }
      }

      function getChartColors() {
        const isLight = state.theme === 'light';
        return {
          tick: isLight ? '#574B40' : '#C6B9AA',
          legend: isLight ? '#1C1613' : '#FAF6F0',
          grid: isLight ? 'rgba(138, 105, 36, 0.12)' : 'rgba(212, 175, 55, 0.14)'
        };
      }

      // action (optional): { label, onClick } shown as a button inside the message.
      function showToast(message, tone, action) {
        const container = document.getElementById('toastContainer');
        if (!container) return;
        const toast = document.createElement('div');
        const borderClass = tone === 'warn' ? 'border-amber-500/40 text-amber-200' : 'border-emerald-500/40 text-emerald-200';
        toast.className = 'pointer-events-auto flex items-center gap-3 px-4 py-2.5 rounded-xl bg-slate-900/95 border ' + borderClass + ' text-xs font-medium shadow-xl transition-all duration-300';
        const text = document.createElement('span');
        text.textContent = message;
        toast.appendChild(text);
        let removed = false;
        function remove() {
          if (removed) return;
          removed = true;
          toast.style.opacity = '0';
          setTimeout(function () {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
          }, 250);
        }
        if (action && typeof action.onClick === 'function') {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'shrink-0 min-h-[32px] px-3 py-1 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950 hover:bg-emerald-400';
          btn.textContent = action.label;
          btn.addEventListener('click', function () {
            remove();
            action.onClick();
          });
          toast.appendChild(btn);
        }
        container.appendChild(toast);
        setTimeout(remove, action ? 8000 : 3200);
      }

      function formatCurrency(val) {
        const num = Number.isFinite(val) ? val : 0;
        const sign = num < 0 ? '-' : '';
        return sign + Math.round(Math.abs(num)).toLocaleString('en-US') + ' ج.م';
      }

      // Recorded amounts: piastres are shown only when the amount has them.
      function formatAmount(val) {
        const num = Number.isFinite(val) ? val : 0;
        const cents = Math.round(Math.abs(num) * 100);
        if (cents % 100 === 0) return formatCurrency(num);
        return (num < 0 ? '-' : '') + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ج.م';
      }

      function formatCurrencyExact(val) {
        const num = Number.isFinite(val) ? val : 0;
        const sign = num < 0 ? '-' : '';
        return sign + Math.abs(num).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        }) + ' ج.م';
      }

      function formatMonthLabel(ym) {
        if (!ym || ym === 'ALL') return 'كل الأشهر';
        const parts = String(ym).split('-');
        if (parts.length !== 2) return ym;
        return (ARABIC_MONTHS[parts[1]] || parts[1]) + ' ' + parts[0];
      }

      function catAr(key) {
        if (state && Array.isArray(state.categories)) {
          const found = state.categories.find(function (c) { return c.name === key; });
          if (found && found.label) return found.label;
        }
        return CATEGORY_LABELS[key] || key;
      }

      function syncCategoryDropdowns() {
        const txCatSel = document.getElementById('txCategory');
        const filterCatSel = document.getElementById('txFilterCategory');
        if (!txCatSel || !filterCatSel) return;

        const prevTxCat = txCatSel.value;
        const prevFilterCat = filterCatSel.value;

        txCatSel.innerHTML = '';
        state.categories.forEach(function (c) {
          const opt = document.createElement('option');
          opt.value = c.name;
          opt.textContent = catAr(c.name);
          txCatSel.appendChild(opt);
        });
        const salaryOpt = document.createElement('option');
        salaryOpt.value = 'Salary';
        salaryOpt.textContent = CATEGORY_LABELS['Salary'];
        txCatSel.appendChild(salaryOpt);

        if (prevTxCat && Array.from(txCatSel.options).some(function (o) { return o.value === prevTxCat; })) {
          txCatSel.value = prevTxCat;
        }

        filterCatSel.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = 'ALL';
        allOpt.textContent = 'كل الفئات';
        filterCatSel.appendChild(allOpt);

        const seen = {};
        state.categories.forEach(function (c) {
          seen[c.name] = true;
          const opt = document.createElement('option');
          opt.value = c.name;
          opt.textContent = catAr(c.name);
          filterCatSel.appendChild(opt);
        });
        state.transactions.forEach(function (t) {
          if (t.category && !seen[t.category] && t.category !== 'Salary') {
            seen[t.category] = true;
            const opt = document.createElement('option');
            opt.value = t.category;
            opt.textContent = catAr(t.category);
            filterCatSel.appendChild(opt);
          }
        });
        const filterSalaryOpt = document.createElement('option');
        filterSalaryOpt.value = 'Salary';
        filterSalaryOpt.textContent = CATEGORY_LABELS['Salary'];
        filterCatSel.appendChild(filterSalaryOpt);

        if (prevFilterCat && Array.from(filterCatSel.options).some(function (o) { return o.value === prevFilterCat; })) {
          filterCatSel.value = prevFilterCat;
        } else {
          filterCatSel.value = 'ALL';
        }
      }

      function bucketAr(key) {
        return BUCKET_LABELS[key] || key;
      }

      function methodAr(key) {
        return METHOD_LABELS[key] || key;
      }

      // Months that have transactions, plus the current month and any month
      // the user has selected, newest first.
      function getAvailableMonths() {
        const set = {};
        set[currentYm()] = true;
        [state.activeMonth, state.compareMonthA, state.compareMonthB].forEach(function (ym) {
          if (isValidYm(ym)) set[ym] = true;
        });
        state.transactions.forEach(function (t) {
          const ym = String(t.date || '').slice(0, 7);
          if (isValidYm(ym)) set[ym] = true;
        });
        return Object.keys(set).sort().reverse();
      }

      // How many months the "all months" view covers, used to scale monthly limits.
      function allMonthsSpan() {
        const yms = state.transactions.map(function (t) { return String(t.date || '').slice(0, 7); }).filter(isValidYm);
        if (yms.length === 0) return 1;
        yms.sort();
        return monthSpan(yms[0], yms[yms.length - 1]);
      }

      function populateMonthSelectors() {
        const months = getAvailableMonths();
        const activeSel = document.getElementById('activeMonthSelect');
        const compASel = document.getElementById('compareMonthA');
        const compBSel = document.getElementById('compareMonthB');

        activeSel.innerHTML = '';
        months.forEach(function (m) {
          const opt = document.createElement('option');
          opt.value = m;
          opt.textContent = formatMonthLabel(m);
          activeSel.appendChild(opt);
        });
        const allOpt = document.createElement('option');
        allOpt.value = 'ALL';
        allOpt.textContent = 'كل الأشهر (إجمالي)';
        activeSel.appendChild(allOpt);
        activeSel.value = state.activeMonth || months[0];

        [compASel, compBSel].forEach(function (sel, idx) {
          sel.innerHTML = '';
          months.forEach(function (m) {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = formatMonthLabel(m);
            sel.appendChild(opt);
          });
          if (idx === 0) {
            sel.value = state.compareMonthA && setHas(months, state.compareMonthA) ? state.compareMonthA : months[0];
            state.compareMonthA = sel.value;
          } else {
            sel.value = state.compareMonthB && setHas(months, state.compareMonthB) ? state.compareMonthB : (months[1] || months[0]);
            state.compareMonthB = sel.value;
          }
        });
      }

      function setHas(arr, val) {
        return arr.indexOf(val) !== -1;
      }

      // =========================================================================
      // Monthly figures for the month in view. "All months" gives monthly averages.
      // =========================================================================
      function getMonthlyView(ym) {
        const key = ym || state.activeMonth || currentYm();
        const s = getMonthSummary(key);
        const span = key === 'ALL' ? allMonthsSpan() : 1;
        return {
          ym: key,
          span: span,
          summary: s,
          income: s.income / span,
          totalExpense: s.totalExpense / span,
          needs: s.needs / span,
          wants: s.wants / span,
          savingsDebt: s.savingsDebt / span
        };
      }

      // What can be put to work each month: income minus all spending, or, when
      // nothing is left over, what the user already sets aside for savings and debt.
      function getDeployableSurplus() {
        const v = getMonthlyView();
        const income = v.income > 0 ? v.income : (Number(state.monthlyIncomeBaseline) || 0);
        const net = income - v.totalExpense;
        if (net > 0) return Math.round(net);
        if (v.savingsDebt > 0) return Math.round(v.savingsDebt);
        return 0;
      }

      // The same money can only go one place, so each target is set on its own.
      function sendSurplusTo(target) {
        const amount = getDeployableSurplus();
        if (amount <= 0) {
          showToast('لا يوجد فائض في هذه الفترة لتوجيهه. أضف دخلك أو قلّل المصروفات أولاً.', 'warn');
          return;
        }
        if (target === 'debt') {
          state.debtExtraBudget = Math.min(amount, LIMITS.amount);
        } else {
          state.compound.monthly = Math.min(amount, LIMITS.amount);
        }
        saveState();
        syncInputsFromState();
        if (target === 'debt') renderDebtPlanner();
        else renderCompoundCalculator();

        const label = state.activeMonth === 'ALL' ? ' (متوسط شهري)' : '';
        const where = target === 'debt' ? 'الدفعة الإضافية في خطة الديون' : 'الإيداع الشهري في حاسبة الادخار';
        const badge = document.getElementById('surplusSyncedBadge');
        if (badge) {
          badge.textContent = 'تم توجيه ' + formatCurrency(amount) + label + ' إلى ' + where;
          badge.classList.remove('hidden');
        }
        showToast('تم ضبط ' + where + ' على ' + formatCurrency(amount) + label, 'ok');
      }

      function chooseSurplusTarget() {
        const amount = getDeployableSurplus();
        if (amount <= 0) {
          sendSurplusTo('savings');
          return;
        }
        askConfirm({
          title: 'أين تريد توجيه الفائض؟',
          message: 'فائضك ' + formatCurrency(amount) + ' شهرياً' + (state.activeMonth === 'ALL' ? ' (متوسط كل الأشهر)' : '') +
            '. اختر وجهة واحدة حتى لا يُحسب المبلغ نفسه مرتين.',
          confirmLabel: 'حاسبة الادخار',
          extraLabel: 'خطة سداد الديون',
          cancelLabel: 'إلغاء'
        }).then(function (choice) {
          if (choice === 'confirm') sendSurplusTo('savings');
          else if (choice === 'extra') sendSurplusTo('debt');
        });
      }

      // ==========================================
      // محاكاة سداد الديون المتعددة
      // ==========================================
      function simulateMultiDebt(debtsInput, extraMonthly, mode) {
        const validDebts = debtsInput.filter(function (d) { return d.balance > 0; });
        if (validDebts.length === 0) {
          return { totalInterest: 0, months: 0, unpayable: false, firstWinMonth: 0, order: [], orderIds: [], series: [0] };
        }

        const items = validDebts.map(function (d) {
          return {
            id: d.id,
            name: d.name,
            balance: Number(d.balance) || 0,
            apr: Number(d.apr) || 0,
            minPay: Math.max(1, Number(d.minPay) || 0)
          };
        });

        if (mode === 'avalanche') {
          items.sort(function (a, b) { return b.apr - a.apr || a.balance - b.balance; });
        } else if (mode === 'snowball') {
          items.sort(function (a, b) { return a.balance - b.balance || b.apr - a.apr; });
        }

        const orderNames = items.map(function (i) { return i.name; });
        const orderIds = items.map(function (i) { return i.id; });
        const totalMinPool = items.reduce(function (acc, i) { return acc + i.minPay; }, 0);
        const monthlyBudget = totalMinPool + (mode === 'minimums' ? 0 : Math.max(0, Number(extraMonthly) || 0));

        let month = 0;
        let totalInterest = 0;
        let firstWinMonth = 0;
        const maxMonths = 360;
        const series = [items.reduce(function (s, i) { return s + i.balance; }, 0)];

        while (month < maxMonths) {
          const remainingTotal = items.reduce(function (s, i) { return s + i.balance; }, 0);
          if (remainingTotal <= 0.01) break;
          month++;

          for (let i = 0; i < items.length; i++) {
            if (items[i].balance > 0) {
              const monthlyRate = (items[i].apr / 100) / 12;
              const interest = items[i].balance * monthlyRate;
              items[i].balance += interest;
              totalInterest += interest;
            }
          }

          let availablePool = monthlyBudget;

          for (let i = 0; i < items.length; i++) {
            if (items[i].balance > 0) {
              const pay = Math.min(items[i].balance, items[i].minPay, availablePool);
              items[i].balance -= pay;
              availablePool -= pay;
              if (items[i].balance <= 0.01 && firstWinMonth === 0) {
                firstWinMonth = month;
              }
            }
          }

          if (availablePool > 0 && mode !== 'minimums') {
            for (let i = 0; i < items.length; i++) {
              if (items[i].balance > 0 && availablePool > 0) {
                const extraPay = Math.min(items[i].balance, availablePool);
                items[i].balance -= extraPay;
                availablePool -= extraPay;
                if (items[i].balance <= 0.01 && firstWinMonth === 0) {
                  firstWinMonth = month;
                }
              }
            }
          }

          const endBal = items.reduce(function (s, i) { return s + Math.max(0, i.balance); }, 0);
          series.push(Math.round(endBal));
        }

        const finalRemaining = items.reduce(function (s, i) { return s + Math.max(0, i.balance); }, 0);
        return {
          totalInterest: totalInterest,
          months: month,
          unpayable: finalRemaining > 1,
          firstWinMonth: firstWinMonth,
          order: orderNames,
          orderIds: orderIds,
          series: series
        };
      }

      function getMonthSummary(ym) {
        const txs = state.transactions.filter(function (t) {
          return ym === 'ALL' ? true : (t.date && t.date.slice(0, 7) === ym);
        });
        const income = txs
          .filter(function (t) { return t.type === 'income'; })
          .reduce(function (s, t) { return s + Number(t.amount || 0); }, 0);
        const expenses = txs.filter(function (t) { return t.type === 'expense'; });
        const totalExpense = expenses.reduce(function (s, t) { return s + Number(t.amount || 0); }, 0);
        const needs = expenses.filter(function (t) { return t.bucket === 'Need'; }).reduce(function (s, t) { return s + Number(t.amount || 0); }, 0);
        const wants = expenses.filter(function (t) { return t.bucket === 'Want'; }).reduce(function (s, t) { return s + Number(t.amount || 0); }, 0);
        const savingsDebt = expenses.filter(function (t) { return t.bucket === 'Savings/Debt'; }).reduce(function (s, t) { return s + Number(t.amount || 0); }, 0);

        const catMap = {};
        expenses.forEach(function (t) {
          catMap[t.category] = (catMap[t.category] || 0) + Number(t.amount || 0);
        });

        return {
          txs: txs,
          income: income,
          totalExpense: totalExpense,
          net: income - totalExpense,
          needs: needs,
          wants: wants,
          savingsDebt: savingsDebt,
          catMap: catMap
        };
      }

      // ==========================================
      // عرض المقارنة الشهرية (شهر بشهر)
      // ==========================================
      // Percentage change, or a word when there is nothing to compare against.
      function pctChangeText(valA, valB) {
        if (Math.abs(valB) < 0.005) return Math.abs(valA) < 0.005 ? '—' : 'جديد';
        const pct = ((valA - valB) / Math.abs(valB)) * 100;
        return (pct > 0 ? '+' : '') + pct.toFixed(1) + '%';
      }

      function renderMonthComparison() {
        const mA = state.compareMonthA || currentYm();
        const mB = state.compareMonthB || shiftYm(mA, -1);
        const sumA = getMonthSummary(mA);
        const sumB = getMonthSummary(mB);

        const labelA = formatMonthLabel(mA);
        const labelB = formatMonthLabel(mB);

        document.getElementById('momColHeaderA').textContent = labelA;
        document.getElementById('momColHeaderB').textContent = labelB;

        function formatDeltaText(valA, valB, invertGood) {
          const diff = valA - valB;
          const sign = diff > 0 ? '+' : '';
          const pctText = pctChangeText(valA, valB);
          let color = 'text-slate-400';
          if (Math.abs(diff) > 0.01) {
            const isPositiveGood = !invertGood;
            const good = isPositiveGood ? diff > 0 : diff < 0;
            color = good ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold';
          }
          return {
            html: '<span class="' + color + '" dir="ltr">' + sign + formatCurrency(diff) + ' (' + pctText + ')</span> <span class="text-slate-500">مقابل ' + escapeHtml(labelB) + '</span>'
          };
        }

        document.getElementById('momIncomeVal').textContent = formatCurrency(sumA.income);
        document.getElementById('momIncomeDelta').innerHTML = formatDeltaText(sumA.income, sumB.income, false).html;

        document.getElementById('momExpenseVal').textContent = formatCurrency(sumA.totalExpense);
        document.getElementById('momExpenseDelta').innerHTML = formatDeltaText(sumA.totalExpense, sumB.totalExpense, true).html;

        document.getElementById('momNetVal').textContent = formatCurrency(sumA.net);
        document.getElementById('momNetDelta').innerHTML = formatDeltaText(sumA.net, sumB.net, false).html;

        document.getElementById('momSavingsVal').textContent = formatCurrency(sumA.savingsDebt);
        document.getElementById('momSavingsDelta').innerHTML = formatDeltaText(sumA.savingsDebt, sumB.savingsDebt, false).html;

        const tbody = document.getElementById('momTableBody');
        tbody.innerHTML = '';

        const catLabels = [];
        const dataA = [];
        const dataB = [];

        state.categories.forEach(function (cat) {
          const vA = sumA.catMap[cat.name] || 0;
          const vB = sumB.catMap[cat.name] || 0;
          const diff = vA - vB;
          const sign = diff > 0 ? '+' : '';

          catLabels.push(catAr(cat.name));
          dataA.push(vA);
          dataB.push(vB);

          const isSavingsCat = cat.bucket === 'Savings/Debt';
          let diffClass = 'text-slate-400';
          if (Math.abs(diff) > 0.01) {
            const good = isSavingsCat ? diff > 0 : diff < 0;
            diffClass = good ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold';
          }

          const tr = document.createElement('tr');
          tr.className = 'hover:bg-slate-900/60';
          tr.innerHTML =
            '<td class="py-2 px-2 font-sans font-semibold text-white">' + escapeHtml(catAr(cat.name)) + '</td>' +
            '<td class="py-2 px-2 text-left text-slate-300" dir="ltr">' + formatCurrency(vB) + '</td>' +
            '<td class="py-2 px-2 text-left text-white font-semibold" dir="ltr">' + formatCurrency(vA) + '</td>' +
            '<td class="py-2 px-2 text-left ' + diffClass + '" dir="ltr">' + sign + formatCurrency(diff) + '</td>' +
            '<td class="py-2 px-2 text-left ' + diffClass + '" dir="ltr">' + pctChangeText(vA, vB) + '</td>';
          tbody.appendChild(tr);
        });

        const cc = getChartColors();
        upsertChart('momComparison', 'momComparisonChart', {
          type: 'bar',
          data: {
            labels: catLabels,
            datasets: [
              {
                label: labelB,
                data: dataB,
                backgroundColor: '#38bdf8',
                borderRadius: 4
              },
              {
                label: labelA,
                data: dataA,
                backgroundColor: '#10b981',
                borderRadius: 4
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: { ticks: { color: cc.legend, font: { family: 'Cairo', size: 10 } }, grid: { display: false } },
              y: { ticks: { color: cc.tick }, grid: { color: cc.grid } }
            },
            plugins: {
              legend: { labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } } }
            }
          }
        });
      }

      // ==========================================
      // تحديث المؤشرات العلوية ومتتبع الميزانية
      // ==========================================
      function renderQuickTemplates() {
        if (!Array.isArray(state.quickTemplates)) {
          state.quickTemplates = getDefaultQuickTemplates();
        }
        const barEl = document.getElementById('quickTemplatesBar');
        const editListEl = document.getElementById('quickTplEditList');
        const catSelectEl = document.getElementById('quickTplCategory');

        if (catSelectEl) {
          const prevVal = catSelectEl.value;
          const catOpts = (state.categories || []).map(function (c) {
            return '<option value="' + escapeHtml(c.name) + '">' + escapeHtml(c.label || catAr(c.name)) + '</option>';
          });
          catOpts.push('<option value="Salary">الراتب والدخل</option>');
          catSelectEl.innerHTML = catOpts.join('');
          if (prevVal && Array.from(catSelectEl.options).some(function (o) { return o.value === prevVal; })) {
            catSelectEl.value = prevVal;
          }
        }

        if (barEl) {
          if (state.quickTemplates.length === 0) {
            barEl.innerHTML = '<span class="text-[11px] text-slate-400">لا توجد اختصارات سريعة حالياً — اضغط "⚙️ تخصيص الاختصارات السريعة" لإضافة اختصارك.</span>';
          } else {
            barEl.innerHTML = state.quickTemplates.map(function (qt) {
              const isInc = qt.type === 'income';
              const colorCls = isInc
                ? 'text-sky-300 border-sky-500/30 bg-sky-950/40 hover:bg-sky-900/50'
                : 'text-emerald-300 border-slate-800 bg-slate-950 hover:bg-slate-800';
              return '<div class="inline-flex items-center rounded-xl border border-slate-800/90 bg-slate-950 overflow-hidden">' +
                '<button type="button" data-quick-id="' + escapeHtml(qt.id) + '" title="' + escapeHtml((qt.desc || qt.label) + ' — ' + formatAmount(qt.amount)) + '" class="quick-tx-btn min-h-[34px] px-2.5 py-1 text-[11px] font-semibold ' + colorCls + ' transition flex items-center gap-1">' +
                  '<span>+ ' + escapeHtml(qt.label) + '</span>' +
                  '<span class="text-[10px] opacity-75 font-mono num-ltr">(' + formatAmount(qt.amount) + ')</span>' +
                '</button>' +
                '<button type="button" data-del-qt="' + escapeHtml(qt.id) + '" aria-label="حذف اختصار ' + escapeHtml(qt.label) + '" title="حذف هذا الاختصار" class="del-quick-tpl-btn min-h-[34px] px-2 py-1 text-[10px] font-bold text-slate-400 hover:text-rose-400 hover:bg-rose-950/50 border-r border-slate-800/80 transition">✕</button>' +
              '</div>';
            }).join('');
          }
        }

        if (editListEl) {
          if (state.quickTemplates.length === 0) {
            editListEl.innerHTML = '<div class="text-[11px] text-slate-400 text-center py-2">القائمة فارغة. أضف اختصاراً جديداً من النموذج أعلاه أو اضغط "استعادة الافتراضي".</div>';
          } else {
            editListEl.innerHTML = state.quickTemplates.map(function (qt) {
              return '<div class="flex flex-wrap items-center justify-between gap-2 bg-slate-900/90 border border-slate-800 rounded-xl px-3 py-2 text-xs">' +
                '<div class="flex flex-wrap items-center gap-2 flex-1 min-w-[180px]">' +
                  '<input type="text" maxlength="40" data-qt-edit-label="' + escapeHtml(qt.id) + '" value="' + escapeHtml(qt.label) + '" aria-label="اسم الاختصار" class="qt-inline-label min-h-[32px] w-28 sm:w-36 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-semibold" />' +
                  '<input type="number" min="0.01" step="0.01" max="' + LIMITS.amount + '" data-qt-edit-amount="' + escapeHtml(qt.id) + '" value="' + Number(qt.amount) + '" aria-label="مبلغ الاختصار بالجنيه" class="qt-inline-amount min-h-[32px] w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-emerald-400 font-mono" dir="ltr" />' +
                  '<span class="text-[11px] text-slate-400">' + escapeHtml(catAr(qt.category)) + ' • ' + escapeHtml(methodAr(qt.method)) + '</span>' +
                '</div>' +
                '<div class="flex items-center gap-1.5">' +
                  '<button type="button" data-save-qt="' + escapeHtml(qt.id) + '" aria-label="حفظ تعديل اختصار ' + escapeHtml(qt.label) + '" class="save-quick-tpl-btn min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/30 transition">حفظ التعديل</button>' +
                  '<button type="button" data-del-qt="' + escapeHtml(qt.id) + '" aria-label="حذف اختصار ' + escapeHtml(qt.label) + '" class="del-quick-tpl-btn min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-950/60 hover:bg-rose-900 text-rose-300 transition">حذف ✕</button>' +
                '</div>' +
              '</div>';
            }).join('');
          }
        }
      }

      // =========================================================================
      // محرك تشخيص الحالات المالية وتخصيص أفضل استراتيجية ميزانية (6 حالات قياسية)
      // =========================================================================
      function analyzeFinancialCase(params) {
        // Callers only diagnose when there is a real income figure.
        const income = Math.max(1, Number(params && params.income) || 0);
        const monthlyExpenses = Math.max(0, Number(params && params.monthlyExpenses) || 0);
        const totalDebt = Math.max(0, Number(params && params.totalDebt) || 0);
        const monthlyDebtPay = Math.max(0, (totalDebt > 0 ? (Number(params && params.monthlyDebtPay) || Math.round(totalDebt / 18)) : 0));
        const debtType = String((params && params.debtType) || (totalDebt > 0 ? 'high_apr' : 'none'));
        const primaryGoal = String((params && params.primaryGoal) || 'debt_free');

        const expRatio = Math.round((monthlyExpenses / income) * 100);
        const dtiRatio = Math.round((monthlyDebtPay / income) * 100);
        const annualDebtRatio = Math.round((totalDebt / (income * 12)) * 100);
        const totalCommittedPct = expRatio + dtiRatio;
        const freeSurplus = income - monthlyExpenses - monthlyDebtPay;

        let caseId = 'balanced_50_30_20';
        let caseTag = 'الحالة 5: التوازن المالي المستقر';
        let title = 'استراتيجية التوازن الذهبي القياسية (50% أساسيات / 30% رغبات / 20% ادخار وديون)';
        let needsPct = 50;
        let wantsPct = 30;
        let savingsDebtPct = 20;
        let budgetMode = '503020';
        let debtMethod = 'الادخار المتوازن + سداد منتظم';
        let rationale = 'مصروفاتك الأساسية تقع ضمن النطاق الآمن (أقل من 55% من الدخل) وعبء الديون منخفض ومتوافق مع قاعدة 20/10، مما يتيح تطبيق قاعدة 50/30/20 الكلاسيكية بأريحية.';

        if (totalCommittedPct >= 92 || dtiRatio >= 35 || freeSurplus < 0) {
          caseId = 'emergency_rescue_75_5_20';
          caseTag = 'الحالة 1: طوارئ مالية وعجز نقدي (تتطلب تدخلاً فورياً)';
          title = 'استراتيجية الإنقاذ المالي والميزانية الصفرية (75% أساسيات / 5% رغبات / 20% سداد ديون وطوارئ)';
          needsPct = 75;
          wantsPct = 5;
          savingsDebtPct = 20;
          budgetMode = 'zerobased';
          debtMethod = debtType === 'zero_apr' ? 'كرة الثلج (Snowball) لتحرير السيولة فوراً' : 'الانهيار الجليدي (Avalanche) لإيقاف نزيف الفوائد';
          rationale = 'إجمالي المصروفات والأقساط يستهلك ' + totalCommittedPct + '% من دخلك الشهري. تم تفعيل الميزانية الصفرية (Zero-Based) وتجميد الرغبات عند 5% فقط لتوجيه 20% نحو فك الاختناق النقدي وسداد الديون.';
        } else if (totalDebt > 0 && (debtType === 'high_apr' || dtiRatio >= 18 || annualDebtRatio >= 20)) {
          caseId = 'high_debt_avalanche_50_15_35';
          caseTag = 'الحالة 2: عبء ديون مرتفع الفائدة (تجاوز سقف 20/10)';
          title = 'استراتيجية درع الانهيار الجليدي المكثف للديون (50% أساسيات / 15% رغبات / 35% سداد ديون وطوارئ)';
          needsPct = 50;
          wantsPct = 15;
          savingsDebtPct = 35;
          budgetMode = 'zerobased';
          debtMethod = 'طريقة الانهيار الجليدي (Avalanche — الأعلى فائدة APR أولاً)';
          rationale = 'نظراً لوجود ديون بفائدة مرتفعة أو تجاوز عبء القسط الشهري (' + dtiRatio + '%) للحد الآمن (10%–15%)، تم خفض الرغبات إلى 15% ومضاعفة مخصص سداد الديون إلى 35% لتوفير آلاف الجنيهات من الفوائد البنكية.';
        } else if (totalDebt > 0 && (debtType === 'zero_apr' || dtiRatio >= 8 || primaryGoal === 'debt_free')) {
          caseId = 'installment_snowball_55_20_25';
          caseTag = 'الحالة 3: إدارة وإغلاق الأقساط الشهرية (0% فائدة)';
          title = 'استراتيجية تسارع كرة الثلج لإغلاق الأقساط (55% أساسيات / 20% رغبات / 25% إغلاق أقساط وادخار)';
          needsPct = 55;
          wantsPct = 20;
          savingsDebtPct = 25;
          budgetMode = '503020';
          debtMethod = 'طريقة كرة الثلج (Snowball — إغلاق القسط الأصغر رصيداً أولاً)';
          rationale = 'لديك التزامات أقساط تستهلك ' + dtiRatio + '% من الدخل الشهري. تخصيص 25% للسداد المبكر بطريقة كرة الثلج يغلق الأقساط الصغيرة سريعاً ويحرر سيولة شهرية متزايدة.';
        } else if (expRatio >= 55) {
          caseId = 'high_cost_65_10_25';
          caseTag = 'الحالة 4: ارتفاع تكلفة المعيشة والأساسيات (قاعدة 65/10/25)';
          title = 'استراتيجية درع التضخم وتكلفة المعيشة المرتفعة (65% أساسيات / 10% رغبات / 25% ادخار وطوارئ)';
          needsPct = 65;
          wantsPct = 10;
          savingsDebtPct = 25;
          budgetMode = 'zerobased';
          debtMethod = 'بناء صندوق طوارئ (3–6 أشهر) لحماية القوة الشرائية';
          rationale = 'المصروفات الأساسية تمثل ' + expRatio + '% من دخلك، مما يجعل سقف 50% التقليدي غير واقعي. تمنحك هذه الاستراتيجية (المستمدة من قاعدة 60/20/20 و70/20/10) 65% للأساسيات مع حماية 25% للادخار.';
        } else if ((expRatio <= 45 && totalDebt === 0) || primaryGoal === 'wealth_growth') {
          caseId = 'wealth_accelerator_40_20_40';
          caseTag = 'الحالة 6: فائض نقدي مرتفع ونمو الثروة';
          title = 'استراتيجية مسرّع الثروة والفائدة المركبة (40% أساسيات / 20% رغبات / 40% استثمار وشهادات)';
          needsPct = 40;
          wantsPct = 20;
          savingsDebtPct = 40;
          budgetMode = '503020';
          debtMethod = 'تعظيم الاستثمار الشهري في حاسبة الفائدة المركبة بالأشهر';
          rationale = 'مصروفاتك الأساسية مضبوطة (' + expRatio + '% فقط من الدخل) بدون أعباء ديون ضاغطة. توجيه 40% شهرياً إلى الفائدة المركبة والشهادات يضاعف صافي ثروتك بأقصى سرعة.';
        }

        const needsEgp = Math.round(income * (needsPct / 100));
        const wantsEgp = Math.round(income * (wantsPct / 100));
        const savingsDebtEgp = Math.max(0, income - needsEgp - wantsEgp);

        return {
          caseId: caseId,
          caseTag: caseTag,
          title: title,
          needsPct: needsPct,
          wantsPct: wantsPct,
          savingsDebtPct: savingsDebtPct,
          needsEgp: needsEgp,
          wantsEgp: wantsEgp,
          savingsDebtEgp: savingsDebtEgp,
          budgetMode: budgetMode,
          debtMethod: debtMethod,
          rationale: rationale,
          expRatio: expRatio,
          dtiRatio: dtiRatio,
          annualDebtRatio: annualDebtRatio,
          freeSurplus: freeSurplus,
          income: income,
          monthlyExpenses: monthlyExpenses,
          totalDebt: totalDebt,
          monthlyDebtPay: monthlyDebtPay,
          debtType: debtType,
          primaryGoal: primaryGoal
        };
      }

      // fromSurvey: the figures came from the survey (they are kept and used for
      // later diagnoses) rather than from the recorded transactions.
      function applyRecommendedStrategyToWorkspace(targetState, diagnosis, fromSurvey) {
        if (!targetState || !diagnosis) return;
        targetState.monthlyIncomeBaseline = diagnosis.income;
        targetState.budgetMode = diagnosis.budgetMode;
        targetState.surveyProfile = {
          income: diagnosis.income,
          monthlyExpenses: diagnosis.monthlyExpenses,
          totalDebt: diagnosis.totalDebt,
          monthlyDebtPay: diagnosis.monthlyDebtPay,
          debtType: diagnosis.debtType,
          primaryGoal: diagnosis.primaryGoal,
          caseId: diagnosis.caseId,
          source: fromSurvey ? 'survey' : 'live',
          needsPct: diagnosis.needsPct,
          wantsPct: diagnosis.wantsPct,
          savingsDebtPct: diagnosis.savingsDebtPct
        };

        const cats = Array.isArray(targetState.categories) ? targetState.categories : [];
        const needCats = cats.filter(function (c) { return c.bucket === 'Need'; });
        const wantCats = cats.filter(function (c) { return c.bucket === 'Want'; });
        const savCats = cats.filter(function (c) { return c.bucket === 'Savings/Debt'; });

        // Splits a bucket's amount across its categories in proportion to their
        // current limits (equally when none are set), in steps of 50 EGP, so the
        // limits add up exactly to the bucket.
        const distributeBucket = function (list, totalBucketEgp) {
          if (list.length === 0) return;
          const total = Math.max(0, Math.round(totalBucketEgp));
          const weights = list.map(function (c) { return Math.max(0, Number(c.cap) || 0); });
          const weightSum = weights.reduce(function (a, b) { return a + b; }, 0);
          let allocated = 0;
          list.forEach(function (c, idx) {
            if (idx === list.length - 1) {
              c.cap = Math.max(0, total - allocated);
              return;
            }
            const share = weightSum > 0 ? weights[idx] / weightSum : 1 / list.length;
            const amount = Math.min(total - allocated, Math.round((share * total) / 50) * 50);
            c.cap = Math.max(0, amount);
            allocated += c.cap;
          });
        };

        distributeBucket(needCats, diagnosis.needsEgp);
        distributeBucket(wantCats, diagnosis.wantsEgp);
        distributeBucket(savCats, diagnosis.savingsDebtEgp);

        // The savings-and-debt share pays the minimum instalments first. What is
        // left is split between extra debt payments (70%) and savings (30%) when
        // there is debt, or goes entirely to savings when there is none.
        const free = Math.max(0, diagnosis.savingsDebtEgp - diagnosis.monthlyDebtPay);
        const hasDebt = diagnosis.totalDebt > 0;
        const debtExtra = hasDebt ? Math.round(free * 0.7) : 0;
        if (hasDebt) targetState.debtExtraBudget = debtExtra;
        if (targetState.compound) targetState.compound.monthly = Math.round(free - debtExtra);
      }

      // Returns the diagnosis and where its figures came from, or null when there
      // is not enough information (no income recorded and no survey answers).
      function getCurrentWorkspaceDiagnosis() {
        const liveDebtTotal = (state.debts || []).reduce(function (acc, d) { return acc + (Number(d.balance) || 0); }, 0);
        const liveDebtMonthly = (state.debts || []).reduce(function (acc, d) {
          return acc + ((Number(d.balance) || 0) > 0 ? (Number(d.minPay) || 0) : 0);
        }, 0);
        const hasHighApr = (state.debts || []).some(function (d) { return (Number(d.balance) || 0) > 0 && (Number(d.apr) || 0) >= 12; });

        if (state.surveyProfile && state.surveyProfile.source !== 'live' && Number(state.surveyProfile.income) > 0) {
          const diag = analyzeFinancialCase({
            income: state.surveyProfile.income,
            monthlyExpenses: state.surveyProfile.monthlyExpenses,
            totalDebt: state.surveyProfile.totalDebt,
            monthlyDebtPay: state.surveyProfile.monthlyDebtPay,
            debtType: state.surveyProfile.debtType,
            primaryGoal: state.surveyProfile.primaryGoal
          });
          diag.source = 'إجاباتك في الاستبيان';
          return diag;
        }

        const v = getMonthlyView();
        const income = v.income > 0 ? v.income : (Number(state.monthlyIncomeBaseline) || 0);
        // Spending other than savings and debt payments, which are counted separately.
        const livingCosts = v.needs + v.wants;
        if (income <= 0 || v.summary.txs.filter(function (t) { return t.type === 'expense'; }).length === 0) return null;

        const diag = analyzeFinancialCase({
          income: Math.round(income),
          monthlyExpenses: Math.round(livingCosts),
          totalDebt: liveDebtTotal,
          monthlyDebtPay: liveDebtMonthly,
          debtType: liveDebtTotal === 0 ? 'none' : (hasHighApr ? 'high_apr' : 'zero_apr'),
          primaryGoal: liveDebtTotal > 0 ? 'debt_free' : 'wealth_growth'
        });
        diag.source = v.ym === 'ALL'
          ? 'متوسط معاملاتك الشهري في كل الأشهر'
          : 'معاملاتك في ' + formatMonthLabel(v.ym) + (v.income > 0 ? '' : ' ودخلك الشهري المسجل');
        return diag;
      }

      function renderAdaptiveStrategyAdvisor() {
        const cardEl = document.getElementById('adaptiveStrategyAdvisorCard');
        if (!cardEl) return;
        const diag = getCurrentWorkspaceDiagnosis();
        const applyBtn = document.getElementById('applyAdaptiveStrategyBtn');

        if (!diag) {
          document.getElementById('diagCaseTag').textContent = 'بانتظار بياناتك';
          document.getElementById('diagDebtMethodBadge').textContent = 'خطة السداد تظهر بعد التحليل';
          document.getElementById('diagStrategyName').textContent = 'أضف دخلك ومصروفات هذا الشهر للحصول على توصية';
          document.getElementById('diagRationaleText').textContent =
            'سجّل دخلك الشهري ومعاملات المصروفات أدناه، أو أجب عن الاستبيان القصير، وسيقترح التطبيق نسب توزيع تناسب حالتك.';
          ['diagExpRatio', 'diagDtiRatio', 'diagAnnualDebtRatio', 'diagSplitRatiosText'].forEach(function (id) {
            document.getElementById(id).textContent = '—';
          });
          document.getElementById('diagSplitEgpSub').textContent = 'أساسيات • رغبات • ادخار وديون';
          if (applyBtn) {
            applyBtn.disabled = true;
            applyBtn.classList.add('opacity-50', 'cursor-not-allowed');
          }
          return;
        }

        if (applyBtn) {
          applyBtn.disabled = false;
          applyBtn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
        document.getElementById('diagCaseTag').textContent = diag.caseTag;
        document.getElementById('diagDebtMethodBadge').textContent = diag.debtMethod;
        document.getElementById('diagStrategyName').textContent = diag.title;
        document.getElementById('diagRationaleText').textContent = diag.rationale + ' (المصدر: ' + diag.source + '.)';

        document.getElementById('diagExpRatio').textContent = diag.expRatio + '% (' + formatCurrency(diag.monthlyExpenses) + ')';
        document.getElementById('diagDtiRatio').textContent = diag.dtiRatio + '% (' + formatCurrency(diag.monthlyDebtPay) + '/ش)';
        document.getElementById('diagAnnualDebtRatio').textContent = diag.annualDebtRatio + '% (' + formatCurrency(diag.totalDebt) + ')';
        document.getElementById('diagSplitRatiosText').textContent = diag.needsPct + '% / ' + diag.wantsPct + '% / ' + diag.savingsDebtPct + '%';
        document.getElementById('diagSplitEgpSub').textContent =
          'أساسيات: ' + formatCurrency(diag.needsEgp) + ' • رغبات: ' + formatCurrency(diag.wantsEgp) + ' • ادخار/ديون: ' + formatCurrency(diag.savingsDebtEgp);
      }

      function renderTrackerAndKpis() {
        renderSharedBanner();
        renderAdaptiveStrategyAdvisor();
        renderQuickTemplates();
        populateMonthSelectors();
        applyTrackerSubView();

        const activeYm = state.activeMonth || currentYm();
        const monthSummary = getMonthSummary(activeYm);
        // "All months" shows totals, so monthly limits and the income baseline
        // are multiplied by the number of months covered.
        const periodMultiplier = activeYm === 'ALL' ? allMonthsSpan() : 1;

        const activeIncome = monthSummary.income > 0
          ? monthSummary.income
          : (Number(state.monthlyIncomeBaseline) || 0) * periodMultiplier;

        const totalExpense = monthSummary.totalExpense;
        const needsSpent = monthSummary.needs;
        const wantsSpent = monthSummary.wants;
        const savingsDebtSpent = monthSummary.savingsDebt;

        const netCashFlow = activeIncome - totalExpense;
        const savingsRatePct = activeIncome > 0 ? (savingsDebtSpent / activeIncome) * 100 : 0;

        document.getElementById('kpiNetCashFlow').textContent = formatCurrency(netCashFlow);
        document.getElementById('kpiIncomeSub').textContent = formatCurrency(activeIncome);
        document.getElementById('kpiExpenseSub').textContent = formatCurrency(totalExpense);
        const cfBadge = document.getElementById('kpiCashFlowBadge');
        if (netCashFlow >= 0) {
          cfBadge.textContent = 'فائض (' + formatMonthLabel(activeYm) + ')';
          cfBadge.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300';
        } else {
          cfBadge.textContent = 'عجز (' + formatMonthLabel(activeYm) + ')';
          cfBadge.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300';
        }

        const healthPill = document.getElementById('budgetHealthPill');
        if (activeIncome <= 0 && totalExpense <= 0) {
          healthPill.textContent = 'صحة الميزانية: لا توجد بيانات بعد';
          healthPill.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-slate-500/15 text-slate-300 border border-slate-500/30';
        } else if (netCashFlow >= 0 && savingsRatePct >= 20) {
          healthPill.textContent = 'صحة الميزانية: ممتازة';
          healthPill.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
        } else if (netCashFlow >= 0) {
          healthPill.textContent = 'صحة الميزانية: متوازنة';
          healthPill.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30';
        } else {
          healthPill.textContent = 'صحة الميزانية: تحتاج مراجعة';
          healthPill.className = 'text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30';
        }

        const hasSurveySplit = !!(state.surveyProfile && state.surveyProfile.needsPct);
        const activeNeedsRatio = hasSurveySplit ? Number(state.surveyProfile.needsPct) : 50;
        const activeWantsRatio = hasSurveySplit ? Number(state.surveyProfile.wantsPct) : 30;
        const activeSavRatio = hasSurveySplit ? Number(state.surveyProfile.savingsDebtPct) : 20;
        const fwRatioLabel = activeNeedsRatio + '/' + activeWantsRatio + '/' + activeSavRatio;

        document.getElementById('kpiSavingsRate').textContent = savingsRatePct.toFixed(1) + '%';
        document.getElementById('kpiFrameworkSub').textContent =
          state.budgetMode === '503020'
            ? 'معادلة ' + fwRatioLabel + ' (' + formatCurrency(savingsDebtSpent) + ' ادخار/ديون)'
            : 'ميزانية صفرية: المستهدف = مجموع سقوف الفئات';

        const denom = Math.max(activeIncome, totalExpense, 1);
        const nShare = Math.min(100, (needsSpent / denom) * 100);
        const wShare = Math.min(100 - nShare, (wantsSpent / denom) * 100);
        const sShare = Math.min(100 - nShare - wShare, (savingsDebtSpent / denom) * 100);
        const uShare = Math.max(0, 100 - nShare - wShare - sShare);

        document.getElementById('allocNeedsLabel').textContent = nShare.toFixed(0) + '%';
        document.getElementById('allocWantsLabel').textContent = wShare.toFixed(0) + '%';
        document.getElementById('allocSavingsLabel').textContent = sShare.toFixed(0) + '%';
        document.getElementById('allocUnspentLabel').textContent = uShare.toFixed(0) + '%';

        document.getElementById('allocNeedsSegment').style.width = nShare + '%';
        document.getElementById('allocWantsSegment').style.width = wShare + '%';
        document.getElementById('allocSavingsSegment').style.width = sShare + '%';

        // Targets: a share of income (50/30/20 or the survey split), or, in
        // zero-based mode, the sum of the category limits in each group.
        let targetNeeds;
        let targetWants;
        let targetSavings;
        const bNeedsTitleEl = document.getElementById('bucketNeedsTitle');
        const bWantsTitleEl = document.getElementById('bucketWantsTitle');
        const bSavTitleEl = document.getElementById('bucketSavingsTitle');
        const kpiSavBadgeEl = document.getElementById('kpiSavingsBadge');
        if (state.budgetMode === 'zerobased') {
          const capSum = function (bucket) {
            return state.categories.reduce(function (acc, c) {
              return acc + (c.bucket === bucket ? (Number(c.cap) || 0) : 0);
            }, 0) * periodMultiplier;
          };
          targetNeeds = capSum('Need');
          targetWants = capSum('Want');
          targetSavings = capSum('Savings/Debt');
          if (bNeedsTitleEl) bNeedsTitleEl.textContent = 'الأساسيات (مجموع السقوف)';
          if (bWantsTitleEl) bWantsTitleEl.textContent = 'الرغبات (مجموع السقوف)';
          if (bSavTitleEl) bSavTitleEl.textContent = 'الادخار وسداد الديون (مجموع السقوف)';
          if (kpiSavBadgeEl) kpiSavBadgeEl.textContent = activeIncome > 0 ? 'المستهدف ' + Math.round((targetSavings / activeIncome) * 100) + '%' : 'المستهدف —';
        } else {
          targetNeeds = Math.round(activeIncome * (activeNeedsRatio / 100));
          targetWants = Math.round(activeIncome * (activeWantsRatio / 100));
          targetSavings = Math.round(activeIncome * (activeSavRatio / 100));
          if (bNeedsTitleEl) bNeedsTitleEl.textContent = 'الأساسيات (المستهدف ' + activeNeedsRatio + '%)';
          if (bWantsTitleEl) bWantsTitleEl.textContent = 'الرغبات (المستهدف ' + activeWantsRatio + '%)';
          if (bSavTitleEl) bSavTitleEl.textContent = 'الادخار وسداد الديون (المستهدف ' + activeSavRatio + '%)';
          if (kpiSavBadgeEl) kpiSavBadgeEl.textContent = 'المستهدف ' + activeSavRatio + '%';
        }

        function pctOf(spent, target) {
          if (target > 0) return (spent / target) * 100;
          return spent > 0 ? 100 : 0;
        }
        const needsPct = pctOf(needsSpent, targetNeeds);
        const wantsPct = pctOf(wantsSpent, targetWants);
        const savPct = pctOf(savingsDebtSpent, targetSavings);
        const noTarget = 'لم يُحدد مستهدف بعد';

        document.getElementById('bucketNeedsSpent').textContent = formatCurrency(needsSpent);
        document.getElementById('bucketNeedsTarget').textContent = targetNeeds > 0 ? 'من أصل ' + formatCurrency(targetNeeds) : noTarget;
        document.getElementById('bucketNeedsPct').textContent = targetNeeds > 0 ? Math.round(needsPct) + '% من السقف' : '—';
        document.getElementById('bucketNeedsBar').style.width = Math.min(100, needsPct) + '%';

        document.getElementById('bucketWantsSpent').textContent = formatCurrency(wantsSpent);
        document.getElementById('bucketWantsTarget').textContent = targetWants > 0 ? 'من أصل ' + formatCurrency(targetWants) : noTarget;
        document.getElementById('bucketWantsPct').textContent = targetWants > 0 ? Math.round(wantsPct) + '% من السقف' : '—';
        document.getElementById('bucketWantsBar').style.width = Math.min(100, wantsPct) + '%';

        document.getElementById('bucketSavingsSpent').textContent = formatCurrency(savingsDebtSpent);
        document.getElementById('bucketSavingsTarget').textContent = targetSavings > 0 ? 'الهدف ' + formatCurrency(targetSavings) : noTarget;
        document.getElementById('bucketSavingsPct').textContent = targetSavings > 0 ? Math.round(savPct) + '% من الهدف' : '—';
        document.getElementById('bucketSavingsBar').style.width = Math.min(100, savPct) + '%';

        const catSpendMap = monthSummary.catMap;
        syncCategoryDropdowns();

        const burnContainer = document.getElementById('categoryBurnList');
        let totalCaps = 0;
        const rowsHtml = state.categories.map(function (cat, idx) {
          const spent = catSpendMap[cat.name] || 0;
          const effectiveCap = (Number(cat.cap) || 0) * periodMultiplier;
          totalCaps += effectiveCap;
          const ratio = pctOf(spent, effectiveCap);

          let barColor = 'bg-emerald-500';
          let badgeColor = 'text-emerald-400';
          if (ratio >= 100) {
            barColor = 'bg-rose-500';
            badgeColor = 'text-rose-400 font-bold';
          } else if (ratio >= 75) {
            barColor = 'bg-amber-500';
            badgeColor = 'text-amber-400';
          }
          const catName = escapeHtml(catAr(cat.name));

          return '<div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 space-y-1.5">' +
            '<div class="flex flex-wrap items-center justify-between gap-2 text-xs">' +
              '<div class="flex items-center gap-2">' +
                '<span class="font-semibold text-white">' + catName + '</span>' +
                '<select data-cat-bucket-idx="' + idx + '" aria-label="مجموعة فئة ' + catName + '" class="cat-bucket-select text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-200 border border-slate-700">' +
                  '<option value="Need"' + (cat.bucket === 'Need' ? ' selected' : '') + '>أساسيات</option>' +
                  '<option value="Want"' + (cat.bucket === 'Want' ? ' selected' : '') + '>رغبات</option>' +
                  '<option value="Savings/Debt"' + (cat.bucket === 'Savings/Debt' ? ' selected' : '') + '>ادخار وديون</option>' +
                '</select>' +
              '</div>' +
              '<div class="flex items-center gap-2 font-mono tabular-nums">' +
                '<span class="' + badgeColor + '" dir="ltr">' + formatCurrency(spent) + '</span>' +
                '<span class="text-slate-500" aria-hidden="true">/</span>' +
                '<input type="number" min="0" max="' + LIMITS.amount + '" step="50" data-cat-idx="' + idx + '" value="' + Number(cat.cap) + '" dir="ltr" aria-label="السقف الشهري لفئة ' + catName + ' بالجنيه" class="cat-cap-input w-24 bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 text-left text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-emerald-500" />' +
                '<span class="text-[11px] text-slate-400 w-10 text-left" dir="ltr">' + (effectiveCap > 0 ? Math.round(ratio) + '%' : '—') + '</span>' +
                '<button type="button" data-del-cat-idx="' + idx + '" aria-label="حذف فئة ' + catName + '" class="del-cat-btn text-rose-400 hover:text-rose-300 font-sans font-bold text-xs px-2 py-0.5 rounded-lg hover:bg-rose-950/60 border border-transparent hover:border-rose-800/50 transition">حذف</button>' +
              '</div>' +
            '</div>' +
            '<div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">' +
              '<div class="h-full ' + barColor + ' transition-all duration-300" style="width: ' + Math.min(100, ratio) + '%"></div>' +
            '</div>' +
          '</div>';
        });
        burnContainer.innerHTML = rowsHtml.join('');

        document.getElementById('totalCapSummary').textContent = 'إجمالي السقوف: ' + formatCurrency(totalCaps);

        burnContainer.querySelectorAll('.cat-cap-input').forEach(function (inp) {
          inp.addEventListener('change', function (e) {
            const i = Number(e.target.getAttribute('data-cat-idx'));
            const val = clampNum(e.target.value, 0, LIMITS.amount);
            if (!state.categories[i]) return;
            if (val === null) {
              e.target.value = state.categories[i].cap;
              showToast('أدخل سقفاً صحيحاً (صفر أو أكثر)', 'warn');
              return;
            }
            state.categories[i].cap = roundMoney(val);
            saveState();
            renderTrackerAndKpis();
          });
        });

        burnContainer.querySelectorAll('.cat-bucket-select').forEach(function (sel) {
          sel.addEventListener('change', function (e) {
            const i = Number(e.target.getAttribute('data-cat-bucket-idx'));
            const cat = state.categories[i];
            if (!cat) return;
            const newBucket = e.target.value;
            const affected = state.transactions.filter(function (tx) {
              return tx.category === cat.name && tx.type === 'expense' && tx.bucket !== newBucket;
            });
            const finish = function (applyToPast) {
              rememberForUndo();
              cat.bucket = newBucket;
              if (applyToPast) {
                affected.forEach(function (tx) { tx.bucket = newBucket; });
              }
              saveState();
              renderTrackerAndKpis();
              showToast(applyToPast
                ? 'تم نقل الفئة ومعاملاتها السابقة (' + affected.length + ') إلى ' + bucketAr(newBucket)
                : 'تم نقل الفئة إلى ' + bucketAr(newBucket) + ' للمعاملات الجديدة فقط', 'ok', undoAction());
            };
            if (affected.length === 0) {
              finish(false);
              return;
            }
            askConfirm({
              title: 'تغيير مجموعة فئة ' + catAr(cat.name),
              message: 'توجد ' + affected.length + ' معاملة سابقة في هذه الفئة. هل تريد نقلها أيضاً إلى "' + bucketAr(newBucket) + '"؟ نقلها يغير أرقام الأشهر الماضية.',
              confirmLabel: 'نقل المعاملات السابقة أيضاً',
              extraLabel: 'المعاملات الجديدة فقط',
              cancelLabel: 'إلغاء'
            }).then(function (choice) {
              if (choice === 'confirm') finish(true);
              else if (choice === 'extra') finish(false);
              else e.target.value = cat.bucket;
            });
          });
        });

        burnContainer.querySelectorAll('.del-cat-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const i = Number(btn.getAttribute('data-del-cat-idx'));
            if (state.categories.length <= 1) {
              showToast('يجب الإبقاء على فئة واحدة على الأقل لتسجيل المصروفات', 'warn');
              return;
            }
            if (!state.categories[i]) return;
            rememberForUndo();
            const removedName = catAr(state.categories[i].name);
            state.categories.splice(i, 1);
            saveState();
            renderTrackerAndKpis();
            showToast('تم حذف فئة "' + removedName + '". معاملاتها السابقة باقية كما هي.', 'warn', undoAction());
          });
        });

        renderTransactionTable();
        updateSpendingCharts(catSpendMap, periodMultiplier);
      }

      // Validates a transaction from a form and returns { tx } or { error }.
      function buildTransaction(fields) {
        const type = fields.type === 'income' ? 'income' : 'expense';
        if (!isValidIsoDate(fields.date)) return { error: 'أدخل تاريخاً صحيحاً للمعاملة' };
        const amount = Number(fields.amount);
        if (fields.amount === '' || !Number.isFinite(amount) || amount <= 0) return { error: 'أدخل مبلغاً أكبر من صفر' };
        if (amount > LIMITS.amount) return { error: 'المبلغ أكبر من الحد المسموح (10 مليارات ج.م)' };
        const desc = cleanText(fields.desc, 120);
        if (!desc) return { error: 'أدخل وصفاً للمعاملة' };
        let category = cleanText(fields.category, 60);
        if (type === 'income') {
          if (!category) category = 'Salary';
        } else if (!category || category === 'Salary') {
          return { error: 'فئة "الراتب والدخل" للدخل فقط. اختر فئة مصروف.' };
        }
        const kind = reconcileTxKind(type, fields.bucket, category, state.categories);
        return {
          tx: {
            id: fields.id || newId('tx'),
            type: kind.type,
            date: fields.date,
            desc: desc,
            category: category,
            bucket: kind.bucket,
            method: ALLOWED_METHODS.indexOf(fields.method) !== -1 ? fields.method : 'Card',
            amount: roundMoney(amount),
            by: cleanMemberId(fields.by)
          }
        };
      }

      function canAddTransaction() {
        if (state.transactions.length < LIMITS.transactions) return true;
        showToast('وصلت إلى الحد الأقصى (' + LIMITS.transactions.toLocaleString('en-US') + ' معاملة). نزّل نسخة احتياطية واحذف معاملات قديمة.', 'warn');
        return false;
      }

      function sortTransactions() {
        state.transactions.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
      }

      // ==========================================
      // جدول المعاملات مع دعم التعديل المباشر (Inline Editing)
      // ==========================================
      function renderTransactionTable() {
        const search = (document.getElementById('txSearch').value || '').trim().toLowerCase();
        const catFilter = document.getElementById('txFilterCategory').value;
        const bucketFilter = document.getElementById('txFilterBucket').value;
        const activeYm = state.activeMonth || 'ALL';

        const filtered = state.transactions.filter(function (t) {
          if (activeYm !== 'ALL' && (!t.date || t.date.slice(0, 7) !== activeYm)) return false;
          if (catFilter && catFilter !== 'ALL' && t.category !== catFilter) return false;
          if (bucketFilter && bucketFilter !== 'ALL' && t.bucket !== bucketFilter) return false;
          const catTitle = catAr(t.category).toLowerCase();
          if (search && !(t.desc.toLowerCase().includes(search) || catTitle.includes(search))) return false;
          return true;
        });

        document.getElementById('txCountLabel').textContent =
          'عرض ' + filtered.length + ' معاملة في (' + formatMonthLabel(activeYm) + ') من إجمالي ' + state.transactions.length + ' معاملة مسجلة';

        const tbody = document.getElementById('txTableBody');

        if (filtered.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" class="py-6 text-center text-slate-400 text-xs">' +
            (state.transactions.length === 0
              ? 'لا توجد معاملات بعد. أضف أول معاملة من النموذج أعلاه.'
              : 'لا توجد معاملات مطابقة. اضغط "مسح التصفية" أو اختر "كل الأشهر".') +
            '</td></tr>';
          return;
        }

        const editCls = 'bg-slate-950 border border-emerald-500/50 rounded-lg px-2 py-1 text-xs text-white';
        const sharedNow = Boolean(currentBudget());
        tbody.innerHTML = filtered.map(function (t) {
          const tid = escapeHtml(t.id);
          if (editingTxId === t.id) {
            const allCatKeys = state.categories.map(function (c) { return c.name; });
            if (allCatKeys.indexOf('Salary') === -1) allCatKeys.push('Salary');
            if (t.category && allCatKeys.indexOf(t.category) === -1) allCatKeys.push(t.category);
            const catOptions = allCatKeys.map(function (k) {
              return '<option value="' + escapeHtml(k) + '"' + (t.category === k ? ' selected' : '') + '>' + escapeHtml(catAr(k)) + '</option>';
            }).join('');
            const kindValue = t.type === 'income' ? 'income' : t.bucket;
            const kindOptions = [
              ['income', 'دخل (+)'],
              ['Need', 'مصروف: أساسيات'],
              ['Want', 'مصروف: رغبات'],
              ['Savings/Debt', 'مصروف: ادخار وديون']
            ].map(function (o) {
              return '<option value="' + o[0] + '"' + (kindValue === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
            }).join('');
            const methodOptions = Object.keys(METHOD_LABELS).map(function (k) {
              return '<option value="' + k + '"' + (t.method === k ? ' selected' : '') + '>' + METHOD_LABELS[k] + '</option>';
            }).join('');

            return '<tr class="bg-slate-950/50">' +
              '<td class="py-2 px-2"><input type="date" data-edit-field="date" value="' + escapeHtml(t.date) + '" aria-label="تاريخ المعاملة" class="' + editCls + ' font-mono" dir="ltr" /></td>' +
              '<td class="py-2 px-2"><input type="text" maxlength="120" data-edit-field="desc" value="' + escapeHtml(t.desc) + '" aria-label="وصف المعاملة" class="w-full min-w-[140px] ' + editCls + '" /></td>' +
              '<td class="py-2 px-2"><select data-edit-field="category" aria-label="فئة المعاملة" class="' + editCls + '">' + catOptions + '</select></td>' +
              '<td class="py-2 px-2"><select data-edit-field="kind" aria-label="نوع المعاملة ومجموعتها" class="' + editCls + '">' + kindOptions + '</select></td>' +
              '<td class="py-2 px-2"><select data-edit-field="method" aria-label="طريقة الدفع" class="' + editCls + '">' + methodOptions + '</select></td>' +
              '<td class="py-2 px-2 text-left"><input type="number" min="0.01" max="' + LIMITS.amount + '" step="0.01" data-edit-field="amount" value="' + Number(t.amount) + '" aria-label="المبلغ بالجنيه" class="w-28 ' + editCls + ' font-mono text-left" dir="ltr" /></td>' +
              '<td class="py-2 px-2 text-left whitespace-nowrap">' +
                '<button type="button" data-save-tx="' + tid + '" class="save-tx-btn text-emerald-400 hover:text-emerald-300 text-xs font-bold px-2 py-1 rounded-lg bg-emerald-950/60 border border-emerald-600/40 ml-1">حفظ</button>' +
                '<button type="button" data-cancel-tx="' + tid + '" class="cancel-tx-btn text-slate-400 hover:text-slate-200 text-xs font-semibold px-2 py-1 rounded-lg">إلغاء</button>' +
              '</td>' +
            '</tr>';
          }
          const isIncome = t.type === 'income';
          const amtClass = isIncome ? 'text-emerald-400 font-semibold' : 'text-slate-100';
          const sign = isIncome ? '+' : '-';
          const descText = escapeHtml(t.desc);
          const byText = sharedNow && t.by ? '<span class="block text-[11px] font-normal text-violet-300">بواسطة: ' + escapeHtml(memberLabel(t.by)) + '</span>' : '';
          return '<tr class="hover:bg-slate-950/50 transition">' +
            '<td class="py-2.5 px-3 font-mono text-slate-400 whitespace-nowrap" dir="ltr">' + escapeHtml(t.date) + '</td>' +
            '<td class="py-2.5 px-3 text-white font-medium">' + descText + byText + '</td>' +
            '<td class="py-2.5 px-3 text-slate-300">' + escapeHtml(catAr(t.category)) + '</td>' +
            '<td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded-full text-[11px] bg-slate-800 text-slate-300">' + escapeHtml(bucketAr(t.bucket)) + '</span></td>' +
            '<td class="py-2.5 px-3 text-slate-400">' + escapeHtml(methodAr(t.method)) + '</td>' +
            '<td class="py-2.5 px-3 text-left font-mono tabular-nums ' + amtClass + '" dir="ltr">' + sign + formatAmount(Number(t.amount)) + '</td>' +
            '<td class="py-2.5 px-3 text-left whitespace-nowrap">' +
              '<button type="button" data-edit-tx="' + tid + '" aria-label="تعديل: ' + descText + '" class="edit-tx-btn text-sky-400 hover:text-sky-300 text-xs font-semibold px-2 py-1 rounded-lg hover:bg-sky-950/50 transition ml-1">تعديل</button>' +
              '<button type="button" data-del-tx="' + tid + '" aria-label="حذف: ' + descText + '" class="del-tx-btn text-rose-400 hover:text-rose-300 text-xs font-semibold px-2 py-1 rounded-lg hover:bg-rose-950/50 transition">حذف</button>' +
            '</td>' +
          '</tr>';
        }).join('');

        tbody.querySelectorAll('.edit-tx-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            editingTxId = btn.getAttribute('data-edit-tx');
            renderTransactionTable();
            const first = tbody.querySelector('[data-edit-field="desc"]');
            if (first) first.focus();
          });
        });

        tbody.querySelectorAll('.cancel-tx-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            editingTxId = null;
            renderTransactionTable();
          });
        });

        tbody.querySelectorAll('.save-tx-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const id = btn.getAttribute('data-save-tx');
            const row = btn.closest('tr');
            const field = function (name) { return row.querySelector('[data-edit-field="' + name + '"]').value; };
            const kind = field('kind');
            const before = state.transactions.find(function (tx) { return tx.id === id; });
            const result = buildTransaction({
              id: id,
              by: before ? before.by : undefined,
              type: kind === 'income' ? 'income' : 'expense',
              bucket: kind === 'income' ? 'Income' : kind,
              date: field('date'),
              desc: field('desc'),
              category: field('category'),
              method: field('method'),
              amount: field('amount')
            });
            if (result.error) {
              showToast(result.error, 'warn');
              return;
            }
            const idx = state.transactions.findIndex(function (tx) { return tx.id === id; });
            if (idx === -1) return;
            state.transactions[idx] = result.tx;
            sortTransactions();
            editingTxId = null;
            saveState();
            renderTrackerAndKpis();
            showToast('تم حفظ تعديل المعاملة', 'ok');
          });
        });

        tbody.querySelectorAll('.del-tx-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const id = btn.getAttribute('data-del-tx');
            const target = state.transactions.find(function (tx) { return tx.id === id; });
            if (!target) return;
            rememberForUndo();
            state.transactions = state.transactions.filter(function (tx) { return tx.id !== id; });
            if (editingTxId === id) editingTxId = null;
            saveState();
            renderTrackerAndKpis();
            showToast('تم حذف "' + target.desc + '"', 'ok', undoAction());
          });
        });
      }

      function updateSpendingCharts(catSpendMap, periodMultiplier) {
        const labels = state.categories.map(function (c) { return catAr(c.name); });
        const actuals = state.categories.map(function (c) { return catSpendMap[c.name] || 0; });
        const caps = state.categories.map(function (c) { return (Number(c.cap) || 0) * periodMultiplier; });

        const knownKeys = {};
        state.categories.forEach(function (c) { knownKeys[c.name] = true; });
        let orphanedSpend = 0;
        Object.keys(catSpendMap).forEach(function (k) {
          if (!knownKeys[k]) orphanedSpend += Number(catSpendMap[k]) || 0;
        });
        if (orphanedSpend > 0) {
          labels.push('فئات محذوفة');
          actuals.push(orphanedSpend);
          caps.push(0);
        }
        const cc = getChartColors();

        const palette = [
          '#38bdf8', '#10b981', '#f59e0b', '#a855f7', '#ec4899',
          '#6366f1', '#14b8a6', '#22c55e', '#eab308'
        ];

        upsertChart('spendingDoughnut', 'spendingDoughnutChart', {
          type: 'doughnut',
          data: {
            labels: labels,
            datasets: [{
              data: actuals,
              backgroundColor: labels.map(function (_, i) { return palette[i % palette.length]; }),
              borderColor: state.theme === 'light' ? '#ffffff' : '#0f172a',
              borderWidth: 2
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: {
                position: 'left',
                labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } }
              }
            }
          }
        });

        upsertChart('budgetVsActual', 'budgetVsActualChart', {
          type: 'bar',
          data: {
            labels: labels,
            datasets: [
              {
                label: 'الإنفاق الفعلي (ج.م)',
                data: actuals,
                backgroundColor: '#10b981',
                borderRadius: 4
              },
              {
                label: periodMultiplier > 1 ? 'السقف لكل الفترة (ج.م)' : 'السقف الشهري (ج.م)',
                data: caps,
                backgroundColor: state.theme === 'light' ? '#94a3b8' : '#334155',
                borderRadius: 4
              }
            ]
          },
          options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: { ticks: { color: cc.tick }, grid: { color: cc.grid } },
              y: { ticks: { color: cc.legend, font: { family: 'Cairo', size: 11 } }, grid: { display: false } }
            },
            plugins: {
              legend: { labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } } }
            }
          }
        });
      }

      // ==========================================
      // حاسبة الفائدة المركبة بالأشهر (شهر بشهر)
      // ==========================================
      function renderCompoundCalculator() {
        const P = Math.max(0, Number(state.compound.principal) || 0);
        const PMT = Math.max(0, Number(state.compound.monthly) || 0);
        const r = Math.max(0, Number(state.compound.rate) || 0) / 100;
        const n = Math.max(1, Number(state.compound.freq) || 12);
        const totalMonths = Math.max(1, Math.min(LIMITS.months, Math.round(Number(state.compound.months) || 24)));
        const inf = Math.max(0, Number(state.compound.inflation) || 0) / 100;

        const yearsEquiv = (totalMonths / 12).toFixed(1);
        document.getElementById('compDurationSub').textContent = '(' + totalMonths + ' شهر = ' + yearsEquiv + ' سنة)';

        document.querySelectorAll('.month-preset-btn').forEach(function (btn) {
          const val = Number(btn.getAttribute('data-month-preset'));
          const on = val === totalMonths;
          btn.className = on
            ? 'month-preset-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition'
            : 'month-preset-btn px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800 transition';
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });

        // Interest compounds n times a year; deposits are added at the end of each month.
        const ear = (Math.pow(1 + r / n, n) - 1) * 100;
        const monthlyEffectiveRate = Math.pow(1 + r / n, n / 12) - 1;

        let balance = P;
        let cumulativeInterest = 0;
        const monthLabels = ['ش 0'];
        const principalSeries = [P];
        const interestSeries = [0];
        const rows = [];

        for (let m = 1; m <= totalMonths; m++) {
          const startBal = balance;
          const mInt = balance * monthlyEffectiveRate;
          balance += mInt + PMT;
          cumulativeInterest += mInt;
          const totalContributed = P + PMT * m;

          monthLabels.push('ش ' + m);
          principalSeries.push(Math.round(totalContributed));
          interestSeries.push(Math.round(cumulativeInterest));

          rows.push('<tr class="hover:bg-slate-950/50">' +
            '<td class="py-2 px-3 text-slate-300 font-sans">شهر ' + m + '</td>' +
            '<td class="py-2 px-3 text-left text-slate-300" dir="ltr">' + formatCurrency(startBal) + '</td>' +
            '<td class="py-2 px-3 text-left text-white" dir="ltr">' + formatCurrency(PMT) + '</td>' +
            '<td class="py-2 px-3 text-left text-teal-300" dir="ltr">+' + formatCurrency(mInt) + '</td>' +
            '<td class="py-2 px-3 text-left text-emerald-400" dir="ltr">' + formatCurrency(cumulativeInterest) + '</td>' +
            '<td class="py-2 px-3 text-left font-bold text-white" dir="ltr">' + formatCurrency(balance) + '</td>' +
          '</tr>');
        }
        document.getElementById('compoundTableBody').innerHTML = rows.join('');

        const finalPrincipal = P + PMT * totalMonths;
        const realPurchasingPower = balance / Math.pow(1 + inf, totalMonths / 12);

        document.getElementById('compFinalBalance').textContent = formatCurrency(balance);
        document.getElementById('compTotalPrincipal').textContent = formatCurrency(finalPrincipal);
        document.getElementById('compTotalInterest').textContent = formatCurrency(cumulativeInterest);
        document.getElementById('compEar').textContent = ear.toFixed(2) + '%';
        document.getElementById('compRealValue').textContent = formatCurrency(realPurchasingPower);

        const cc = getChartColors();
        upsertChart('compound', 'compoundChart', {
          type: 'bar',
          data: {
            labels: monthLabels,
            datasets: [
              {
                label: 'أصل المبالغ المودعة (ج.م)',
                data: principalSeries,
                backgroundColor: '#3b82f6',
                stack: 'wealth'
              },
              {
                label: 'الفوائد المركبة المكتسبة (ج.م)',
                data: interestSeries,
                backgroundColor: '#10b981',
                stack: 'wealth'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
              x: { stacked: true, ticks: { color: cc.tick, maxTicksLimit: 12, font: { family: 'Cairo' } }, grid: { display: false } },
              y: { stacked: true, ticks: { color: cc.tick }, grid: { color: cc.grid } }
            },
            plugins: {
              legend: { labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } } }
            }
          }
        });
      }

      const LOAN_MAX_MONTHS = 600;

      // Month-by-month amortization. "capped" means the loan was still not paid
      // off after LOAN_MAX_MONTHS (50 years).
      function simulateSingleLoan(balance, apr, monthlyPay) {
        const monthlyRate = (apr / 100) / 12;
        const firstMonthInterest = balance * monthlyRate;
        if (monthlyPay <= firstMonthInterest) {
          return { negativeAmort: true, capped: false, minReq: firstMonthInterest, months: 0, totalInterest: 0, rows: [], series: [balance] };
        }
        let bal = balance;
        let month = 0;
        let totalInt = 0;
        const rows = [];
        const series = [Math.round(balance)];

        while (bal > 0.01 && month < LOAN_MAX_MONTHS) {
          month++;
          const startBal = bal;
          const interest = bal * monthlyRate;
          const payment = Math.min(monthlyPay, bal + interest);
          const principal = payment - interest;
          bal = Math.max(0, bal - principal);
          totalInt += interest;
          rows.push({ month: month, startBal: startBal, payment: payment, interest: interest, principal: principal, endBal: bal });
          series.push(Math.round(bal));
        }

        return {
          negativeAmort: false,
          capped: bal > 0.01,
          minReq: firstMonthInterest,
          months: month,
          totalInterest: totalInt,
          rows: rows,
          series: series
        };
      }

      function describeMonths(m) {
        if (m < 12) return m + ' شهر';
        const y = Math.floor(m / 12);
        const rest = m % 12;
        return m + ' شهر (' + y + ' سنة' + (rest ? ' و' + rest + ' شهر' : '') + ')';
      }

      function renderLoanCalculator() {
        const bal = Math.max(1, Number(state.loan.balance) || 1);
        const apr = Math.max(0, Number(state.loan.apr) || 0);
        const basePay = Math.max(1, Number(state.loan.payment) || 1);
        const extraPay = Math.max(0, Number(state.loan.extra) || 0);

        const baseSim = simulateSingleLoan(bal, apr, basePay);
        const accelSim = simulateSingleLoan(bal, apr, basePay + extraPay);

        const banner = document.getElementById('loanNegAmortBanner');
        const capNote = document.getElementById('loanCapNote');
        const tbody = document.getElementById('loanAmortTableBody');
        if (accelSim.negativeAmort) {
          banner.classList.remove('hidden');
          if (capNote) capNote.classList.add('hidden');
          document.getElementById('loanMinInterestReq').textContent = formatCurrencyExact(accelSim.minReq);
          document.getElementById('loanPayoffTime').textContent = 'غير ممكن';
          document.getElementById('loanTimeSaved').textContent = '—';
          document.getElementById('loanTotalInterest').textContent = '—';
          document.getElementById('loanInterestSaved').textContent = '—';
          tbody.innerHTML = '';
          if (charts.loanAmort) {
            charts.loanAmort.destroy();
            charts.loanAmort = null;
          }
          return;
        }
        banner.classList.add('hidden');
        if (capNote) {
          capNote.classList.toggle('hidden', !accelSim.capped);
        }

        document.getElementById('loanPayoffTime').textContent = accelSim.capped
          ? 'أكثر من ' + (LOAN_MAX_MONTHS / 12) + ' سنة'
          : describeMonths(accelSim.months);

        if (baseSim.negativeAmort) {
          // Without the extra payment the loan would never be repaid.
          document.getElementById('loanTimeSaved').textContent = 'القسط الأساسي وحده لا يغطي الفائدة';
          document.getElementById('loanInterestSaved').textContent = '—';
        } else if (baseSim.capped || accelSim.capped) {
          document.getElementById('loanTimeSaved').textContent = extraPay > 0 ? 'المدة أطول من ' + (LOAN_MAX_MONTHS / 12) + ' سنة' : '0 شهر';
          document.getElementById('loanInterestSaved').textContent = '—';
        } else {
          const savedMonths = Math.max(0, baseSim.months - accelSim.months);
          document.getElementById('loanTimeSaved').textContent = savedMonths > 0 ? 'أسرع بـ ' + savedMonths + ' شهر' : '0 شهر';
          document.getElementById('loanInterestSaved').textContent = formatCurrency(Math.max(0, baseSim.totalInterest - accelSim.totalInterest));
        }
        document.getElementById('loanTotalInterest').textContent = accelSim.capped
          ? 'أكثر من ' + formatCurrency(accelSim.totalInterest)
          : formatCurrency(accelSim.totalInterest);

        tbody.innerHTML = accelSim.rows.map(function (r) {
          return '<tr class="hover:bg-slate-950/50">' +
            '<td class="py-2 px-3 text-slate-400 font-sans">شهر ' + r.month + '</td>' +
            '<td class="py-2 px-3 text-left text-slate-300" dir="ltr">' + formatCurrency(r.startBal) + '</td>' +
            '<td class="py-2 px-3 text-left text-white" dir="ltr">' + formatCurrency(r.payment) + '</td>' +
            '<td class="py-2 px-3 text-left text-amber-400" dir="ltr">' + formatCurrency(r.interest) + '</td>' +
            '<td class="py-2 px-3 text-left text-emerald-400" dir="ltr">' + formatCurrency(r.principal) + '</td>' +
            '<td class="py-2 px-3 text-left font-bold text-white" dir="ltr">' + formatCurrency(r.endBal) + '</td>' +
          '</tr>';
        }).join('');

        const showBase = !baseSim.negativeAmort;
        const maxLen = Math.max(showBase ? baseSim.series.length : 0, accelSim.series.length);
        const labels = [];
        const baseData = [];
        const accelData = [];
        for (let m = 0; m < maxLen; m++) {
          labels.push('ش ' + m);
          if (showBase) baseData.push(m < baseSim.series.length ? baseSim.series[m] : 0);
          accelData.push(m < accelSim.series.length ? accelSim.series[m] : 0);
        }

        const cc = getChartColors();
        const datasets = [
          {
            label: 'مع الدفعة الإضافية (' + formatCurrency(basePay + extraPay) + '/شهرياً)',
            data: accelData,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.15)',
            fill: true,
            tension: 0.25,
            pointRadius: 0
          }
        ];
        if (showBase) {
          datasets.unshift({
            label: 'القسط الأساسي فقط (' + formatCurrency(basePay) + '/شهرياً)',
            data: baseData,
            borderColor: '#f59e0b',
            borderDash: [5, 5],
            fill: false,
            tension: 0.25,
            pointRadius: 0
          });
        }

        upsertChart('loanAmort', 'loanAmortChart', {
          type: 'line',
          data: { labels: labels, datasets: datasets },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
              x: { ticks: { color: cc.tick, maxTicksLimit: 10, font: { family: 'Cairo' } }, grid: { display: false } },
              y: { ticks: { color: cc.tick }, grid: { color: cc.grid } }
            },
            plugins: {
              legend: { labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } } }
            }
          }
        });
      }

      // ==========================================
      // مخطط سداد الديون (الانهيار الجليدي وكرة الثلج)
      // ==========================================
      function renderDebtPlanner() {
        const activeDebts = state.debts.filter(function (d) { return (Number(d.balance) || 0) > 0; });
        const totalDebt = activeDebts.reduce(function (s, d) { return s + (Number(d.balance) || 0); }, 0);
        const weightedApr = totalDebt > 0
          ? activeDebts.reduce(function (s, d) { return s + (Number(d.balance) || 0) * (Number(d.apr) || 0); }, 0) / totalDebt
          : 0;

        document.getElementById('kpiTotalDebt').textContent = formatCurrency(totalDebt);
        document.getElementById('kpiDebtCountBadge').textContent = activeDebts.length + ' حسابات';
        document.getElementById('kpiWeightedApr').textContent = 'متوسط الفائدة المرجح: ' + weightedApr.toFixed(2) + '%';

        const minSim = simulateMultiDebt(state.debts, 0, 'minimums');
        const avSim = simulateMultiDebt(state.debts, state.debtExtraBudget, 'avalanche');
        const sbSim = simulateMultiDebt(state.debts, state.debtExtraBudget, 'snowball');
        const horizonYears = 30;

        function monthsText(sim) {
          return sim.unpayable ? 'أكثر من ' + horizonYears + ' سنة' : sim.months + ' شهر';
        }

        // Savings against "minimums only" are only meaningful when minimums alone
        // would eventually clear the debt.
        const comparable = !minSim.unpayable && !avSim.unpayable;
        const savedVsMin = comparable ? Math.max(0, minSim.totalInterest - avSim.totalInterest) : 0;
        const monthsFaster = comparable ? Math.max(0, minSim.months - avSim.months) : 0;

        if (activeDebts.length === 0) {
          document.getElementById('kpiInterestImpact').textContent = formatCurrency(0);
          document.getElementById('kpiInterestSub').textContent = 'لا توجد ديون قائمة';
        } else if (avSim.unpayable) {
          document.getElementById('kpiInterestImpact').textContent = '—';
          document.getElementById('kpiInterestSub').textContent = 'الأقساط الحالية لا تكفي لسداد الديون';
        } else if (minSim.unpayable) {
          document.getElementById('kpiInterestImpact').textContent = '—';
          document.getElementById('kpiInterestSub').textContent = 'بدون الدفعة الإضافية لن تُسدد الديون خلال ' + horizonYears + ' سنة';
        } else {
          document.getElementById('kpiInterestImpact').textContent = formatCurrency(savedVsMin);
          document.getElementById('kpiInterestSub').textContent = 'أسرع بـ ' + monthsFaster + ' شهراً من الحد الأدنى';
        }

        document.getElementById('avalancheInterest').textContent = avSim.unpayable ? '—' : formatCurrency(avSim.totalInterest);
        document.getElementById('avalancheMonths').textContent = monthsText(avSim);
        document.getElementById('avalancheSaved').textContent = comparable ? formatCurrency(savedVsMin) : '—';
        document.getElementById('avalancheOrderText').textContent = 'الأولوية: ' + (avSim.order.join(' ← ') || 'لا يوجد');

        document.getElementById('snowballInterest').textContent = sbSim.unpayable ? '—' : formatCurrency(sbSim.totalInterest);
        document.getElementById('snowballMonths').textContent = monthsText(sbSim);
        document.getElementById('snowballFirstWin').textContent = sbSim.firstWinMonth ? sbSim.firstWinMonth + ' شهر' : '—';
        document.getElementById('snowballOrderText').textContent = 'الأولوية: ' + (sbSim.order.join(' ← ') || 'لا يوجد');

        const diffAvalancheVsSnowball = Math.max(0, sbSim.totalInterest - avSim.totalInterest);
        const deltaBanner = document.getElementById('strategyDeltaBanner');
        if (activeDebts.length === 0) {
          deltaBanner.textContent = state.debts.length === 0
            ? 'أضف حساب دين واحد على الأقل أدناه لمقارنة خطة الانهيار الجليدي وكرة الثلج.'
            : 'كل الديون المسجلة مسددة. أحسنت!';
        } else if (avSim.unpayable || sbSim.unpayable) {
          deltaBanner.innerHTML =
            '<span class="text-rose-300"><strong class="text-rose-400">تنبيه:</strong> مجموع الأقساط والدفعة الإضافية لا يكفي لسداد الديون خلال ' + horizonYears + ' سنة لأن الفوائد تتراكم أسرع من السداد. زِد الحد الأدنى للأقساط أو الدفعة الإضافية الشهرية.</span>';
        } else {
          deltaBanner.innerHTML =
            '<span><strong class="text-emerald-400">خلاصة المقارنة:</strong> طريقة الانهيار (الأعلى فائدة أولاً) توفر لك مبلغاً إضافياً قدره <strong class="font-mono text-white" dir="ltr">' +
            formatCurrency(diffAvalancheVsSnowball) +
            '</strong> من الفوائد مقارنة بكرة الثلج، بينما تغلق طريقة كرة الثلج أول حساب دين خلال <strong class="font-mono text-sky-400">' +
            sbSim.firstWinMonth +
            ' شهر</strong>.</span>';
        }

        const avRank = {};
        (avSim.orderIds || []).forEach(function (id, i) { avRank[id] = i + 1; });
        const sbRank = {};
        (sbSim.orderIds || []).forEach(function (id, i) { sbRank[id] = i + 1; });

        const tbody = document.getElementById('debtAccountsTableBody');
        const editCls = 'bg-slate-950 border border-emerald-500/50 rounded-lg px-2 py-1 text-xs font-mono text-white text-left';
        if (state.debts.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" class="py-6 text-center text-slate-400 text-xs font-sans">لا توجد ديون مسجلة.</td></tr>';
        } else {
          tbody.innerHTML = state.debts.map(function (d) {
            const did = escapeHtml(d.id);
            const dname = escapeHtml(d.name);
            if (editingDebtId === d.id) {
              return '<tr class="bg-slate-950/50">' +
                '<td class="py-2 px-2"><input type="text" maxlength="80" data-edit-debt-field="name" value="' + dname + '" aria-label="اسم الدين" class="w-full min-w-[120px] bg-slate-950 border border-emerald-500/50 rounded-lg px-2 py-1 text-xs font-sans text-white" /></td>' +
                '<td class="py-2 px-2 text-left"><input type="number" min="0" max="' + LIMITS.amount + '" step="0.01" data-edit-debt-field="balance" value="' + Number(d.balance) + '" aria-label="الرصيد المتبقي" class="w-28 ' + editCls + '" dir="ltr" /></td>' +
                '<td class="py-2 px-2 text-left"><input type="number" min="0" max="' + LIMITS.apr + '" step="0.1" data-edit-debt-field="apr" value="' + Number(d.apr) + '" aria-label="الفائدة السنوية %" class="w-20 ' + editCls + '" dir="ltr" /></td>' +
                '<td class="py-2 px-2 text-left"><input type="number" min="1" max="' + LIMITS.amount + '" step="0.01" data-edit-debt-field="minPay" value="' + Number(d.minPay) + '" aria-label="القسط الأدنى الشهري" class="w-24 ' + editCls + '" dir="ltr" /></td>' +
                '<td class="py-2 px-2 text-center"><span class="text-slate-500">—</span></td>' +
                '<td class="py-2 px-2 text-center"><span class="text-slate-500">—</span></td>' +
                '<td class="py-2 px-2 text-left whitespace-nowrap">' +
                  '<button type="button" data-save-debt="' + did + '" class="save-debt-btn text-emerald-400 hover:text-emerald-300 text-xs font-sans font-bold px-2 py-1 rounded-lg bg-emerald-950/60 border border-emerald-600/40 ml-1">حفظ</button>' +
                  '<button type="button" data-cancel-debt="' + did + '" class="cancel-debt-btn text-slate-400 hover:text-slate-200 text-xs font-sans font-semibold px-2 py-1 rounded-lg">إلغاء</button>' +
                '</td>' +
              '</tr>';
            }
            const paid = !(Number(d.balance) > 0);
            const remMonths = Number(d.minPay) > 0 ? Math.ceil(Number(d.balance) / Number(d.minPay)) : 0;
            const aprCellHtml = Number(d.apr) > 0
              ? '<span class="text-amber-400">' + Number(d.apr).toFixed(1) + '%</span>'
              : '<span class="px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-300 text-[10px] font-sans font-semibold">بدون فائدة' + (paid ? '' : ' (' + remMonths + ' ش)') + '</span>';
            const paidBadge = '<span class="px-2 py-0.5 rounded-full bg-slate-500/15 text-slate-300 text-[11px] font-sans">مسدد</span>';

            return '<tr class="hover:bg-slate-950/50' + (paid ? ' opacity-70' : '') + '">' +
              '<td class="py-2.5 px-2.5 font-sans font-semibold text-white">' + dname + '</td>' +
              '<td class="py-2.5 px-2.5 text-left text-slate-200" dir="ltr">' + formatCurrency(d.balance) + '</td>' +
              '<td class="py-2.5 px-2.5 text-left" dir="ltr">' + aprCellHtml + '</td>' +
              '<td class="py-2.5 px-2.5 text-left text-slate-300" dir="ltr">' + formatCurrency(d.minPay) + '</td>' +
              '<td class="py-2.5 px-2.5 text-center">' + (paid ? paidBadge : '<span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[11px]">#' + avRank[d.id] + '</span>') + '</td>' +
              '<td class="py-2.5 px-2.5 text-center">' + (paid ? paidBadge : '<span class="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 text-[11px]">#' + sbRank[d.id] + '</span>') + '</td>' +
              '<td class="py-2.5 px-2.5 text-left whitespace-nowrap">' +
                '<button type="button" data-edit-debt="' + did + '" aria-label="تعديل: ' + dname + '" class="edit-debt-btn text-sky-400 hover:text-sky-300 text-xs font-sans font-semibold px-2 py-1 rounded-lg hover:bg-sky-950/50 ml-1">تعديل</button>' +
                '<button type="button" data-del-debt="' + did + '" aria-label="حذف: ' + dname + '" class="del-debt-btn text-rose-400 hover:text-rose-300 text-xs font-sans font-semibold px-2 py-1 rounded-lg hover:bg-rose-950/50">حذف</button>' +
              '</td>' +
            '</tr>';
          }).join('');
        }

        tbody.querySelectorAll('.edit-debt-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            editingDebtId = btn.getAttribute('data-edit-debt');
            renderDebtPlanner();
            const first = tbody.querySelector('[data-edit-debt-field="name"]');
            if (first) first.focus();
          });
        });

        tbody.querySelectorAll('.cancel-debt-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            editingDebtId = null;
            renderDebtPlanner();
          });
        });

        tbody.querySelectorAll('.save-debt-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const id = btn.getAttribute('data-save-debt');
            const row = btn.closest('tr');
            const field = function (name) { return row.querySelector('[data-edit-debt-field="' + name + '"]').value; };
            const result = buildDebt({ id: id, name: field('name'), balance: field('balance'), apr: field('apr'), minPay: field('minPay') }, true);
            if (result.error) {
              showToast(result.error, 'warn');
              return;
            }
            const idx = state.debts.findIndex(function (item) { return item.id === id; });
            if (idx === -1) return;
            state.debts[idx] = result.debt;
            editingDebtId = null;
            saveState();
            renderDebtPlanner();
            showToast('تم تحديث بيانات الدين', 'ok');
          });
        });

        tbody.querySelectorAll('.del-debt-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const id = btn.getAttribute('data-del-debt');
            const target = state.debts.find(function (item) { return item.id === id; });
            if (!target) return;
            rememberForUndo();
            state.debts = state.debts.filter(function (item) { return item.id !== id; });
            if (editingDebtId === id) editingDebtId = null;
            saveState();
            renderDebtPlanner();
            showToast('تم حذف "' + target.name + '"', 'ok', undoAction());
          });
        });

        const maxM = Math.max(minSim.series.length, avSim.series.length, sbSim.series.length);
        const labels = [];
        const minData = [];
        const avData = [];
        const sbData = [];

        for (let m = 0; m < maxM; m++) {
          labels.push('ش ' + m);
          minData.push(m < minSim.series.length ? minSim.series[m] : 0);
          avData.push(m < avSim.series.length ? avSim.series[m] : 0);
          sbData.push(m < sbSim.series.length ? sbSim.series[m] : 0);
        }

        const cc = getChartColors();
        upsertChart('debtStrategy', 'debtStrategyChart', {
          type: 'line',
          data: {
            labels: labels,
            datasets: [
              {
                label: 'الحد الأدنى فقط (ج.م)',
                data: minData,
                borderColor: '#64748b',
                borderDash: [4, 4],
                fill: false,
                tension: 0.2,
                pointRadius: 0
              },
              {
                label: 'طريقة كرة الثلج (ج.م)',
                data: sbData,
                borderColor: '#38bdf8',
                fill: false,
                tension: 0.2,
                pointRadius: 0
              },
              {
                label: 'طريقة الانهيار الأعلى فائدة (ج.م)',
                data: avData,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.12)',
                fill: true,
                tension: 0.2,
                pointRadius: 0
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            scales: {
              x: { ticks: { color: cc.tick, maxTicksLimit: 10, font: { family: 'Cairo' } }, grid: { display: false } },
              y: { ticks: { color: cc.tick }, grid: { color: cc.grid } }
            },
            plugins: {
              legend: { labels: { color: cc.legend, font: { family: 'Cairo', size: 11 } } }
            }
          }
        });
      }

      // Validates a debt from a form and returns { debt } or { error }.
      // Editing may set the balance to 0 to mark a debt as paid off.
      function buildDebt(fields, allowZeroBalance) {
        const name = cleanText(fields.name, 80);
        if (!name) return { error: 'أدخل اسماً للدين' };
        const balance = Number(fields.balance);
        if (fields.balance === '' || !Number.isFinite(balance) || balance < 0 || (!allowZeroBalance && balance === 0)) {
          return { error: 'أدخل رصيداً صحيحاً' + (allowZeroBalance ? ' (صفر يعني أنه مسدد)' : ' أكبر من صفر') };
        }
        if (balance > LIMITS.amount) return { error: 'الرصيد أكبر من الحد المسموح' };
        const apr = fields.apr === '' || fields.apr === undefined ? 0 : Number(fields.apr);
        if (!Number.isFinite(apr) || apr < 0 || apr > LIMITS.apr) return { error: 'الفائدة السنوية يجب أن تكون بين 0% و' + LIMITS.apr + '%' };
        const minPay = Number(fields.minPay);
        if (fields.minPay === '' || !Number.isFinite(minPay) || minPay < 1) return { error: 'أدخل قسطاً شهرياً لا يقل عن 1 ج.م' };
        if (minPay > LIMITS.amount) return { error: 'القسط أكبر من الحد المسموح' };
        return {
          debt: {
            id: fields.id || newId('debt'),
            name: name,
            balance: roundMoney(balance),
            apr: Math.round(apr * 100) / 100,
            minPay: roundMoney(minPay)
          }
        };
      }

      function safeJsonParse(rawStr) {
        return JSON.parse(rawStr, function (key, value) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return undefined;
          }
          return value;
        });
      }

      function escapeHtml(str) {
        return String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      // ==========================================
      // ربط جميع عناصر التحكم التفاعلية
      // ==========================================
      function syncInputsFromState() {
        applyTheme();
        document.getElementById('monthlyIncomeInput').value = state.monthlyIncomeBaseline > 0 ? state.monthlyIncomeBaseline : '';
        document.getElementById('txDate').value = todayLocal();

        document.getElementById('compPrincipal').value = state.compound.principal;
        document.getElementById('compPrincipalSlider').value = state.compound.principal;
        document.getElementById('compMonthly').value = state.compound.monthly;
        document.getElementById('compMonthlySlider').value = state.compound.monthly;
        document.getElementById('compRate').value = state.compound.rate;
        document.getElementById('compRateSlider').value = state.compound.rate;
        document.getElementById('compFreq').value = String(state.compound.freq);
        document.getElementById('compMonths').value = state.compound.months;
        document.getElementById('compMonthsSlider').value = Math.min(120, state.compound.months);
        document.getElementById('compInflation').value = state.compound.inflation;

        document.getElementById('loanBalance').value = state.loan.balance;
        document.getElementById('loanBalanceSlider').value = state.loan.balance;
        document.getElementById('loanApr').value = state.loan.apr;
        document.getElementById('loanAprSlider').value = state.loan.apr;
        document.getElementById('loanPayment').value = state.loan.payment;
        document.getElementById('loanPaymentSlider').value = state.loan.payment;
        document.getElementById('loanExtra').value = state.loan.extra;
        document.getElementById('loanExtraSlider').value = state.loan.extra;

        document.getElementById('debtExtraBudget').value = state.debtExtraBudget;
        document.getElementById('debtExtraSlider').value = state.debtExtraBudget;
      }

      // =========================================================================
      // Charts: update in place when possible instead of rebuilding each time
      // =========================================================================
      function showChartFallback(canvas) {
        if (!canvas || canvas.getAttribute('data-fallback') === '1') return;
        canvas.setAttribute('data-fallback', '1');
        const note = document.createElement('p');
        note.className = 'text-xs text-slate-400 p-4';
        note.textContent = 'تعذر عرض الرسم البياني في هذا المتصفح. الأرقام نفسها متاحة في الجداول والبطاقات.';
        canvas.style.display = 'none';
        canvas.parentNode.appendChild(note);
      }

      function upsertChart(key, canvasId, config) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        if (!CHARTS_AVAILABLE) {
          showChartFallback(canvas);
          return;
        }
        const existing = charts[key];
        if (existing && existing.config && existing.config.type === config.type) {
          existing.data = config.data;
          existing.options = config.options;
          existing.update('none');
          return;
        }
        if (existing) existing.destroy();
        charts[key] = new window.Chart(canvas.getContext('2d'), config);
      }

      // Coalesces repeated renders (e.g. while dragging a slider) into one per frame.
      const pendingRenders = [];
      let renderFrame = 0;
      function scheduleRender(fn) {
        if (pendingRenders.indexOf(fn) === -1) pendingRenders.push(fn);
        if (renderFrame) return;
        renderFrame = window.requestAnimationFrame(function () {
          renderFrame = 0;
          const fns = pendingRenders.splice(0, pendingRenders.length);
          fns.forEach(function (f) { f(); });
        });
      }

      // =========================================================================
      // Undo (one step) for deletions and bulk changes
      // =========================================================================
      let undoSnapshot = null;

      function rememberForUndo() {
        undoSnapshot = JSON.stringify(state);
      }

      function undoLastChange() {
        if (!undoSnapshot) return;
        const restored = JSON.parse(undoSnapshot);
        undoSnapshot = null;
        state = restored;
        editingTxId = null;
        editingDebtId = null;
        saveState();
        syncInputsFromState();
        renderAll();
        showToast('تم التراجع عن آخر تغيير', 'ok');
      }

      function undoAction() {
        return { label: 'تراجع', onClick: undoLastChange };
      }

      // =========================================================================
      // Dialogs: focus moves into the dialog, stays there, and returns afterwards
      // =========================================================================
      const dialogReturnFocus = [];

      function getFocusable(root) {
        return Array.from(root.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter(function (el) { return el.offsetParent !== null; });
      }

      function topDialog() {
        const open = Array.from(document.querySelectorAll('[role="dialog"]')).filter(function (d) {
          return !d.classList.contains('hidden');
        });
        if (!open.length) return null;
        // The dialog drawn on top: highest z-index, then the later one in the page.
        const z = function (d) { return parseInt(getComputedStyle(d).zIndex, 10) || 0; };
        return open.reduce(function (top, d) { return z(d) >= z(top) ? d : top; });
      }

      function openDialog(el, focusEl) {
        dialogReturnFocus.push(document.activeElement);
        el.classList.remove('hidden');
        el.classList.add('flex');
        document.body.classList.add('overflow-hidden');
        const target = focusEl || getFocusable(el)[0];
        if (target) target.focus();
      }

      function closeDialog(el) {
        if (el.classList.contains('hidden')) return;
        el.classList.add('hidden');
        el.classList.remove('flex');
        if (!topDialog()) document.body.classList.remove('overflow-hidden');
        const back = dialogReturnFocus.pop();
        if (back && document.contains(back) && typeof back.focus === 'function') back.focus();
      }

      document.addEventListener('keydown', function (evt) {
        const dlg = topDialog();
        if (!dlg) return;
        if (evt.key === 'Escape') {
          evt.preventDefault();
          const cancelBtn = dlg.querySelector('[data-dialog-cancel]');
          if (cancelBtn) cancelBtn.click();
          return;
        }
        if (evt.key !== 'Tab') return;
        const focusable = getFocusable(dlg);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (evt.shiftKey && (document.activeElement === first || !dlg.contains(document.activeElement))) {
          evt.preventDefault();
          last.focus();
        } else if (!evt.shiftKey && (document.activeElement === last || !dlg.contains(document.activeElement))) {
          evt.preventDefault();
          first.focus();
        }
      });

      // A reusable confirmation dialog. Resolves to 'confirm', 'extra' or 'cancel'.
      let confirmResolver = null;

      function askConfirm(opts) {
        const dlg = document.getElementById('confirmDialog');
        document.getElementById('confirmDialogTitle').textContent = opts.title || '';
        document.getElementById('confirmDialogMessage').textContent = opts.message || '';
        const okBtn = document.getElementById('confirmDialogOk');
        const extraBtn = document.getElementById('confirmDialogExtra');
        const cancelBtn = document.getElementById('confirmDialogCancel');
        okBtn.textContent = opts.confirmLabel || 'تأكيد';
        okBtn.className = 'min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold transition ' +
          (opts.danger ? 'bg-rose-600 hover:bg-rose-500 text-white' : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950');
        cancelBtn.textContent = opts.cancelLabel || 'إلغاء';
        if (opts.extraLabel) {
          extraBtn.textContent = opts.extraLabel;
          extraBtn.classList.remove('hidden');
        } else {
          extraBtn.classList.add('hidden');
        }
        if (confirmResolver) confirmResolver('cancel');
        return new Promise(function (resolve) {
          confirmResolver = resolve;
          openDialog(dlg, cancelBtn);
        });
      }

      function settleConfirm(result) {
        const resolve = confirmResolver;
        confirmResolver = null;
        closeDialog(document.getElementById('confirmDialog'));
        if (resolve) resolve(result);
      }

      // =========================================================================
      // Main tabs (WAI-ARIA tabs pattern, right-to-left arrow keys)
      // =========================================================================
      const VIEWS = [
        { tab: 'tabBtnTracker', panel: 'viewTracker' },
        { tab: 'tabBtnInterest', panel: 'viewInterest' },
        { tab: 'tabBtnDebt', panel: 'viewDebt' },
        { tab: 'tabBtnAdmin', panel: 'viewAdmin' }
      ];
      // The admin tab only exists for admin accounts.
      let adminEnabled = false;
      function availableViews() {
        return VIEWS.filter(function (v) { return v.panel !== 'viewAdmin' || adminEnabled; });
      }
      const TAB_ACTIVE_CLS = 'flex-1 min-w-0 min-h-[44px] py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold transition flex items-center justify-center gap-2 bg-emerald-500 text-slate-950 shadow';
      const TAB_IDLE_CLS = 'flex-1 min-w-0 min-h-[44px] py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold transition flex items-center justify-center gap-2 text-slate-300 hover:text-white hover:bg-slate-800/70';
      let activeView = 'viewTracker';

      function renderView(panelId) {
        if (panelId === 'viewTracker') renderTrackerAndKpis();
        else if (panelId === 'viewInterest') renderInterestView();
        else if (panelId === 'viewDebt') renderDebtPlanner();
        else if (panelId === 'viewAdmin' && adminEnabled && Account) Account.renderAdmin();
      }

      function showView(panelId, moveFocus) {
        activeView = panelId;
        VIEWS.forEach(function (v) {
          const tab = document.getElementById(v.tab);
          const panel = document.getElementById(v.panel);
          const isActive = v.panel === panelId;
          const available = v.panel !== 'viewAdmin' || adminEnabled;
          tab.className = (isActive ? TAB_ACTIVE_CLS : TAB_IDLE_CLS) + (available ? '' : ' hidden');
          tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
          tab.setAttribute('tabindex', isActive ? '0' : '-1');
          panel.classList.toggle('hidden', !isActive);
          if (isActive && moveFocus) tab.focus();
        });
        renderView(panelId);
      }

      // Segmented two- and three-way toggles: styling and aria-pressed in one place.
      function setPressed(btnId, pressed, activeCls, idleCls) {
        const btn = document.getElementById(btnId);
        if (!btn) return;
        btn.className = pressed ? activeCls : idleCls;
        btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      }

      function syncBudgetModeButtons() {
        const on = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 text-slate-950 transition';
        const off = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition';
        setPressed('mode503020Btn', state.budgetMode === '503020', on, off);
        setPressed('modeZeroBasedBtn', state.budgetMode === 'zerobased', on, off);
      }

      function renderInterestView() {
        const loanVisible = !document.getElementById('panelLoan').classList.contains('hidden');
        if (loanVisible) renderLoanCalculator();
        else renderCompoundCalculator();
      }

      function renderSampleBanner() {
        const el = document.getElementById('sampleBanner');
        if (el) el.classList.toggle('hidden', !state.isSample);
      }

      function renderBackupInfo() {
        const el = document.getElementById('lastBackupLabel');
        if (!el) return;
        if (state.lastBackupAt) {
          const d = new Date(state.lastBackupAt);
          el.textContent = 'آخر نسخة احتياطية: ' + toLocalIsoDate(d);
        } else {
          el.textContent = 'لم تُنزَّل نسخة احتياطية بعد';
        }
        const legacyBtn = document.getElementById('deleteLegacyDataBtn');
        if (legacyBtn) legacyBtn.classList.toggle('hidden', !hasLegacyData());
      }

      function renderAll() {
        applyTheme();
        syncBudgetModeButtons();
        renderSampleBanner();
        renderBackupInfo();
        renderTrackerAndKpis();
        renderDebtPlanner(); // also fills the debt figures in the summary cards at the top
        renderCompoundCalculator();
        renderLoanCalculator();
      }

      // =========================================================================
      // Backups
      // =========================================================================
      function downloadFile(filename, mime, content) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      }

      function downloadBackup() {
        state.lastBackupAt = new Date().toISOString();
        const record = { app: 'pulsefin-egp', schemaVersion: SCHEMA_VERSION, exportedAt: state.lastBackupAt, state: state };
        downloadFile('pulsefin-backup-' + todayLocal() + '.json', 'application/json', JSON.stringify(record, null, 2));
        saveState();
        renderBackupInfo();
        showToast('تم تنزيل النسخة الاحتياطية. احتفظ بها في مكان آمن خارج المتصفح.', 'ok');
      }

      let backupReminderShown = false;
      function maybeRemindBackup() {
        if (backupReminderShown || state.isSample || state.transactions.length < 20) return;
        const last = state.lastBackupAt ? Date.parse(state.lastBackupAt) : 0;
        if (last && Date.now() - last < 30 * 24 * 60 * 60 * 1000) return;
        backupReminderShown = true;
        showToast('يُنصح بتنزيل نسخة احتياطية من بياناتك مرة كل شهر والاحتفاظ بها خارج التطبيق.', 'warn', { label: 'تنزيل الآن', onClick: downloadBackup });
      }

      let listenersInitialized = false;
      function initEventListeners() {
        if (listenersInitialized) return;
        listenersInitialized = true;
        // تبديل المظهر الليلي والنهاري
        const appleToolsBtn = document.getElementById('appleToolsMenuBtn');
        const appleToolsTray = document.getElementById('appleToolsTray');
        if (appleToolsBtn && appleToolsTray) {
          appleToolsBtn.addEventListener('click', function () {
            const isHidden = appleToolsTray.classList.contains('hidden');
            if (isHidden) {
              appleToolsTray.classList.remove('hidden');
              appleToolsTray.classList.add('flex');
              appleToolsBtn.setAttribute('aria-expanded', 'true');
            } else {
              appleToolsTray.classList.add('hidden');
              appleToolsTray.classList.remove('flex');
              appleToolsBtn.setAttribute('aria-expanded', 'false');
            }
          });
        }

        document.getElementById('themeToggleBtn').addEventListener('click', function () {
          state.theme = state.theme === 'light' ? 'dark' : 'light';
          saveState();
          renderAll(); // chart colours depend on the theme
        });

        // أزرار التبديل الفرعي: المعاملات اليومية / المقارنة الشهرية / الكل
        [['subViewDailyBtn', 'daily'], ['subViewMomBtn', 'mom'], ['subViewAllBtn', 'all']].forEach(function (pair) {
          document.getElementById(pair[0]).addEventListener('click', function () {
            state.trackerSubView = pair[1];
            saveState();
            applyTrackerSubView();
          });
        });

        // توجيه الفائض الشهري: زر عام يسأل عن الوجهة، وزران مباشران داخل كل حاسبة
        document.getElementById('syncSurplusBtn').addEventListener('click', chooseSurplusTarget);
        document.getElementById('pullSurplusToCalcBtn').addEventListener('click', function () { sendSurplusTo('savings'); });
        document.getElementById('pullSurplusToDebtBtn').addEventListener('click', function () { sendSurplusTo('debt'); });

        // =========================================================================
        // Quick-add shortcuts
        // =========================================================================
        const toggleQuickMgrBtn = document.getElementById('toggleQuickTplManagerBtn');
        const quickMgrPanel = document.getElementById('quickTplManagerPanel');
        toggleQuickMgrBtn.addEventListener('click', function () {
          const willOpen = quickMgrPanel.classList.contains('hidden');
          if (willOpen) renderQuickTemplates();
          quickMgrPanel.classList.toggle('hidden', !willOpen);
          toggleQuickMgrBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });

        function deleteQuickTemplate(qId) {
          const target = (state.quickTemplates || []).find(function (q) { return q.id === qId; });
          if (!target) return;
          rememberForUndo();
          state.quickTemplates = state.quickTemplates.filter(function (q) { return q.id !== qId; });
          saveState();
          renderQuickTemplates();
          showToast('تم حذف اختصار "' + target.label + '"', 'warn', undoAction());
        }

        function canAddQuickTemplate() {
          if ((state.quickTemplates || []).length < LIMITS.quickTemplates) return true;
          showToast('وصلت إلى الحد الأقصى للاختصارات (' + LIMITS.quickTemplates + ')', 'warn');
          return false;
        }

        // Builds a shortcut from form values; returns { qt } or { error }.
        function buildQuickTemplate(fields) {
          const label = cleanText(fields.label, 40);
          if (!label) return { error: 'أدخل اسماً للاختصار' };
          const check = buildTransaction({
            type: fields.type,
            bucket: fields.bucket,
            date: todayLocal(),
            desc: fields.desc || label,
            category: fields.category,
            method: fields.method,
            amount: fields.amount
          });
          if (check.error) return { error: check.error };
          const tx = check.tx;
          return {
            qt: {
              id: newId('qt'),
              label: label,
              type: tx.type,
              category: tx.category,
              bucket: tx.bucket,
              method: tx.method,
              amount: tx.amount,
              desc: tx.desc
            }
          };
        }

        document.getElementById('quickTemplatesBar').addEventListener('click', function (e) {
          const delBtn = e.target.closest('.del-quick-tpl-btn');
          if (delBtn) {
            deleteQuickTemplate(delBtn.getAttribute('data-del-qt'));
            return;
          }
          const quickBtn = e.target.closest('.quick-tx-btn');
          if (!quickBtn) return;
          const qId = quickBtn.getAttribute('data-quick-id');
          const qt = (state.quickTemplates || []).find(function (q) { return q.id === qId; });
          if (!qt || !canAddTransaction()) return;
          // Uses the date in the form (today by default), never a fixed day.
          const formDate = document.getElementById('txDate').value;
          const result = buildTransaction({
            type: qt.type,
            bucket: qt.bucket,
            date: isValidIsoDate(formDate) ? formDate : todayLocal(),
            desc: qt.desc || qt.label,
            category: qt.category,
            method: qt.method,
            amount: qt.amount,
            by: paidByForNewTx(false)
          });
          if (result.error) {
            showToast(result.error, 'warn');
            return;
          }
          rememberForUndo();
          state.transactions.push(result.tx);
          sortTransactions();
          const txYm = result.tx.date.slice(0, 7);
          const movedMonth = state.activeMonth !== 'ALL' && state.activeMonth !== txYm;
          if (movedMonth) state.activeMonth = txYm;
          saveState();
          renderTrackerAndKpis();
          showToast('تمت إضافة "' + result.tx.desc + '" (' + formatAmount(result.tx.amount) + ') بتاريخ ' + result.tx.date +
            (movedMonth ? '، وانتقل العرض إلى ' + formatMonthLabel(txYm) : ''), 'ok', undoAction());
        });

        document.getElementById('addQuickTplForm').addEventListener('submit', function (e) {
          e.preventDefault();
          if (!canAddQuickTemplate()) return;
          const type = document.getElementById('quickTplType').value === 'income' ? 'income' : 'expense';
          const category = document.getElementById('quickTplCategory').value;
          const result = buildQuickTemplate({
            label: document.getElementById('quickTplLabel').value,
            amount: document.getElementById('quickTplAmount').value,
            type: type,
            category: category,
            bucket: document.getElementById('quickTplBucket').value,
            method: document.getElementById('quickTplMethod').value,
            desc: cleanText(document.getElementById('quickTplLabel').value, 40) + ' (' + catAr(category) + ')'
          });
          if (result.error) {
            showToast(result.error, 'warn');
            return;
          }
          if (!Array.isArray(state.quickTemplates)) state.quickTemplates = [];
          state.quickTemplates.push(result.qt);
          document.getElementById('quickTplLabel').value = '';
          document.getElementById('quickTplAmount').value = '';
          saveState();
          renderQuickTemplates();
          showToast('تمت إضافة الاختصار "+ ' + result.qt.label + '"', 'ok');
        });

        document.getElementById('quickTplEditList').addEventListener('click', function (e) {
          const saveBtn = e.target.closest('.save-quick-tpl-btn');
          if (saveBtn) {
            const qId = cleanId(saveBtn.getAttribute('data-save-qt'));
            const labelInput = document.querySelector('[data-qt-edit-label="' + qId + '"]');
            const amtInput = document.querySelector('[data-qt-edit-amount="' + qId + '"]');
            const target = (state.quickTemplates || []).find(function (q) { return q.id === qId; });
            if (!target || !labelInput || !amtInput) return;
            const newLabel = cleanText(labelInput.value, 40);
            const newAmt = Number(amtInput.value);
            if (!newLabel) {
              showToast('أدخل اسماً للاختصار', 'warn');
              return;
            }
            if (amtInput.value === '' || !Number.isFinite(newAmt) || newAmt <= 0 || newAmt > LIMITS.amount) {
              showToast('أدخل مبلغاً صحيحاً أكبر من صفر', 'warn');
              return;
            }
            target.label = newLabel;
            target.amount = roundMoney(newAmt);
            target.desc = newLabel + ' (' + catAr(target.category) + ')';
            saveState();
            renderQuickTemplates();
            showToast('تم تحديث الاختصار "' + newLabel + '"', 'ok');
            return;
          }
          const delBtn = e.target.closest('.del-quick-tpl-btn');
          if (delBtn) deleteQuickTemplate(delBtn.getAttribute('data-del-qt'));
        });

        document.getElementById('resetQuickTplBtn').addEventListener('click', function () {
          rememberForUndo();
          state.quickTemplates = getDefaultQuickTemplates();
          saveState();
          renderQuickTemplates();
          showToast('تمت استعادة الاختصارات الافتراضية', 'ok', undoAction());
        });

        document.getElementById('saveCurrentTxAsQuickTplBtn').addEventListener('click', function () {
          if (!canAddQuickTemplate()) return;
          const desc = cleanText(document.getElementById('txDesc').value, 120);
          const result = buildQuickTemplate({
            label: desc.slice(0, 24),
            amount: document.getElementById('txAmount').value,
            type: document.getElementById('txType').value,
            category: document.getElementById('txCategory').value,
            bucket: document.getElementById('txBucket').value,
            method: document.getElementById('txMethod').value,
            desc: desc
          });
          if (result.error) {
            showToast(desc ? result.error : 'أدخل الوصف والمبلغ أولاً لحفظهما كاختصار', 'warn');
            return;
          }
          if (!Array.isArray(state.quickTemplates)) state.quickTemplates = [];
          state.quickTemplates.push(result.qt);
          saveState();
          renderQuickTemplates();
          showToast('تم حفظ "+ ' + result.qt.label + '" كاختصار سريع', 'ok');
        });

        // Main tabs: click, and arrow keys (right-to-left: ArrowLeft moves forward).
        VIEWS.forEach(function (v) {
          const tab = document.getElementById(v.tab);
          tab.addEventListener('click', function () { showView(v.panel, false); });
          tab.addEventListener('keydown', function (evt) {
            const views = availableViews();
            const i = views.indexOf(v);
            let next = -1;
            if (evt.key === 'ArrowLeft') next = (i + 1) % views.length;
            else if (evt.key === 'ArrowRight') next = (i - 1 + views.length) % views.length;
            else if (evt.key === 'Home') next = 0;
            else if (evt.key === 'End') next = views.length - 1;
            if (next === -1) return;
            evt.preventDefault();
            showView(views[next].panel, true);
          });
        });

        // Account: save status, sign out, delete account.
        document.getElementById('syncStatus').addEventListener('click', function () {
          if (syncPhase === 'conflict') resolveConflict();
          else if (dirty) {
            retryDelay = 0;
            uploadNow();
          } else {
            lastRefreshAt = 0;
            refreshFromAccount();
          }
        });
        document.getElementById('signOutBtn').addEventListener('click', signOutFlow);
        document.getElementById('workspaceSelect').addEventListener('change', function (e) {
          const v = e.target.value;
          switchWorkspace(v === 'personal' ? { kind: 'personal', id: null } : { kind: 'shared', id: v });
        });
        document.getElementById('openSharingBtn').addEventListener('click', openSharingDialog);
        document.getElementById('sharedBannerManageBtn').addEventListener('click', openSharingDialog);
        document.getElementById('sharingCloseBtn').addEventListener('click', closeSharingDialog);
        const sharingBody = document.getElementById('sharingDialogBody');
        sharingBody.addEventListener('click', function (evt) {
          const btn = evt.target.closest('button[data-action]');
          if (btn) sharingAction(btn.getAttribute('data-action'), btn.getAttribute('data-id'));
        });
        sharingBody.addEventListener('submit', function (evt) {
          evt.preventDefault();
          const form = evt.target.closest('form[data-form]');
          if (form) sharingSubmit(form.getAttribute('data-form'), form);
        });
        document.getElementById('deleteAccountBtn').addEventListener('click', deleteAccountFlow);

        document.getElementById('activeMonthSelect').addEventListener('change', function (e) {
          state.activeMonth = e.target.value === 'ALL' || isValidYm(e.target.value) ? e.target.value : currentYm();
          editingTxId = null;
          saveState();
          renderTrackerAndKpis();
        });

        document.getElementById('compareMonthA').addEventListener('change', function (e) {
          if (!isValidYm(e.target.value)) return;
          state.compareMonthA = e.target.value;
          saveState();
          renderMonthComparison();
        });

        document.getElementById('compareMonthB').addEventListener('change', function (e) {
          if (!isValidYm(e.target.value)) return;
          state.compareMonthB = e.target.value;
          saveState();
          renderMonthComparison();
        });

        document.getElementById('swapMonthsBtn').addEventListener('click', function () {
          const temp = state.compareMonthA;
          state.compareMonthA = state.compareMonthB;
          state.compareMonthB = temp;
          document.getElementById('compareMonthA').value = state.compareMonthA;
          document.getElementById('compareMonthB').value = state.compareMonthB;
          saveState();
          renderMonthComparison();
        });

        document.querySelectorAll('.month-preset-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const months = Math.round(clampOr(btn.getAttribute('data-month-preset'), 1, LIMITS.months, 24));
            state.compound.months = months;
            document.getElementById('compMonths').value = months;
            document.getElementById('compMonthsSlider').value = Math.min(120, months);
            saveState();
            renderCompoundCalculator();
          });
        });

        document.getElementById('clearFiltersBtn').addEventListener('click', function () {
          document.getElementById('txSearch').value = '';
          document.getElementById('txFilterCategory').value = 'ALL';
          document.getElementById('txFilterBucket').value = 'ALL';
          renderTransactionTable();
        });

        const subOn = 'min-h-[38px] px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-500 text-slate-950 transition';
        const subOff = 'min-h-[38px] px-4 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition';
        const panelComp = document.getElementById('panelCompound');
        const panelLoan = document.getElementById('panelLoan');
        function showCalcPanel(which) {
          setPressed('subTabCompoundBtn', which === 'compound', subOn, subOff);
          setPressed('subTabLoanBtn', which === 'loan', subOn, subOff);
          panelComp.classList.toggle('hidden', which !== 'compound');
          panelLoan.classList.toggle('hidden', which !== 'loan');
          if (which === 'loan') renderLoanCalculator();
          else renderCompoundCalculator();
        }
        document.getElementById('subTabCompoundBtn').addEventListener('click', function () { showCalcPanel('compound'); });
        document.getElementById('subTabLoanBtn').addEventListener('click', function () { showCalcPanel('loan'); });

        document.getElementById('monthlyIncomeInput').addEventListener('input', function (e) {
          state.monthlyIncomeBaseline = clampOr(e.target.value, 0, LIMITS.amount, 0);
          saveState();
          scheduleRender(renderTrackerAndKpis);
        });

        document.getElementById('mode503020Btn').addEventListener('click', function () {
          state.budgetMode = '503020';
          syncBudgetModeButtons();
          saveState();
          renderTrackerAndKpis();
        });
        document.getElementById('modeZeroBasedBtn').addEventListener('click', function () {
          state.budgetMode = 'zerobased';
          syncBudgetModeButtons();
          saveState();
          renderTrackerAndKpis();
        });

        // Keeps type, category and group in the transaction form consistent.
        document.getElementById('txType').addEventListener('change', function (e) {
          const catSel = document.getElementById('txCategory');
          if (e.target.value === 'income') {
            catSel.value = 'Salary';
            document.getElementById('txBucket').value = 'Income';
          } else {
            if (catSel.value === 'Salary' && state.categories[0]) catSel.value = state.categories[0].name;
            document.getElementById('txBucket').value = categoryBucket(catSel.value, state.categories);
          }
        });

        document.getElementById('txCategory').addEventListener('change', function (e) {
          const val = e.target.value;
          const found = state.categories.find(function (c) { return c.name === val; });
          if (found) {
            document.getElementById('txBucket').value = found.bucket;
            document.getElementById('txType').value = 'expense';
          } else if (val === 'Salary') {
            document.getElementById('txBucket').value = 'Income';
            document.getElementById('txType').value = 'income';
          }
        });

        document.getElementById('txBucket').addEventListener('change', function (e) {
          document.getElementById('txType').value = e.target.value === 'Income' ? 'income' : 'expense';
        });

        // إضافة فئة مخصصة جديدة
        document.getElementById('addCategoryForm').addEventListener('submit', function (e) {
          e.preventDefault();
          const nameInput = document.getElementById('newCatName');
          const capInput = document.getElementById('newCatCap');
          const name = cleanText(nameInput.value, 60);
          const bucket = EXPENSE_BUCKETS.indexOf(document.getElementById('newCatBucket').value) !== -1 ? document.getElementById('newCatBucket').value : 'Need';
          if (!name) {
            showToast('أدخل اسماً للفئة', 'warn');
            return;
          }
          const cap = capInput.value === '' ? 0 : clampNum(capInput.value, 0, LIMITS.amount);
          if (cap === null) {
            showToast('أدخل سقفاً شهرياً صحيحاً (صفر أو أكثر)', 'warn');
            return;
          }
          if (state.categories.length >= LIMITS.categories) {
            showToast('وصلت إلى الحد الأقصى للفئات (' + LIMITS.categories + ')', 'warn');
            return;
          }
          const lower = name.toLowerCase();
          const exists = name === 'Salary' || name === CATEGORY_LABELS.Salary || state.categories.some(function (c) {
            return c.name.toLowerCase() === lower || catAr(c.name).toLowerCase() === lower;
          });
          if (exists) {
            showToast('هذه الفئة موجودة بالفعل', 'warn');
            return;
          }
          state.categories.push({ name: name, label: name, bucket: bucket, cap: roundMoney(cap) });
          nameInput.value = '';
          capInput.value = '';
          saveState();
          renderTrackerAndKpis();
          showToast('تمت إضافة فئة "' + name + '"', 'ok');
        });

        document.getElementById('txForm').addEventListener('submit', function (e) {
          e.preventDefault();
          if (!canAddTransaction()) return;
          const result = buildTransaction({
            type: document.getElementById('txType').value,
            bucket: document.getElementById('txBucket').value,
            date: document.getElementById('txDate').value,
            desc: document.getElementById('txDesc').value,
            category: document.getElementById('txCategory').value,
            method: document.getElementById('txMethod').value,
            amount: document.getElementById('txAmount').value,
            by: paidByForNewTx(true)
          });
          if (result.error) {
            showToast(result.error, 'warn');
            return;
          }
          state.transactions.push(result.tx);
          sortTransactions();
          if (state.activeMonth !== 'ALL') state.activeMonth = result.tx.date.slice(0, 7);
          document.getElementById('txDesc').value = '';
          document.getElementById('txAmount').value = '';
          saveState();
          renderTrackerAndKpis();
          showToast('تمت إضافة "' + result.tx.desc + '" (' + formatAmount(result.tx.amount) + ')', 'ok');
          document.getElementById('txDesc').focus();
        });

        document.getElementById('txSearch').addEventListener('input', function () { scheduleRender(renderTransactionTable); });
        ['txFilterCategory', 'txFilterBucket'].forEach(function (id) {
          document.getElementById(id).addEventListener('change', renderTransactionTable);
        });

        // A number box and its slider edit the same value. Typing is clamped to
        // the box's min/max; rendering waits for the next frame so dragging stays smooth.
        function bindPair(numId, sliderId, group, key, renderFn) {
          const numEl = document.getElementById(numId);
          const sldEl = document.getElementById(sliderId);
          const minVal = numEl.hasAttribute('min') ? Number(numEl.getAttribute('min')) : 0;
          const maxVal = numEl.hasAttribute('max') ? Number(numEl.getAttribute('max')) : LIMITS.amount;
          const sldMax = sldEl.hasAttribute('max') ? Number(sldEl.getAttribute('max')) : maxVal;
          const isInt = key === 'months';

          function setValue(v) {
            state[group][key] = isInt ? Math.round(v) : v;
            saveState();
            scheduleRender(renderFn);
          }
          numEl.addEventListener('input', function () {
            if (numEl.value === '') return; // wait until something is typed
            const raw = Number(numEl.value);
            if (!Number.isFinite(raw)) return;
            const v = Math.max(minVal, Math.min(maxVal, raw));
            sldEl.value = Math.min(sldMax, v);
            setValue(v);
          });
          numEl.addEventListener('change', function () {
            numEl.value = state[group][key];
          });
          sldEl.addEventListener('input', function () {
            const v = Math.max(minVal, Math.min(maxVal, Number(sldEl.value) || 0));
            numEl.value = v;
            setValue(v);
          });
        }

        bindPair('compPrincipal', 'compPrincipalSlider', 'compound', 'principal', renderCompoundCalculator);
        bindPair('compMonthly', 'compMonthlySlider', 'compound', 'monthly', renderCompoundCalculator);
        bindPair('compRate', 'compRateSlider', 'compound', 'rate', renderCompoundCalculator);
        bindPair('compMonths', 'compMonthsSlider', 'compound', 'months', renderCompoundCalculator);

        document.getElementById('compFreq').addEventListener('change', function (e) {
          const f = Number(e.target.value);
          state.compound.freq = [1, 4, 12, 365].indexOf(f) !== -1 ? f : 12;
          saveState();
          renderCompoundCalculator();
        });

        const inflationEl = document.getElementById('compInflation');
        inflationEl.addEventListener('input', function () {
          if (inflationEl.value === '') return;
          state.compound.inflation = clampOr(inflationEl.value, 0, LIMITS.inflation, 0);
          saveState();
          scheduleRender(renderCompoundCalculator);
        });
        inflationEl.addEventListener('change', function () {
          inflationEl.value = state.compound.inflation;
        });

        bindPair('loanBalance', 'loanBalanceSlider', 'loan', 'balance', renderLoanCalculator);
        bindPair('loanApr', 'loanAprSlider', 'loan', 'apr', renderLoanCalculator);
        bindPair('loanPayment', 'loanPaymentSlider', 'loan', 'payment', renderLoanCalculator);
        bindPair('loanExtra', 'loanExtraSlider', 'loan', 'extra', renderLoanCalculator);

        const loanTableBtn = document.getElementById('toggleLoanTableBtn');
        loanTableBtn.addEventListener('click', function () {
          const container = document.getElementById('loanTableContainer');
          const willShow = container.classList.contains('hidden');
          container.classList.toggle('hidden', !willShow);
          loanTableBtn.setAttribute('aria-expanded', willShow ? 'true' : 'false');
        });

        const debtExtraNum = document.getElementById('debtExtraBudget');
        const debtExtraSld = document.getElementById('debtExtraSlider');
        debtExtraNum.addEventListener('input', function () {
          if (debtExtraNum.value === '') return;
          state.debtExtraBudget = clampOr(debtExtraNum.value, 0, LIMITS.amount, 0);
          debtExtraSld.value = state.debtExtraBudget;
          saveState();
          scheduleRender(renderDebtPlanner);
        });
        debtExtraNum.addEventListener('change', function () {
          debtExtraNum.value = state.debtExtraBudget;
        });
        debtExtraSld.addEventListener('input', function () {
          state.debtExtraBudget = clampOr(debtExtraSld.value, 0, LIMITS.amount, 0);
          debtExtraNum.value = state.debtExtraBudget;
          saveState();
          scheduleRender(renderDebtPlanner);
        });

        // Two ways to add a debt: remaining amount and instalment only, or with an interest rate.
        const debtModeOn = 'min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950 transition';
        const debtModeOff = 'min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold text-slate-300 hover:text-white transition';
        const simpleForm = document.getElementById('addSimpleDebtForm');
        const aprForm = document.getElementById('addDebtForm');
        function showDebtForm(which) {
          setPressed('debtModeSimpleBtn', which === 'simple', debtModeOn, debtModeOff);
          setPressed('debtModeAprBtn', which === 'apr', debtModeOn, debtModeOff);
          simpleForm.classList.toggle('hidden', which !== 'simple');
          aprForm.classList.toggle('hidden', which !== 'apr');
        }
        document.getElementById('debtModeSimpleBtn').addEventListener('click', function () { showDebtForm('simple'); });
        document.getElementById('debtModeAprBtn').addEventListener('click', function () { showDebtForm('apr'); });

        function updateSimpleDebtPreview() {
          const rem = Number(document.getElementById('simpleDebtRemaining').value) || 0;
          const inst = Number(document.getElementById('simpleDebtInstallment').value) || 0;
          const badge = document.getElementById('simpleDebtPreview');
          if (rem > 0 && inst > 0) {
            badge.textContent = 'المدة المتبقية: ' + Math.ceil(rem / inst) + ' شهر (' + formatCurrency(inst) + '/شهرياً)';
          } else {
            badge.textContent = 'المدة المتبقية: — شهر';
          }
        }
        document.getElementById('simpleDebtRemaining').addEventListener('input', updateSimpleDebtPreview);
        document.getElementById('simpleDebtInstallment').addEventListener('input', updateSimpleDebtPreview);

        function addDebt(fields, clearIds) {
          if (state.debts.length >= LIMITS.debts) {
            showToast('وصلت إلى الحد الأقصى للديون (' + LIMITS.debts + ')', 'warn');
            return;
          }
          const result = buildDebt(fields, false);
          if (result.error) {
            showToast(result.error, 'warn');
            return;
          }
          state.debts.push(result.debt);
          clearIds.forEach(function (id) { document.getElementById(id).value = ''; });
          updateSimpleDebtPreview();
          saveState();
          renderDebtPlanner();
          showToast('تمت إضافة "' + result.debt.name + '" إلى خطة السداد', 'ok');
        }

        simpleForm.addEventListener('submit', function (e) {
          e.preventDefault();
          const remaining = document.getElementById('simpleDebtRemaining').value;
          const installment = document.getElementById('simpleDebtInstallment').value;
          const months = Number(remaining) > 0 && Number(installment) > 0 ? Math.ceil(Number(remaining) / Number(installment)) : 0;
          addDebt({
            name: cleanText(document.getElementById('simpleDebtName').value, 80) || ('قسط شهري (' + months + ' شهر)'),
            balance: remaining,
            apr: 0,
            minPay: installment
          }, ['simpleDebtName', 'simpleDebtRemaining', 'simpleDebtInstallment']);
        });

        aprForm.addEventListener('submit', function (e) {
          e.preventDefault();
          addDebt({
            name: document.getElementById('debtName').value,
            balance: document.getElementById('debtBalance').value,
            apr: document.getElementById('debtApr').value,
            minPay: document.getElementById('debtMinPay').value
          }, ['debtName', 'debtBalance', 'debtApr', 'debtMinPay']);
        });

        // =========================================================================
        // Export, backup and import
        // =========================================================================
        document.getElementById('exportCsvBtn').addEventListener('click', function () {
          const shared = currentBudget();
          const rows = [['التاريخ', 'النوع', 'البيان', 'الفئة', 'المجموعة', 'وسيلة الدفع', 'المبلغ (ج.م)'].concat(shared ? ['بواسطة'] : [])];
          state.transactions.forEach(function (t) {
            const m = shared && t.by ? shared.members.find(function (x) { return x.user_id === t.by; }) : null;
            rows.push([
              sanitizeCsvCell(t.date),
              sanitizeCsvCell(t.type === 'income' ? 'دخل' : 'مصروف'),
              sanitizeCsvCell(t.desc),
              sanitizeCsvCell(catAr(t.category)),
              sanitizeCsvCell(bucketAr(t.bucket)),
              sanitizeCsvCell(methodAr(t.method)),
              Number(t.amount) || 0
            ].concat(shared ? [sanitizeCsvCell(m ? m.email : (t.by ? 'عضو سابق' : ''))] : []));
          });
          const csv = '﻿' + rows.map(function (r) { return r.join(','); }).join('\r\n') + '\r\n';
          downloadFile('pulsefin-transactions-' + todayLocal() + '.csv', 'text/csv;charset=utf-8', csv);
          showToast('تم تصدير ' + state.transactions.length + ' معاملة إلى ملف CSV', 'ok');
        });

        document.getElementById('exportJsonBtn').addEventListener('click', downloadBackup);

        const importInput = document.getElementById('importJsonInput');
        document.getElementById('importJsonBtn').addEventListener('click', function () {
          importInput.click();
        });
        importInput.addEventListener('change', function (e) {
          const file = e.target.files && e.target.files[0];
          importInput.value = '';
          if (!file) return;
          if (file.size > 10 * 1024 * 1024) {
            showToast('الملف كبير جداً (الحد الأقصى 10 ميجابايت)', 'warn');
            return;
          }
          const reader = new FileReader();
          reader.onerror = function () {
            showToast('تعذرت قراءة الملف', 'warn');
          };
          reader.onload = function (evt) {
            let parsed;
            try {
              parsed = safeJsonParse(evt.target.result);
            } catch (err) {
              showToast('الملف ليس نسخة احتياطية صالحة (JSON غير صحيح)', 'warn');
              return;
            }
            // Accepts this version's backup files ({ state: ... }) and older plain ones.
            const payload = parsed && parsed.state && typeof parsed.state === 'object' && !Array.isArray(parsed.state) ? parsed.state : parsed;
            const result = normalizeState(payload);
            if (!result) {
              showToast('الملف لا يحتوي على بيانات نبض المالية', 'warn');
              return;
            }
            const incoming = result.state;
            const skippedText = result.skipped > 0 ? ' سيتم تجاهل ' + result.skipped + ' عنصر غير صالح.' : '';
            askConfirm({
              title: 'استبدال بياناتك بالنسخة الاحتياطية؟',
              message: 'يحتوي الملف على ' + incoming.transactions.length + ' معاملة و' + incoming.debts.length + ' دين. ' +
                'سيحل محل بياناتك الحالية (' + state.transactions.length + ' معاملة).' + skippedText +
                ' يمكنك التراجع مباشرة بعد الاستيراد.',
              confirmLabel: 'استبدال البيانات',
              cancelLabel: 'إلغاء',
              danger: true
            }).then(function (choice) {
              if (choice !== 'confirm') return;
              rememberForUndo();
              state = incoming;
              editingTxId = null;
              editingDebtId = null;
              saveState();
              syncInputsFromState();
              renderAll();
              showToast('تم استيراد ' + incoming.transactions.length + ' معاملة' + (result.skipped > 0 ? ' (تم تجاهل ' + result.skipped + ' عنصر غير صالح)' : ''), 'ok', undoAction());
            });
          };
          reader.readAsText(file);
        });

        // =========================================================================
        // Financial survey and recommended strategy
        // =========================================================================
        const toggleInlineSurveyBtn = document.getElementById('toggleInlineSurveyBtn');
        const inlineSurveyForm = document.getElementById('inlineSurveyForm');
        toggleInlineSurveyBtn.addEventListener('click', function () {
          const willOpen = inlineSurveyForm.classList.contains('hidden');
          if (willOpen) {
            const diag = getCurrentWorkspaceDiagnosis();
            const baseline = Number(state.monthlyIncomeBaseline) || 0;
            document.getElementById('survIncome').value = diag ? diag.income : (baseline > 0 ? baseline : '');
            document.getElementById('survExpenses').value = diag ? diag.monthlyExpenses : '';
            document.getElementById('survTotalDebt').value = diag ? diag.totalDebt : '';
            document.getElementById('survMonthlyDebtPay').value = diag ? diag.monthlyDebtPay : '';
            document.getElementById('survDebtType').value = diag ? diag.debtType : 'none';
            document.getElementById('survGoal').value = diag ? diag.primaryGoal : 'expense_control';
          }
          inlineSurveyForm.classList.toggle('hidden', !willOpen);
          toggleInlineSurveyBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
          if (willOpen) document.getElementById('survIncome').focus();
        });

        // Example cases only fill the form; nothing changes until the form is submitted.
        document.querySelectorAll('.survey-preset-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            const parts = (btn.getAttribute('data-case-preset') || '').split('|');
            if (parts.length < 6) return;
            document.getElementById('survIncome').value = parts[0];
            document.getElementById('survExpenses').value = parts[1];
            document.getElementById('survTotalDebt').value = parts[2];
            document.getElementById('survMonthlyDebtPay').value = parts[3];
            document.getElementById('survDebtType').value = parts[4];
            document.getElementById('survGoal').value = parts[5];
            showToast('تم ملء الحقول بمثال. راجعها ثم اضغط "تحليل وتطبيق" لتطبيقها على ميزانيتك.', 'ok');
          });
        });

        function applyStrategy(diag, fromSurvey) {
          rememberForUndo();
          applyRecommendedStrategyToWorkspace(state, diag, fromSurvey);
          saveState();
          syncInputsFromState();
          renderAll();
          showToast('تم تطبيق "' + diag.title + '" وتحديث سقوف الفئات والحاسبات', 'ok', undoAction());
        }

        document.getElementById('applyAdaptiveStrategyBtn').addEventListener('click', function () {
          const diag = getCurrentWorkspaceDiagnosis();
          if (!diag) {
            showToast('أضف دخلك ومصروفاتك أولاً أو أجب عن الاستبيان', 'warn');
            return;
          }
          applyStrategy(diag, diag.source === 'إجاباتك في الاستبيان');
        });

        inlineSurveyForm.addEventListener('submit', function (e) {
          e.preventDefault();
          const num = function (id) {
            const el = document.getElementById(id);
            return el.value === '' ? 0 : clampNum(el.value, 0, LIMITS.amount);
          };
          const income = num('survIncome');
          const expenses = num('survExpenses');
          const totalDebt = num('survTotalDebt');
          const debtPay = num('survMonthlyDebtPay');
          if (income === null || income <= 0) {
            showToast('أدخل صافي دخلك الشهري (أكبر من صفر)', 'warn');
            document.getElementById('survIncome').focus();
            return;
          }
          if (expenses === null || totalDebt === null || debtPay === null) {
            showToast('تأكد من أن كل المبالغ أرقام صحيحة (صفر أو أكثر)', 'warn');
            return;
          }
          const debtType = totalDebt > 0 ? (document.getElementById('survDebtType').value === 'zero_apr' ? 'zero_apr' : 'high_apr') : 'none';
          const diag = analyzeFinancialCase({
            income: income,
            monthlyExpenses: expenses,
            totalDebt: totalDebt,
            monthlyDebtPay: debtPay,
            debtType: debtType,
            primaryGoal: document.getElementById('survGoal').value || 'expense_control'
          });
          applyStrategy(diag, true);
        });

        // =========================================================================
        // Dialogs: confirmation, reset, welcome, sample data and storage warnings
        // =========================================================================
        document.getElementById('confirmDialogOk').addEventListener('click', function () { settleConfirm('confirm'); });
        document.getElementById('confirmDialogExtra').addEventListener('click', function () { settleConfirm('extra'); });
        document.getElementById('confirmDialogCancel').addEventListener('click', function () { settleConfirm('cancel'); });

        // Clicking the dimmed background acts like the dialog's cancel button.
        document.querySelectorAll('[role="dialog"]').forEach(function (dlg) {
          dlg.addEventListener('click', function (evt) {
            if (evt.target !== dlg) return;
            const cancelBtn = dlg.querySelector('[data-dialog-cancel]');
            if (cancelBtn) cancelBtn.click();
          });
        });

        function startFresh(message) {
          rememberForUndo();
          const theme = state.theme;
          state = getEmptyState();
          state.theme = theme;
          editingTxId = null;
          editingDebtId = null;
          saveState();
          syncInputsFromState();
          renderAll();
          showToast(message, 'warn', undoAction());
        }

        const resetDialog = document.getElementById('resetDialog');
        document.getElementById('openResetModalBtn').addEventListener('click', function () {
          const b = currentBudget();
          document.getElementById('resetDialogScope').textContent = b
            ? 'سيُحذف من الميزانية المشتركة "' + b.name + '" لكل أعضائها'
            : 'سيُحذف من حسابك';
          openDialog(resetDialog, document.getElementById('cancelResetBtn'));
        });
        document.getElementById('cancelResetBtn').addEventListener('click', function () {
          closeDialog(resetDialog);
        });
        document.getElementById('resetBackupBtn').addEventListener('click', downloadBackup);
        document.getElementById('confirmResetBtn').addEventListener('click', function () {
          closeDialog(resetDialog);
          startFresh('تم حذف كل بياناتك');
        });

        const welcomeDialog = document.getElementById('welcomeDialog');
        document.getElementById('welcomeStartEmptyBtn').addEventListener('click', function () {
          closeDialog(welcomeDialog);
          flushSave();
          document.getElementById('monthlyIncomeInput').focus();
        });
        document.getElementById('welcomeSampleBtn').addEventListener('click', function () {
          closeDialog(welcomeDialog);
          const theme = state.theme;
          state = buildSampleState();
          state.theme = theme;
          saveState();
          syncInputsFromState();
          renderAll();
        });
        document.getElementById('welcomeImportBtn').addEventListener('click', function () {
          closeDialog(welcomeDialog);
          flushSave();
          importInput.click();
        });

        document.getElementById('clearSampleBtn').addEventListener('click', function () {
          askConfirm({
            title: 'مسح البيانات التجريبية؟',
            message: 'سيتم حذف كل البيانات المعروضة، بما فيها أي معاملات أضفتها أثناء التجربة، لتبدأ ببيانات فارغة.',
            confirmLabel: 'مسح والبدء',
            cancelLabel: 'إلغاء',
            danger: true
          }).then(function (choice) {
            if (choice === 'confirm') startFresh('تم مسح البيانات التجريبية. ابدأ بإضافة دخلك ومعاملاتك.');
          });
        });

        document.getElementById('deleteLegacyDataBtn').addEventListener('click', function () {
          askConfirm({
            title: 'حذف بيانات الإصدار السابق؟',
            message: 'نُقلت بياناتك إلى هذا الإصدار بالفعل. سيحذف هذا النسخة القديمة (ومعها حسابات الإصدار السابق التجريبية) من هذا المتصفح نهائياً.',
            confirmLabel: 'حذف النسخة القديمة',
            cancelLabel: 'إلغاء',
            danger: true
          }).then(function (choice) {
            if (choice !== 'confirm') return;
            deleteLegacyData();
            renderBackupInfo();
            showToast('تم حذف بيانات الإصدار السابق', 'ok');
          });
        });

        document.getElementById('storageBannerBackupBtn').addEventListener('click', downloadBackup);
        document.getElementById('storageBannerCloseBtn').addEventListener('click', function () {
          document.getElementById('storageBanner').classList.add('hidden');
        });
      }

      function openWelcome() {
        openDialog(document.getElementById('welcomeDialog'), document.getElementById('welcomeStartEmptyBtn'));
      }

      function init() {
        if (CHARTS_AVAILABLE) {
          // Same digits on chart axes as everywhere else in the app.
          window.Chart.defaults.locale = 'en-US';
          window.Chart.defaults.font.family = 'Cairo, system-ui, sans-serif';
        }
        const ver = document.getElementById('appVersionLabel');
        if (ver) ver.textContent = APP_VERSION;
        // Until someone signs in, an empty budget stands behind the sign-in screen.
        state = getEmptyState();
        const themeHint = storageGet(THEME_HINT_KEY);
        if (themeHint === 'dark' || themeHint === 'light') state.theme = themeHint;
        applyTheme();
        initEventListeners();

        if (!Account) {
          console.error('PulseFin: the account module is missing');
          return;
        }
        Account.start({
          onSignedIn: beginSession,
          onSignedOut: function () {
            stopSync();
            window.location.reload();
          },
          toast: showToast,
          confirm: askConfirm
        });

        if (navigator.storage && typeof navigator.storage.persist === 'function') {
          // Asks the browser not to clear this site's data when space runs low.
          navigator.storage.persist().catch(function () { /* not supported everywhere */ });
        }
      }

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
      } else {
        init();
      }
    })();
