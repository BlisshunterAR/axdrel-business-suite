// pdf.js warns at start-up that it cannot draw pages (no canvas). This program only
// reads text, so those lines are hidden from the program window.
const QUIET = /^Warning: Cannot (load "@napi-rs\/canvas"|polyfill `)/;
for (const name of ['log', 'warn']) {
  const original = console[name].bind(console);
  console[name] = (...args) => { if (typeof args[0] === 'string' && QUIET.test(args[0])) return; original(...args); };
}
