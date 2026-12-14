# نبض المالية (PulseFin EGP) 5.0

A personal budgeting app in Arabic for Egyptian pounds. It covers:

- an expense tracker with a month-by-month comparison
- savings and loan calculators
- a debt payoff plan
- a short financial survey that suggests a budget split

It is one HTML file. There are no accounts and no server: each person's data stays in their own browser on their own device.

## Use it

Open `dist/index.html` in a browser, or host that single file anywhere static, such as GitHub Pages, Netlify, Cloudflare Pages or any web server. Nothing else needs to be deployed.

If you host it, also send these response headers. A `<meta>` tag cannot set them:

```
Content-Security-Policy: frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

The page already carries its own Content-Security-Policy in a `<meta>` tag:

- Scripts run only if they match the hash of the two inlined scripts (Chart.js and the app).
- All network access is blocked except Google Fonts.

## Build and test

```
npm install
npm run build   # writes dist/index.html
npm test        # builds, then runs the browser tests in tests/e2e.mjs
```

- Set `SCREENSHOT_DIR=some/folder` to also save screenshots in light and dark mode and on a phone-sized screen.
- `node tests/e2e.mjs <words>` runs only the tests whose name contains those words.
- The tests need Playwright's Chromium. If it is not installed yet, run `npx playwright install chromium` once.

### Source layout

| Path | What it is |
| --- | --- |
| `src/index.html` | Page markup, with placeholders for the CSP, styles and scripts |
| `src/app.js` | All app logic: one strict-mode function with no dependencies except Chart.js |
| `src/styles.css` | Theme (light "Nile" ivory and dark espresso) and component styles |
| `src/tailwind.css`, `tailwind.config.js` | Tailwind 3.4 build input; only the classes used are compiled |
| `build.mjs` | Compiles Tailwind and inlines the CSS, Chart.js 4.4.1 and the app into `dist/index.html`, adding the script hashes to the CSP |
| `tests/e2e.mjs` | Browser tests: storage, dates, validation, import, migration, undo, multi-tab, calculators, keyboard and an axe-core accessibility scan |

## How data is stored

- **Where:** everything is one JSON record in `localStorage` under the key `pulsefin_egp_v5`, shaped as `{ app, schemaVersion, savedAt, state }`.
- **When it saves:** writes are batched (300 ms after the last change). Any pending write is flushed when the tab is hidden or closed.
- **When saving fails:** if the browser refuses to save (storage full, private mode, storage blocked), a red banner appears with a backup button. The app never fails silently.
- **Unreadable data:** if the saved record cannot be read, it is kept under `pulsefin_egp_v5_unreadable_<time>` and the app starts empty. The app never overwrites it.
- **Several tabs:** if the app is open in two tabs, a change in one tab reloads the data in the other, so the tabs never overwrite each other.
- **Eviction:** the app asks the browser to keep its data (`navigator.storage.persist()`), but browsers may still clear site data. Safari clears script-written storage after 7 days without a visit unless the site was added to the Home Screen. Clearing browsing data also removes it.

**Backups are the only copy outside the browser.** The app shows the date of the last backup and reminds the user once there are 20 or more transactions and no backup in 30 days.

- **Download a backup:** "تنزيل نسخة احتياطية" saves `pulsefin-backup-YYYY-MM-DD.json`.
- **Restore:** "استعادة نسخة احتياطية" restores a backup. It says how many items are in the file and how many will be skipped, then replaces the data only after confirmation. The restore can be undone.
- **CSV export:** "تصدير CSV" exports the transactions with a UTF-8 BOM and CRLF line endings, so Excel opens them correctly. Cells that look like formulas are neutralised.

### Validation

Every value that is loaded or imported goes through one function, `normalizeState`:

- Numbers outside the allowed range are clamped to the nearest limit. For example, an APR above 100% becomes 100%, and amounts are capped at 10 billion.
- Rows without a valid date or a positive amount are skipped and counted.
- IDs are cleaned, and duplicate IDs are replaced.
- Text is stored as plain text and always escaped when shown.

The same rules apply when typing into forms and when editing rows inline.

### Upgrading from version 4 (the multi-account demo)

- **What carries over:** on the first start, the app copies the workspace of the person who was signed in from the old record (`pulsefin_egp_relational_db_v1`, or else `pulsefin_egp_arabic_suite_v4`).
- **What is skipped:** if that workspace is still the untouched demo data, nothing is copied and the welcome screen appears. Other demo accounts and shared accounts are never copied.
- **Old data:** the old record is left in place until the user presses "حذف بيانات الإصدار السابق" in the data tools menu. That button also removes the old IndexedDB copy.

## What changed from version 4

- **Removed:** the client-side sign-in, admin panel, demo accounts and shared accounts. Passwords were stored in the page and anyone could switch accounts or make themselves admin.
- **Data mix-up fixed:** a variable was used before it was defined (a temporal dead zone error), and the error was hidden. Because of it, every account loaded the old shared record, data from one account was shown in another, and the first save overwrote the wrong account.
- **Dates:**
  - Use the device's local calendar instead of UTC.
  - Months come from the data instead of being fixed to 2026.
  - Quick add uses the date in the form instead of the 15th of the month shown.
- **Calculations:**
  - The diagnosis uses the actual spending; it read a field that did not exist.
  - "All months" averages and limits cover the real number of months.
  - Zero-based mode uses the category limits as targets.
  - The strategy split no longer counts the same money twice or creates limits that add up to more than the budget.
  - The surplus button asks where the money should go instead of putting it into three calculators at once.
- **Calculator messages:** the loan and debt calculators explain when a payment never pays off a debt, or takes longer than 50 or 30 years, instead of showing figures that look valid but are wrong. Interest-free loans (0%) are supported.
- **Undo:** available for deletions, imports, strategy changes and "delete all data".
- **Accessibility:**
  - Proper tabs that follow the right-to-left arrow-key pattern.
  - Dialogs keep keyboard focus inside them and return it on close.
  - Toggle buttons announce their state.
  - Charts have text alternatives.
  - Contrast is fixed in both themes.
  - Tested with axe-core, with no serious or critical issues.
- **Speed:** charts update in place, and slider drags are drawn once per frame.
- **No third-party code at run time:** the Tailwind Play CDN, which is not meant for production, is replaced by a compiled stylesheet. Chart.js is inlined instead of loaded from a CDN.

The calculations are planning estimates, not financial advice.
