const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('menu ordering preserves every page for each role', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const source = html.slice(html.indexOf('const MENUS ='), html.indexOf('let current = "dash"'));
  const context = { DASH: ['dash', 'داشبورد', () => {}] };
  for (const name of source.match(/\bp[A-Z]\w*/g) || []) context[name] = () => {};
  vm.runInNewContext(source + '\nglobalThis.result = Object.keys(MENUS).map(role => [role, MENUS[role].flatMap(e => e.group ? e.items : [e]).map(p => p[0]), orderedMenu(role).flatMap(e => e.group ? e.items : [e]).map(p => p[0])]);', context);
  for (const [role, before, after] of context.result) {
    assert.equal(new Set(after).size, after.length, role + ' has duplicate pages');
    assert.deepEqual(Array.from(after).sort(), Array.from(before).sort(), role);
  }
});

test('sidebar buttons render for every role', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const source = html.slice(html.indexOf('const MENUS ='), html.indexOf('let current = "dash"'));
  const sidebar = html.slice(html.indexOf('nav.replaceChildren(...entries.flatMap'), html.indexOf('  // Presence follows the main navigation'));
  const context = {
    DASH: ['dash', 'داشبورد', () => {}],
    h: (tag, props, ...children) => ({ tag, props, children }),
    nav: { replaceChildren(...children) { this.children = children; } },
  };
  for (const name of source.match(/\bp[A-Z]\w*/g) || []) context[name] = () => {};
  vm.runInNewContext(source + '\nfor (const role of Object.keys(MENUS)) { globalThis.me = { role }; globalThis.current = orderedMenu(role).flatMap(e => e.group ? e.items : [e])[0][0]; globalThis.entries = orderedMenu(role);\n' + sidebar + '\nif (!nav.children.length) throw Error(role + " empty"); }', context);
});
