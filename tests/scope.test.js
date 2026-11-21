import { describe, test, assert } from './runner.js';

describe('account marks and doctors limited to their own patients (temporary database)', () => {
  test('who owes and who is clear', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { loadBalances, balanceOf } = await import('../js/services/balances.js');
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    try {
      const line = (total) => ({ treatmentItemId: null, description: 'x', teeth: [], qty: 1, unitPrice: total, discount: 0, total });
      await repos.invoices.create({ number: 1, patientId: 'paid', lines: [line(50000)], status: 'paid' });
      await repos.payments.create({ receiptNo: 1, patientId: 'paid', invoiceId: null, amount: 50000 });
      await repos.invoices.create({ number: 2, patientId: 'owes', lines: [line(60000)], status: 'open' });
      await repos.invoices.create({ number: 3, patientId: 'void', lines: [line(90000)], status: 'void' });
      await repos.treatmentItems.create({ patientId: 'started', status: 'in_progress', unitPrice: 30000, qty: 1, invoiceId: null });
      await repos.treatmentItems.create({ patientId: 'planned', status: 'planned', unitPrice: 30000, qty: 1, invoiceId: null });
      await repos.payments.create({ receiptNo: 2, patientId: 'credit', invoiceId: null, amount: 10000 });
      await loadBalances();
      assert.equal(balanceOf('paid'), 0, 'paid in full: clear');
      assert.equal(balanceOf('owes'), 60000);
      assert.equal(balanceOf('started'), 30000, 'treatment started without an invoice is owed');
      assert.equal(balanceOf('credit'), -10000, 'money in advance: clear');
      assert.equal(balanceOf('void'), undefined, 'a void invoice is not charged');
      assert.equal(balanceOf('planned'), undefined, 'planned only: nothing charged yet');
      assert.equal(balanceOf('nobody'), undefined);
    } finally {
      adapter.close();
      await deleteDatabase(name);
    }
  });

  test('a limited doctor sees only their patients, their records and busy time for the rest', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { repoHooks } = await import('../js/data/repository.js');
    const { installPatientScope, otherBookings, ownPatientsOnly } = await import('../js/data/scope.js');
    const { getSession, setSession, clearSession } = await import('../js/core/session.js');
    const { fullMatrix } = await import('../js/core/permissions.js');
    const patients = await import('../js/services/patients.js');
    const saved = getSession();
    const hooks = { ...repoHooks };
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    const as = (id, patientScope, roleId = 'doctor') => setSession({ user: { id, displayName: id, roleId, patientScope }, role: { id: roleId }, permissions: fullMatrix() });
    try {
      installPatientScope(adapter);
      as('admin-user', 'all', 'admin');
      const mine = await repos.patients.create({ name: 'مريض الطبيب', fileNo: 'G-1', searchText: '', doctorId: 'doc-b' });
      const clinic = await repos.patients.create({ name: 'مريض العيادة', fileNo: 'G-2', searchText: '' });
      await repos.appointments.create({ patientId: mine.id, patientName: mine.name, date: '2026-11-20', startMin: 600, duration: 30, status: 'booked', chairId: 'c1' });
      const other = await repos.appointments.create({ patientId: clinic.id, patientName: clinic.name, date: '2026-11-20', startMin: 660, duration: 30, status: 'booked', chairId: 'c1' });
      await repos.invoices.create({ number: 1, patientId: clinic.id, lines: [], status: 'open' });
      await repos.expenses.create({ date: '2026-11-20', amount: 1000 });
      assert.equal((await repos.patients.list()).length, 2, 'everyone else sees all');

      as('doc-b', 'own');
      assert.ok(ownPatientsOnly());
      assert.deepEqual((await repos.patients.list()).map((p) => p.id), [mine.id]);
      assert.equal(await repos.patients.get(clinic.id), null, 'another patient\'s file is not there');
      assert.deepEqual((await repos.appointments.list()).map((a) => a.patientId), [mine.id]);
      assert.equal((await repos.invoices.list()).length, 0);
      assert.equal((await repos.expenses.list()).length, 0, 'clinic expenses are hidden');
      const busy = await otherBookings('2026-11-20', '2026-11-20');
      assert.deepEqual(busy.map((b) => [b.startMin, b.patientName, b.busy]), [[660, '', true]], 'the other booking is just taken time');
      assert.ok(!busy.some((b) => b.id === other.id), 'no real record handed over');
      const added = await patients.createPatient({ name: 'مريض جديد' });
      assert.equal(added.doctorId, 'doc-b', 'what they add is theirs');
      assert.ok(await repos.patients.get(added.id), 'and visible at once');
      const appt = await repos.appointments.create({ patientId: added.id, patientName: added.name, date: '2026-11-21', startMin: 600, duration: 30, status: 'booked' });
      assert.ok(await repos.appointments.get(appt.id));

      as('nurse-user', 'all', 'nurse');
      assert.equal((await repos.patients.list()).length, 3, 'the assistant sees everyone');
      assert.deepEqual(await otherBookings('2026-11-20', '2026-11-20'), []);
    } finally {
      Object.assign(repoHooks, hooks);
      if (saved) setSession(saved); else clearSession();
      adapter.close();
      await deleteDatabase(name);
    }
  });
});
