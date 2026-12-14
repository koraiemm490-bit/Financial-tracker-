// Builds dist/index.html: one self-contained file with the styles, Chart.js
// and the app inlined, plus a Content-Security-Policy that only allows those
// exact scripts (by hash) and Google Fonts.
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

// 2. Scripts.
const chartJs = read('node_modules/chart.js/dist/chart.umd.js');
const appJs = read('src/app.js');

function inlineScript(code) {
  // "</script" inside the code would end the tag early.
  return code.replace(/<\/script/gi, '<\\/script');
}

// The hash covers the exact text between <script> and </script>.
const chartInline = inlineScript(chartJs);
const appInline = '\n' + inlineScript(appJs) + '\n';
const hash = (code) => "'sha256-" + createHash('sha256').update(code, 'utf8').digest('base64') + "'";

const csp = [
  "default-src 'none'",
  `script-src ${hash(chartInline)} ${hash(appInline)}`,
  // Inline style attributes are used for progress-bar widths.
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  'img-src data: blob:',
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

// 3. Assemble.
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
fill('APP', `<script>${appInline}</script>`);

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'index.html'), html);
console.log(`dist/index.html written (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`);
