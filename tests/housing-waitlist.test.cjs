const { test } = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register');
const { HousingWaitlistService } = require('../src/housing-waitlist/housing-waitlist.service');
const { HousingWaitlistStatus: S, HousingReferralKind, ResidencyStatus } = require('@prisma/client');

test('list applies university, priority and score filters', async () => {
  let query;
  const prisma = { housingWaitlistApplicant: {
    findMany: async q => { query = q; return []; },
    count: async () => 0,
  } };
  const svc = new HousingWaitlistService(prisma, {}, {}, {});
  await svc.list({ universityId: 'u' }, { priority: 'HIGH', minScore: 10, page: 1, limit: 50 });
  assert.equal(query.where.universityId, 'u');
  assert.equal(query.where.priority, 'HIGH');
  assert.equal(query.where.score.gte, 10);
});

test('issue reuses an unhoused student and links the applicant', async () => {
  const applicant = { id: 'a', universityId: 'u', nationalId: '123', gender: 'MALE', status: S.WAITING };
  const prisma = {
    housingWaitlistApplicant: { findFirst: async () => applicant },
    student: { findUnique: async () => ({ id: 's', gender: 'MALE', status: ResidencyStatus.NOT_HOUSED }) },
  };
  let args;
  const referrals = { create: async (...a) => { args = a; return { id: 'r' }; } };
  const svc = new HousingWaitlistService(prisma, {}, {}, referrals);
  const result = await svc.issue({ universityId: 'u' }, 'a', { dormitoryId: 'd' });
  assert.equal(result.id, 'r');
  assert.equal(args[1].studentId, 's');
  assert.equal(args[1].kind, HousingReferralKind.NEW_STUDENT);
  assert.equal(args[2], 'a');
});

test('withdrawn applicants cannot be referred', async () => {
  const prisma = { housingWaitlistApplicant: { findFirst: async () => ({ status: S.WITHDRAWN }) } };
  const svc = new HousingWaitlistService(prisma, {}, {}, {});
  await assert.rejects(svc.issue({ universityId: 'u' }, 'a', { dormitoryId: 'd' }));
});
