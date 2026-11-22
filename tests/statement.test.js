import { describe, test, assert } from './runner.js';
import { statementFor } from '../js/modules/patients/print-file.js';

const ledger = [
  { date: '2026-09-10', ref: 'INV-1', debit: 100000, credit: 0 },
  { date: '2026-09-10', ref: 'RC-1', debit: 0, credit: 40000 },
  { date: '2026-10-05', ref: 'INV-2', debit: 50000, credit: 0 },
  { date: '2026-10-20', ref: 'RC-2', debit: 0, credit: 30000 },
  { date: '2026-11-02', ref: 'RC-3', debit: 0, credit: 100000 },
];

describe('account statement', () => {
  test('the whole account: running balance and totals', () => {
    const s = statementFor(ledger);
    assert.equal(s.opening, 0);
    assert.deepEqual(s.rows.map((r) => r.balance), [100000, 60000, 110000, 80000, -20000]);
    assert.equal(s.debit, 150000);
    assert.equal(s.credit, 170000);
    assert.equal(s.closing, -20000, 'paid more than billed: credit');
  });
  test('a period carries the balance before it', () => {
    const s = statementFor(ledger, '2026-10-01', '2026-10-31');
    assert.equal(s.opening, 60000, 'September: 1,000 billed − 400 paid');
    assert.deepEqual(s.rows.map((r) => r.ref), ['INV-2', 'RC-2']);
    assert.deepEqual(s.rows.map((r) => r.balance), [110000, 80000]);
    assert.equal(s.closing, 80000);
  });
  test('only an end date: from the start until then', () => {
    const s = statementFor(ledger, '', '2026-09-30');
    assert.equal(s.rows.length, 2);
    assert.equal(s.closing, 60000);
  });

  test('one patient\'s file for any user who may see patients; everyone only for the Admin (temporary database)', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { getSession, setSession, clearSession } = await import('../js/core/session.js');
    const { fullMatrix } = await import('../js/core/permissions.js');
    const { collectArchive } = await import('../js/services/patient-archive.js');
    const saved = getSession();
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    try {
      const a = await repos.patients.create({ name: 'مريض الملف', fileNo: 'G-1', searchText: '' });
      await repos.patients.create({ name: 'مريض آخر', fileNo: 'G-2', searchText: '' });
      await repos.appointments.create({ patientId: a.id, patientName: a.name, date: '2026-11-01', startMin: 600, duration: 30, status: 'done' });
      setSession({ user: { id: 'r', displayName: 'r', roleId: 'reception' }, role: { id: 'reception' }, permissions: fullMatrix() });
      const one = await collectArchive({ patientId: a.id });
      assert.deepEqual(one.patients.map((p) => p.name), ['مريض الملف']);
      assert.equal(one.appointments.length, 1);
      let refused = false;
      try { await collectArchive(); } catch { refused = true; }
      assert.ok(refused, 'every patient: Admin only');
    } finally {
      if (saved) setSession(saved); else clearSession();
      adapter.close();
      await deleteDatabase(name);
    }
  });
});
