const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('ts-node/register');
const { StudentsService } = require('../src/students/students.service');
const { Role } = require('@prisma/client');

test('editing preserves omitted English names and accepts an explicit clear', async () => {
  const writes = [];
  const prisma = { student: {
    findFirst: async () => ({ id: 's', universityId: 'u' }),
    update: async ({ data }) => { writes.push(data); return data; },
  } };
  const service = new StudentsService(prisma, { log: async () => {} });
  const actor = { role: Role.SYSTEM_MANAGER, universityId: 'u' };
  await service.update(actor, 's', { firstName: 'علی' });
  await service.update(actor, 's', { firstNameEn: '', lastNameEn: 'Rezaei' });
  assert.equal('firstNameEn' in writes[0], false);
  assert.equal('lastNameEn' in writes[0], false);
  assert.equal(writes[1].firstNameEn, '');
  assert.equal(writes[1].lastNameEn, 'Rezaei');
});

test('batch traverses all pages and only fills missing fields', async () => {
  const rows = Array.from({ length: 65 }, (_, i) => ({
    id: String(i).padStart(3, '0'), universityId: 'u',
    firstName: 'علی', lastName: 'رضا',
    firstNameEn: i % 2 ? 'Manual' : null,
    lastNameEn: i % 3 ? 'Existing' : '',
  }));
  rows.push({ id: '999', universityId: 'other', firstName: 'علی', lastName: 'رضا', firstNameEn: null, lastNameEn: null });
  const prisma = { student: {
    count: async ({ where }) => rows.filter(r => r.universityId === where.universityId).length,
    findMany: async ({ where, take }) => rows.filter(r => r.universityId === where.universityId &&
      (!where.id || r.id > where.id.gt)).slice(0, take).map(r => ({ ...r })),
    updateMany: async ({ where, data }) => {
      const row = rows.find(r => Object.entries(where).every(([key, value]) => r[key] === value));
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  } };
  const service = new StudentsService(prisma, {});
  const actor = { role: Role.SYSTEM_MANAGER, universityId: 'u' };
  const { jobId } = service.startEnglishNamesBatch(actor);
  let job;
  do {
    await new Promise(resolve => setImmediate(resolve));
    job = service.englishNamesBatchStatus(actor, jobId);
  } while (job.status === 'RUNNING');
  assert.equal(job.status, 'COMPLETED');
  assert.equal(job.processed, 65);
  assert.equal(job.total, 65);
  assert.equal(job.generated, rows.slice(0, 65).filter((_, i) => i % 2 === 0 || i % 3 === 0).length);
  assert.equal(job.generated + job.skipped + job.errors, 65);
  assert.equal(rows[1].firstNameEn, 'Manual');
  assert.equal(rows[1].lastNameEn, 'Existing');
  assert.equal(rows[0].firstNameEn, 'Ali');
  assert.equal(rows[0].lastNameEn, 'Reza');
  assert.equal(rows[65].firstNameEn, null);
});

test('form keeps manual edits and clears when Persian changes', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const source = fs.readFileSync('public/persian-names.js', 'utf8') +
    html.slice(html.indexOf('function bindStudentEnglishNames'), html.indexOf('function studentFields(st)'));
  const context = vm.createContext({});
  vm.runInContext(source, context);
  const input = value => ({
    value, handlers: {},
    addEventListener(name, fn) { this.handlers[name] = fn; },
    change(value) { this.value = value; this.handlers.input?.(); },
    blur() { this.handlers.blur?.(); },
  });
  const elements = { firstName: input(''), lastName: input(''), firstNameEn: input(''), lastNameEn: input('') };
  const form = { elements };
  context.bindStudentEnglishNames(form);
  elements.firstName.change('علی');
  assert.equal(elements.firstNameEn.value, '');
  elements.firstName.blur();
  assert.equal(elements.firstNameEn.value, 'Ali');
  elements.firstNameEn.change('');
  elements.firstName.change('رضا');
  elements.firstName.blur();
  assert.equal(elements.firstNameEn.value, '');
  const data = {};
  context.collectStudentEnglishNames(data, form);
  assert.equal(data.firstNameEn, '');
  const edit = { elements: { firstName: input('علی'), lastName: input('رضا'), firstNameEn: input('Alee'), lastNameEn: input('Reza') } };
  context.bindStudentEnglishNames(edit, { firstNameEn: 'Alee', lastNameEn: 'Reza' });
  edit.elements.firstName.change('محمد');
  edit.elements.firstName.blur();
  assert.equal(edit.elements.firstNameEn.value, 'Alee');
  edit.elements.firstNameEn.change('');
  const patch = {};
  context.collectStudentEnglishNames(patch, edit, { firstNameEn: 'Alee', lastNameEn: 'Reza' });
  assert.equal(patch.firstNameEn, '');
  assert.equal('lastNameEn' in patch, false);
});

test('inline frontend scripts parse', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const [, source] of scripts) if (source.trim()) new vm.Script(source);
});

test('expanded names and compound surnames match in browser and backend', () => {
  const { transliteratePersianName } = require('../src/students/persian-name');
  const html = fs.readFileSync('public/index.html', 'utf8');
  const source = fs.readFileSync('public/persian-names.js', 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source, context);
  for (const [name, expected] of [['آناهیتا', 'Anahita'], ['رضایی', 'Rezaei'], ['احمدپور', 'Ahmadpour'], ['علی‌رضا', 'Alireza']]) {
    assert.equal(transliteratePersianName(name), expected);
    assert.equal(context.transliteratePersianName(name), expected);
  }
});

test('resident exports contain stored English names in CSV and XLSX', async () => {
  const XLSX = require('xlsx');
  const prisma = {
    dormitory: { findMany: async () => [{ id: 'd', name: 'Dorm' }] },
    assignment: { findMany: async () => [{
      dormitoryId: 'd', kind: 'BED',
      student: { firstName: 'علی', lastName: 'رضا', firstNameEn: 'Manual', lastNameEn: 'Reza' },
      room: { number: '1', capacity: 2, building: { name: 'A' } }, bed: { label: '1' },
    }] },
  };
  const service = new StudentsService(prisma, {});
  const actor = { role: Role.SYSTEM_MANAGER, universityId: 'u' };
  const csv = await service.exportResidents(actor, undefined, undefined, 'csv');
  assert.ok(csv.buffer.toString('utf8').includes('"Manual","Reza"'));
  const excel = await service.exportResidents(actor, undefined, undefined, 'xlsx');
  const workbook = XLSX.read(excel.buffer, { type: 'buffer' });
  const [row] = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
  assert.equal(row['نام انگلیسی'], 'Manual');
  assert.equal(row['نام خانوادگی انگلیسی'], 'Reza');
});
