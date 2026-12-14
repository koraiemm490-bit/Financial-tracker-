// Builds dist/index.html: one self-contained file with the styles, Chart.js,
// the Supabase client and the app inlined, plus a Content-Security-Policy that
// only allows those exact scripts (by hash), Google Fonts, and connections to
// the one Supabase project the app uses.
//
// The Supabase project comes from supabase/config.json, or from the
// SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY environment variables. Only the
// public ("publishable" / "anon") key belongs here, never a secret or
// service_role key.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

// 1. Tailwind: compile only the classes the page and script use.
const tmp = mkdtempSync(join(tmpdir(), 'pulsefin-'));
const twOut = join(tmp, 'tailwind.css');
execFileSync(join(root, 'node_modules', '.bin', 'tailwindcss'), [
  '-c', join(root, 'tailwind.config.js'),
  '-i', join(root, 'src', 'tailwind.css'),
  '-o', twOut,
  '--minify'
], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, BROWSERSLIST_IGNORE_OLD_DATA: '1' }
});
const tailwindCss = readFileSync(twOut, 'utf8');
rmSync(tmp, { recursive: true, force: true });

// The app's own rules come first and Tailwind's after, the same order the
// original page had with the Tailwind CDN script.
const css = read('src/styles.css') + '\n' + tailwindCss;

// 2. Supabase project.
const fileConfig = JSON.parse(read('supabase/config.json'));
const supabaseUrl = (process.env.SUPABASE_URL || fileConfig.url || '').replace(/\/+$/, '');
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY || fileConfig.publishableKey || '';
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(supabaseUrl)) {
  throw new Error('supabase/config.json: "url" must look like https://<project>.supabase.co');
}
if (/^sb_secret_/.test(supabaseKey) || /service_role/.test(Buffer.from(supabaseKey.split('.')[1] || '', 'base64').toString())) {
  throw new Error('That is a secret key. Use the publishable (public) key: it is visible to everyone who opens the page.');
}
if (supabaseKey.length < 20) throw new Error('supabase/config.json: "publishableKey" is missing');

// 3. Scripts.
const chartJs = read('node_modules/chart.js/dist/chart.umd.js');
const supabaseJs = read('node_modules/@supabase/supabase-js/dist/umd/supabase.js');
const appJs = read('src/app.js');
let accountJs = read('src/account.js');
for (const [placeholder, value] of [['__SUPABASE_URL__', supabaseUrl], ['__SUPABASE_PUBLISHABLE_KEY__', supabaseKey]]) {
  if (accountJs.split(placeholder).length !== 2) throw new Error(`src/account.js must contain ${placeholder} exactly once`);
  accountJs = accountJs.replace(placeholder, () => JSON.stringify(value).slice(1, -1));
}

function inlineScript(code) {
  // "</script" inside the code would end the tag early.
  return code.replace(/<\/script/gi, '<\\/script');
}

// The hash covers the exact text between <script> and </script>.
const chartInline = inlineScript(chartJs);
const supabaseInline = inlineScript(supabaseJs);
const accountInline = '\n' + inlineScript(accountJs) + '\n';
const appInline = '\n' + inlineScript(appJs) + '\n';
const hash = (code) => "'sha256-" + createHash('sha256').update(code, 'utf8').digest('base64') + "'";

const csp = [
  "default-src 'none'",
  `script-src ${hash(chartInline)} ${hash(supabaseInline)} ${hash(accountInline)} ${hash(appInline)}`,
  // Inline style attributes are used for progress-bar widths.
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  'img-src data: blob:',
  `connect-src ${supabaseUrl}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

// 4. Assemble.
let html = read('src/index.html');
function fill(marker, content) {
  const tag = `<!-- @${marker} -->`;
  if (html.split(tag).length !== 2) throw new Error(`marker ${tag} must appear exactly once`);
  // A function replacement keeps "$" sequences in the content literal.
  html = html.replace(tag, () => content);
}
fill('CSP', `<meta http-equiv="Content-Security-Policy" content="${csp}" />`);
fill('STYLES', `<style>\n${css}\n</style>`);
fill('CHARTJS', `<script>${chartInline}</script>`);
fill('SUPABASE', `<script>${supabaseInline}</script>`);
fill('ACCOUNT', `<script>${accountInline}</script>`);
fill('APP', `<script>${appInline}</script>`);

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'index.html'), html);
console.log(`dist/index.html written (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`);
