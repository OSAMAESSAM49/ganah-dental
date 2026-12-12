import { describe, test, assert } from './runner.js';

describe('dashboard cards, ownership rules and day billing (temporary database)', () => {
  test('only Admin or the creator may void/edit invoices and change patients with invoices', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { loadSettings } = await import('../js/data/settings.js');
    const { getSession, setSession, clearSession } = await import('../js/core/session.js');
    const { fullMatrix } = await import('../js/core/permissions.js');
    const { cardVisible } = await import('../js/core/dashboard-cards.js');
    const billing = await import('../js/services/billing.js');
    const patients = await import('../js/services/patients.js');
    const treatment = await import('../js/services/treatment.js');
    const { todayISO } = await import('../js/core/format.js');
    const { repoHooks } = await import('../js/data/repository.js');
    const savedActor = repoHooks.actor;
    repoHooks.actor = () => getSession()?.user?.id ?? null; // records remember who created them
    const saved = getSession();
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    const as = (id, roleId = 'reception') => setSession({ user: { id, displayName: id, roleId }, role: { id: roleId }, permissions: fullMatrix(), startedAt: new Date().toISOString() });
    try {
      await loadSettings();
      // Reception user A registers a patient and bills them.
      as('user-a');
      const p = await patients.createPatient({ name: 'مريض فواتير', phone: '01012121212' });
      const proc = (await repos.procedures.list()).find((x) => x.name === 'كشف');
      const plan = await treatment.ensureActivePlan(p.id);
      const [ti] = await treatment.addItems(plan.id, { procedure: proc, unitPrice: 30000 });
      await treatment.setItemStatus(ti.id, 'done');

      // Before invoicing: the day's card shows a new charge waiting for an invoice.
      let day = await billing.dayBilling(todayISO());
      assert.equal(day.uninvoiced.length, 1);
      assert.equal(day.uninvoiced[0].value, 30000);
      assert.equal(day.due, 1);

      const { invoice } = await billing.createInvoice({ patientId: p.id, itemIds: [ti.id], payNow: { amount: 10000, method: 'cash' } });
      day = await billing.dayBilling(todayISO());
      assert.equal(day.uninvoiced.length, 0, 'invoiced items leave the "new charge" list');
      assert.equal(day.invoices[0].remaining, 20000);
      assert.equal(day.due, 1, 'partly paid invoice still needs collecting');

      // Another non-admin user (B) may not void, re-plan or edit/delete the patient.
      as('user-b');
      const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };
      assert.ok(await fails(() => billing.voidInvoice(invoice.id, 'خطأ')), 'B cannot void A\'s invoice');
      assert.ok(await fails(() => billing.setInstallments(invoice.id, [{ dueDate: '2030-01-01', amount: 20000 }])), 'B cannot edit A\'s invoice');
      const pay = (await repos.payments.findBy('invoiceId', invoice.id))[0];
      assert.ok(await fails(() => billing.voidPayment(pay.id, 'خطأ')), 'B cannot void A\'s receipt');
      assert.ok(await fails(() => patients.updatePatient(p.id, { name: 'تغيير' })), 'B cannot edit a patient with invoices');
      assert.ok(await fails(() => patients.deletePatient(p.id)), 'B cannot delete a patient with invoices');
      assert.equal(await patients.canChangePatient(await patients.getPatient(p.id)), false);
      // A patient without invoices stays editable by anyone with the permission.
      const other = await patients.createPatient({ name: 'بدون فواتير' });
      as('user-c');
      await patients.updatePatient(other.id, { name: 'بدون فواتير (معدّل)' });

      // The creator (A) and the Admin may.
      as('user-a');
      await patients.updatePatient(p.id, { name: 'مريض فواتير (معدّل)' });
      as('admin-1', 'admin');
      await billing.voidPayment(pay.id, 'إيصال مكرر');
      await billing.voidInvoice(invoice.id, 'خطأ في البنود');
      assert.equal((await repos.invoices.get(invoice.id)).status, 'void');

      // Dashboard cards: hidden by the Admin → not shown; no list → every permitted card.
      as('user-a');
      assert.equal(cardVisible('invoices', { dashboardCards: null }), true);
      assert.equal(cardVisible('invoices', { dashboardCards: ['appointments'] }), false);
      assert.equal(cardVisible('appointments', { dashboardCards: ['appointments'] }), true);
      setSession({ user: { id: 'n', roleId: 'nurse' }, role: { id: 'nurse' }, permissions: { appointments: { view: true } } });
      assert.equal(cardVisible('collections', null), false, 'no billing permission → no money cards');
    } finally {
      repoHooks.actor = savedActor;
      if (saved) setSession(saved); else clearSession();
      adapter.close();
      await deleteDatabase(name);
    }
  });
test('treatment is charged from the moment it starts', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { loadSettings } = await import('../js/data/settings.js');
    const billing = await import('../js/services/billing.js');
    const patients = await import('../js/services/patients.js');
    const treatment = await import('../js/services/treatment.js');
    const { todayISO } = await import('../js/core/format.js');
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    try {
      await loadSettings();
      const p = await patients.createPatient({ name: 'مريض جاري', phone: '01013131313' });
      const proc = (await repos.procedures.list()).find((x) => x.name === 'كشف');
      const plan = await treatment.ensureActivePlan(p.id);
      const [ti] = await treatment.addItems(plan.id, { procedure: proc, unitPrice: 25000 });
      assert.equal((await billing.uninvoicedItems(p.id)).length, 0, 'planned work is not charged');

      await treatment.setItemStatus(ti.id, 'in_progress');
      assert.equal((await billing.uninvoicedItems(p.id)).length, 1, 'started work is charged');
      const day = await billing.dayBilling(todayISO());
      assert.equal(day.uninvoiced.length, 1);
      assert.equal(day.uninvoiced[0].value, 25000);

      await billing.createInvoice({ patientId: p.id, itemIds: [ti.id] });
      const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };
      assert.ok(await fails(() => treatment.setItemStatus(ti.id, 'planned')), 'invoiced work cannot go back to planned');
      assert.ok(await fails(() => treatment.updateItem(ti.id, { unitPrice: 1 })), 'invoiced price is locked');
      await treatment.setItemStatus(ti.id, 'done');
      assert.equal((await repos.treatmentItems.get(ti.id)).status, 'done', 'invoiced work can still be finished');

      // Booked today: older invoices come along — owing ones, or the latest when all are paid.
      const today = todayISO();
      const old = (patientId, number, date, total) => repos.invoices.create({ patientId, patientName: 'قديم', number, date, status: 'open', lines: [{ description: 'كشف', qty: 1, unitPrice: total, discount: 0, total }] });
      const paidUp = await patients.createPatient({ name: 'مسدد', phone: '01014141414' });
      const owes = await patients.createPatient({ name: 'عليه باقي', phone: '01015151515' });
      const notBooked = await patients.createPatient({ name: 'بدون موعد', phone: '01016161616' });
      const paidOld = await old(paidUp.id, 901, '2025-01-01', 10000);
      const paidNew = await old(paidUp.id, 902, '2025-03-01', 20000);
      for (const inv of [paidOld, paidNew]) await repos.payments.create({ patientId: paidUp.id, invoiceId: inv.id, amount: inv.lines[0].total, method: 'cash', date: inv.date, at: `${inv.date}T10:00:00.000Z` });
      const owing = await old(owes.id, 903, '2025-02-01', 15000);
      await old(notBooked.id, 904, '2025-02-01', 5000);
      for (const [pt, status] of [[paidUp, 'booked'], [owes, 'done'], [notBooked, 'cancelled']]) {
        await repos.appointments.create({ patientId: pt.id, patientName: pt.name, date: today, startMin: 600, duration: 30, status });
      }
      const shown = await billing.dayBilling(today);
      const ids = shown.invoices.map((i) => i.invoice.id);
      assert.ok(ids.includes(paidNew.id) && !ids.includes(paidOld.id), 'paid-up patient: only the latest invoice');
      assert.equal(shown.invoices.find((i) => i.invoice.id === paidNew.id).status, 'paid');
      assert.equal(shown.invoices[0].invoice.id, owing.id, 'owing invoices come first');
      assert.ok(!shown.invoices.some((i) => i.invoice.number === 904), 'cancelled appointment brings nothing');

      // Treatment started on an earlier visit and never billed: shown when the patient is booked that day.
      const earlier = (patientId) => repos.treatmentItems.create({ patientId, procedureName: 'حشو عصب', unitPrice: 40000, qty: 1, status: 'in_progress', statusHistory: [{ status: 'in_progress', at: '2025-05-01T10:00:00.000Z' }] });
      const e1 = await earlier(owes.id);
      await earlier(notBooked.id);
      const withEarlier = await billing.dayBilling(today);
      assert.deepEqual(withEarlier.uninvoiced.map((g) => g.patientId), [owes.id], 'booked today → earlier unbilled work comes along; not booked → no');
      assert.equal(withEarlier.uninvoiced[0].value, 40000);
      assert.equal((await billing.dayBilling('2025-04-30')).uninvoiced.length, 0, 'not on a day before it started');
      assert.equal(withEarlier.uninvoiced[0].owed, 40000, 'nothing paid in advance → the whole value');

      // Money paid in advance comes off what is shown as left to collect.
      const adv = await repos.payments.create({ patientId: owes.id, amount: 10000, method: 'cash', date: today, at: `${today}T09:00:00.000Z` });
      const afterAdvance = (await billing.dayBilling(today)).uninvoiced[0];
      assert.equal(afterAdvance.value, 40000);
      assert.equal(afterAdvance.advance, 10000);
      assert.equal(afterAdvance.owed, 30000, 'left to collect = value − advance');
      await repos.payments.update(adv.id, { amount: 50000 });
      const prepaid = await billing.dayBilling(today);
      assert.equal(prepaid.uninvoiced[0].owed, 0, 'paid in full in advance → nothing to collect');
      assert.ok(!prepaid.due || prepaid.due === prepaid.invoices.filter((i) => i.remaining > 0).length, 'a prepaid row is not counted as due');
      await repos.payments.update(adv.id, { voided: true });

      // The card's account panel: required = invoices + unbilled work; remaining after payments.
      const acc = await billing.visitAccount(owes.id, []);
      assert.deepEqual(acc.items.map((i) => i.id), [e1.id], 'in-progress / unbilled work is listed');
      assert.equal(acc.required, 15000 + 40000);
      assert.equal(acc.paid, 0);
      assert.equal(acc.remaining, 55000);
      assert.equal(acc.unbilled, 40000);
      assert.equal(acc.owedOnInvoices, 15000);
      const paidAcc = await billing.visitAccount(paidUp.id, []);
      assert.equal(paidAcc.remaining, 0, 'paid up');
    } finally {
      adapter.close();
      await deleteDatabase(name);
    }
  });
});
