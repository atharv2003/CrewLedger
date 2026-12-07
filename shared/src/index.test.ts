import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftMinutes, laborCents, TimecardInput } from './index.ts';

const job = 'a'.repeat(24), cc = 'b'.repeat(24), cc2 = 'c'.repeat(24);

test('shift math', () => {
  assert.equal(shiftMinutes('07:00', '15:30', 30), 480);
  assert.equal(shiftMinutes('22:00', '06:00', 30), 450); // crosses midnight
  assert.equal(shiftMinutes('08:00', '08:00'), 1440); // same time = full 24h, not zero
  assert.equal(laborCents(450, 3550), 26625); // 7.5h x $35.50
  assert.equal(laborCents(1, 3333), 56); // rounds half-cents
});

test('split shift must add up exactly', () => {
  const base = { kind: 'timecard', workDate: '2026-03-10', start: '22:00', end: '06:30', breakMinutes: 30 } as const;
  const ok = TimecardInput.safeParse({ ...base, allocations: [{ jobId: job, costCodeId: cc, minutes: 300 }, { jobId: job, costCodeId: cc2, minutes: 180 }] });
  assert.ok(ok.success);
  const off = TimecardInput.safeParse({ ...base, allocations: [{ jobId: job, costCodeId: cc, minutes: 300 }] });
  assert.ok(!off.success);
  assert.match(off.error.issues[0]!.message, /5h 00m but the shift is 8h 00m/);
  const longBreak = TimecardInput.safeParse({ ...base, end: '22:20', allocations: [{ jobId: job, costCodeId: cc, minutes: 1 }] });
  assert.ok(!longBreak.success);
});
