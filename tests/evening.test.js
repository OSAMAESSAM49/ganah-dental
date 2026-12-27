import { describe, test, assert } from './runner.js';
import { reminderDue, syncIsDone } from '../js/components/evening-check.js';

describe('evening reminder (8 PM)', () => {
  const base = { minutes: 20 * 60, today: '2026-12-27', doneDay: '2026-12-26', now: 1000, snoozedUntil: 0 };
  test('due from 8 PM until confirmed that day', () => {
    assert.equal(reminderDue(base), true);
    assert.equal(reminderDue({ ...base, minutes: 20 * 60 - 1 }), false, '7:59 PM is too early');
    assert.equal(reminderDue({ ...base, minutes: 23 * 60, doneDay: undefined }), true, 'opened late, never confirmed');
    assert.equal(reminderDue({ ...base, doneDay: '2026-12-27' }), false, 'confirmed today');
  });
  test('waits while snoozed', () => {
    assert.equal(reminderDue({ ...base, snoozedUntil: 1001 }), false);
    assert.equal(reminderDue({ ...base, snoozedUntil: 1000 }), true);
  });
  test('synced only when nothing waits and the last round is recent', () => {
    const now = Date.parse('2026-12-27T18:00:00Z');
    const ok = { state: 'ok', pending: 0, lastSyncAt: '2026-12-27T17:59:00Z' };
    assert.equal(syncIsDone(ok, now), true);
    assert.equal(syncIsDone({ ...ok, pending: 1 }, now), false, 'edits waiting');
    for (const state of ['offline', 'error', 'auth']) assert.equal(syncIsDone({ ...ok, state }, now), false, state);
    assert.equal(syncIsDone({ ...ok, lastSyncAt: '2026-12-27T17:00:00Z' }, now), false, 'an hour old');
    assert.equal(syncIsDone({ ...ok, lastSyncAt: null }, now), false);
    assert.equal(syncIsDone({ state: 'off', pending: 0, lastSyncAt: null }, now), true, 'device not linked');
  });
});
