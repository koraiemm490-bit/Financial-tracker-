/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/index.html', './src/app.js', './src/account.js'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Cairo', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cairo', 'monospace']
      }
    }
  }
};
