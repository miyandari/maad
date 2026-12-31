const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('manual presence form renders for managers and supervisors', async () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const source = html.slice(html.indexOf('async function pShiftActivity('), html.indexOf('async function pPsychPresence('));
  for (const role of ['SYSTEM_MANAGER', 'DORM_SUPERVISOR']) {
    const actions = [];
    let fields;
    const element = () => ({ value: '', classList: { add() {} }, append() {}, replaceChildren() {} });
    const ctx = {
      me: { role }, URLSearchParams, toast: message => { throw Error(message); }, h: element, jdate: value => ({ ...element(), value }),
      api: async (_method, path) => path.includes('shift-activity') ? [] : { items: [] },
      num: String, table: () => ({}), card: element, filterSelect: element,
      act: (label, fn) => { actions.push({ label, fn }); return {}; },
      modal: (_title, formFields) => { fields = formFields; },
    };
    vm.runInNewContext(source + '\nglobalThis.run = pShiftActivity;', ctx);
    await ctx.run(element());
    actions.find(a => a.label === 'ثبت حضور دستی').fn();
    assert.equal(fields.some(f => f.name === 'dormitoryId'), role === 'SYSTEM_MANAGER');
  }
});
