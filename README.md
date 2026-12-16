# نبض المالية (PulseFin EGP) 6.1

A personal budgeting app in Arabic for Egyptian pounds. It covers:

- an expense tracker with a month-by-month comparison
- savings and loan calculators
- a debt payoff plan
- a short financial survey that suggests a budget split

It is one static HTML file plus a [Supabase](https://supabase.com) project for accounts:

- People sign up with an email and password. Each person's budget is saved in their account and is available on any device they sign in from.
- A copy is kept in the browser, so the app opens fast and keeps working without a connection.
- **Shared budgets** (👥 المشاركة): a person can create a shared budget and invite up to 5 others by email (6 people in all). Everyone in it sees and edits the same transactions, debts and settings. Each transaction records who paid, and the budget shows each member's share for the month. Each person's own budget stays private.
- Admins get a **لوحة الإدارة** (admin panel) tab: a list of accounts (email, sign-up date, last use, email confirmed, status), with a button to switch an account off or back on. **The admin panel never shows anyone's budget or transactions**, and the database refuses to give them to an admin.

Live site: https://koraiemm490-bit.github.io/Financial-tracker-/

## Set up Supabase (once)

1. **Create the database objects.** In the Supabase dashboard, open **SQL Editor → New query**, paste all of [`supabase/schema.sql`](supabase/schema.sql), and press **Run**. It is safe to run again later, and it must be run again after an update that changes it (version 6.1 adds the shared-budget tables). If the sharing window says sharing is not set up in the database yet, this step was missed.
2. **Tell Supabase where the app lives.** Open **Authentication → URL Configuration**:
   - Set **Site URL** to `https://koraiemm490-bit.github.io/Financial-tracker-/`.
   - Add the same address under **Redirect URLs**.

   Confirmation and password-reset emails link there.
3. **Email sending.** Supabase's built-in email service only delivers to the email addresses of your Supabase team members, and only a few emails per hour. Real users never get the confirmation email, so they cannot sign in. Pick one:
   - **For real users:** in **Authentication → Emails → SMTP Settings**, add an email provider (for example Resend, Brevo or Amazon SES).
   - **To try it out alone:** in **Authentication → Sign In / Providers → Email**, turn off **Confirm email**. People can then sign in straight after signing up. "Forgot password" still needs working email.
4. **Make yourself the admin.** Sign up in the app first. Then run this in the SQL Editor, with your own email:
   ```sql
   update public.profiles set is_admin = true where email = 'you@example.com';
   ```
   Reload the app, and the **لوحة الإدارة** tab appears.

The project address and **publishable** key are in [`supabase/config.json`](supabase/config.json). Both are meant to be public, because every visitor's browser needs them. The build refuses a secret or `service_role` key. To build for another Supabase project, edit that file or set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`.

### Security model

- The tables (`profiles`, `workspaces`, `shared_budgets`, `shared_members`, `shared_invites`) have row level security switched on and no policies. The API roles have no table privileges at all.
- The app can only call database functions. Each one identifies the caller from their sign-in token:
  - Own account: `my_account`, `load_workspace`, `save_workspace`, `delete_my_account`.
  - Admin: `admin_list_users`, `admin_set_disabled`.
  - Shared budgets: `list_my_budgets`, `my_invites`, `create_shared_budget`, `invite_to_budget`, `cancel_invite`, `accept_invite`, `decline_invite`, `leave_budget`, `remove_member`, `rename_shared_budget`, `delete_shared_budget`, `load_shared_budget`, `save_shared_budget`.
- Shared budgets:
  - Only members can load or save a shared budget. Only its owner can invite, remove members, rename or delete it.
  - An invitation can only be accepted by a signed-in account with the same, **confirmed** email address. If "Confirm email" is turned off in Supabase, anyone who signs up with an invited address can join, so keep email confirmation on when budgets are shared.
  - At most 6 people per budget, counting invitations not yet answered. A person can own up to 10 shared budgets and belong to up to 20.
  - Deleting an account deletes the shared budgets it owns and removes it from the others.
- Admin functions check `is_admin` in the database, not in the page. An admin cannot switch off themselves or another admin.
- A switched-off account can still sign in, but it cannot load or save data until an admin switches it back on. Nothing is deleted.
- **What the admin panel does not cover:** whoever owns the Supabase project can still read every table in the Supabase dashboard. Protect that dashboard login with two-factor authentication.
- `tests/sql.mjs` runs the schema in a real Postgres (PGlite) and checks these rules, 107 checks in all. Examples:
  - Direct table access is refused.
  - One person cannot read another's data.
  - Disabled accounts are locked out.
  - Admins get account details only.
  - Conflicting saves are refused.
  - Non-members cannot read a shared budget, and only the owner can manage it.

### Privacy

Budgets are personal financial data, and they are now stored on a server. In Egypt, the Personal Data Protection Law (151/2020) applies:

- **Consent:** sign-up asks for explicit consent.
- **Deletion:** people can delete their account and all of its data at any time, from the data tools menu.
- **Server location:** Supabase stores data in the region chosen when the project was created. If that region is outside Egypt, check the law's cross-border transfer rules.
- **Privacy notice:** publish a short privacy notice before inviting other people.

## Hosting

If you host it, also send these response headers. A `<meta>` tag cannot set them:

```
Content-Security-Policy: frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

GitHub Pages deploys automatically from `.github/workflows/pages.yml` on every push to `main`, but only if all tests pass. In the repository's **Settings → Pages**, **Source** must be **GitHub Actions**.

The page already carries its own Content-Security-Policy in a `<meta>` tag:

- Scripts run only if they match the hash of the four inlined scripts: Chart.js, supabase-js, the account module and the app.
- Network access is allowed only to the configured Supabase project (and Google Fonts).

## Build and test

```
npm install
npm run build   # writes dist/index.html
npm test        # builds, checks supabase/schema.sql in Postgres, then runs the browser tests
```

- Set `SCREENSHOT_DIR=some/folder` to also save screenshots in light and dark mode and on a phone-sized screen.
- `node tests/e2e.mjs <words>` runs only the tests whose name contains those words.
- The tests need Playwright's Chromium. If it is not installed yet, run `npx playwright install chromium` once.

### Source layout

| Path | What it is |
| --- | --- |
| `src/index.html` | Page markup, with placeholders for the CSP, styles and scripts |
| `src/app.js` | Budget logic, storage and sync: one strict-mode function |
| `src/account.js` | Sign-in screens, the Supabase connection and the admin panel |
| `supabase/schema.sql` | Tables, security rules and database functions (run once in Supabase) |
| `supabase/config.json` | Supabase project URL and publishable key |
| `src/styles.css` | Theme (light "Nile" ivory and dark espresso) and component styles |
| `src/tailwind.css`, `tailwind.config.js` | Tailwind 3.4 build input; only the classes used are compiled |
| `build.mjs` | Compiles Tailwind and inlines the CSS, Chart.js 4.4.1, supabase-js and the app into `dist/index.html`, adding the script hashes and the Supabase host to the CSP |
| `tests/sql.mjs` | Checks the database rules in PGlite (Postgres compiled to WebAssembly) |
| `tests/fake-supabase.mjs` | An in-memory Supabase used by the browser tests, with the same rules |
| `tests/e2e.mjs` | Browser tests. They cover:<br>• accounts, sync between devices, conflicts, offline use and the admin panel<br>• dates, validation, import, migration and undo<br>• the calculators, keyboard use, and an axe-core accessibility scan |

## How data is stored

- **In the account:**
  - Each person's budget is one JSON document in `public.workspaces`, with a revision number.
  - Every save names the revision it started from. If another device (or another member of a shared budget) saved in between, the server refuses the save. The app then merges the two versions: changes from both sides are kept, field by field, and when both changed the same item, this page's change wins. View settings such as the selected month stay as they are on each device. If the device copy is too old to merge (it has no record of the account's copy), the app asks which copy to keep instead, and the choice can be undone.
  - A shared budget is one JSON document in `public.shared_budgets`, saved the same way. Each transaction has a `by` field with the member who paid.
- **On the device:**
  - A copy is kept in `localStorage` under `pulsefin_egp_v5:<user id>`, and one per shared budget under `pulsefin_egp_v5:<user id>:shared:<budget id>`. A copy is marked when it holds changes that have not reached the account yet.
  - Signing out deletes these copies. If unsent changes would be lost, the app warns first and offers a backup.
- **When it saves:**
  - A change is written to the device copy 300 ms after the last edit.
  - It is sent to the account about a second later.
  - The status pill in the header shows "محفوظ في حسابك" (saved), "جارٍ الحفظ…" (saving), "غير متصل" (offline) or a problem.
- **Offline:**
  - Changes stay on the device and are sent when the connection returns. The app retries with back-off and also when the browser reports it is online again.
  - The app opens offline from the device copy.
- **Other devices and members:** when the page comes back into view, and every minute while it is open, the app picks up changes saved elsewhere.
- **Several tabs:** a change in one tab is loaded in the others straight away.
- **Data from before accounts:** after signing in to a new, empty account, the app offers to move data saved by the device-only version (or by version 4) into the account. Once the move is saved, the old device copy is removed.

**Backups** are a copy you keep yourself. The app shows the date of the last backup and reminds the user once there are 20 or more transactions and no backup in 30 days.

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

## What changed in version 6.1

- Shared budgets for up to 6 people, with invitations by email, "who paid" on each transaction, per-member totals, and owner controls (remove, rename, delete). Members can leave.
- Edits from two devices or two members are merged instead of asking which copy to keep.

## What changed in version 6

- Real accounts (Supabase Auth) with sign-up, sign-in, email confirmation, password reset and account deletion.
- Data saved per account, kept in sync between devices and tabs. It works offline and resolves conflicts.
- An admin panel to list accounts and switch them off or on, without access to anyone's financial data.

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
