import { describe, test, assert } from './runner.js';
import { openBatches, maxRedeemPoints, pointsFor, plusMonths } from '../js/services/loyalty.js';
import { DEFAULT_LOYALTY } from '../js/data/settings.js';

const cfg = { ...DEFAULT_LOYALTY, enabled: true };
const entry = (id, points, at, extra = {}) => ({ id, points, at: `${at}T10:00:00.000Z`, kind: points > 0 ? 'earn' : 'redeem', ...extra });

describe('loyalty points: rules', () => {
  test('1 point per 10 EGP paid, rounded down', () => {
    assert.equal(pointsFor(200000, cfg), 200);
    assert.equal(pointsFor(9999, cfg), 9);
    assert.equal(plusMonths('2026-01-31', 1).slice(0, 7), '2026-03', 'month overflow handled by the date');
  });
  test('uses take the oldest batch first; an expiry takes only its own batch', () => {
    const batches = openBatches([
      entry('a', 100, '2026-01-01', { expiresAt: '2027-01-01' }),
      entry('b', 100, '2026-02-01', { expiresAt: '2027-02-01' }),
      entry('r', -150, '2026-03-01'),
    ]);
    assert.deepEqual(batches.map((b) => [b.id, b.left]), [['b', 50]]);
    const again = openBatches([
      entry('a', 100, '2026-01-01', { expiresAt: '2026-06-01' }),
      entry('b', 100, '2026-02-01', { expiresAt: '2027-02-01' }),
      { id: 'exp-a', kind: 'expire', points: -100, lotId: 'a', at: '2026-06-01T00:00:00.000Z' },
      { id: 'exp-a2', kind: 'expire', points: -100, lotId: 'a', at: '2026-06-01T00:00:00.000Z' },
    ]);
    assert.deepEqual(again.map((b) => [b.id, b.left]), [['b', 100]], 'a second expiry of the same batch takes nothing more');
    const late = openBatches([
      entry('a', 100, '2026-01-01', { expiresAt: '2026-03-01' }),
      entry('b', 100, '2026-02-01', { expiresAt: '2027-02-01' }),
      entry('r', -50, '2026-04-01'),
    ]);
    assert.deepEqual(late.map((x) => [x.id, x.left]), [['a', 100], ['b', 50]], 'a use never takes points that had already expired');
  });
  test('at most 20% of the invoice, at most what is unpaid, at least 100 points', () => {
    assert.equal(maxRedeemPoints({ base: 100000, remaining: 100000, available: 1000 }, cfg), 400, '20% of 1,000 EGP = 200 EGP = 400 points');
    assert.equal(maxRedeemPoints({ base: 100000, remaining: 100000, available: 250 }, cfg), 250);
    assert.equal(maxRedeemPoints({ base: 100000, remaining: 3000, available: 1000 }, cfg), 0, 'only 30 EGP unpaid = 60 points: below the minimum');
    assert.equal(maxRedeemPoints({ base: 100000, already: 15000, remaining: 100000, available: 1000 }, cfg), 100, 'what is already used on it counts');
    assert.equal(maxRedeemPoints({ base: 100000, remaining: 100000, available: 99 }, cfg), 0);
  });
});

describe('loyalty points with billing (temporary database)', () => {
  test('earn, use on an invoice, give back on voids, expire, referral once', async () => {
    const { initData, repos } = await import('../js/data/index.js');
    const { deleteDatabase } = await import('../js/data/idb.js');
    const { loadSettings, updateSettings } = await import('../js/data/settings.js');
    const billing = await import('../js/services/billing.js');
    const loyalty = await import('../js/services/loyalty.js');
    const name = `ganah-test-${crypto.randomUUID()}`;
    const adapter = await initData({ name });
    try {
      await loadSettings();
      await updateSettings('loyalty', { enabled: true });
      const a = await repos.patients.create({ name: 'مريضة النقاط', fileNo: 'G-1', searchText: '' });
      const line = (amount) => [{ description: 'علاج', amount }];

      const { payment } = await billing.createInvoice({ patientId: a.id, extraLines: line(200000), payNow: { amount: 200000, method: 'cash' } });
      let pts = await loyalty.pointsOf(a.id);
      assert.equal(pts.points, 200, '2,000 EGP paid = 200 points');
      assert.equal(pts.value, 10000, '= 100 EGP');

      const { invoice } = await billing.createInvoice({ patientId: a.id, extraLines: line(100000), usePoints: true });
      const st = billing.invoiceState(invoice, []);
      assert.equal(st.points, 10000, '200 points = 100 EGP off (under the 20% cap of 200 EGP)');
      assert.equal(st.total, 90000);
      assert.equal((await loyalty.pointsOf(a.id)).points, 0);

      await billing.voidInvoice(invoice.id, 'خطأ');
      assert.equal((await loyalty.pointsOf(a.id)).points, 200, 'a voided invoice gives the points back');
      await billing.voidPayment(payment.id, 'خطأ');
      assert.equal((await loyalty.pointsOf(a.id)).points, 0, 'a voided receipt takes back what it earned');

      // expiry: a batch past its date is written off once
      await repos.loyalty.create({ id: 'old', kind: 'adjust', patientId: a.id, points: 80, at: '2025-01-01T10:00:00.000Z', expiresAt: '2025-06-01' });
      assert.equal(await loyalty.expireDue(), 1);
      assert.equal(await loyalty.expireDue(), 0, 'not twice');
      assert.equal((await loyalty.pointsOf(a.id)).points, 0);

      // referral: after the new patient has paid 300 EGP in total, once
      const b = await repos.patients.create({ name: 'مريض جديد', fileNo: 'G-2', searchText: '', referredBy: a.id });
      await billing.recordPayment({ patientId: b.id, amount: 20000, method: 'cash' });
      assert.equal((await loyalty.pointsOf(a.id)).points, 0, 'not yet: 200 EGP paid');
      await billing.recordPayment({ patientId: b.id, amount: 15000, method: 'cash' });
      assert.equal((await loyalty.pointsOf(a.id)).points, 200, 'the referrer gets 200');
      assert.equal((await loyalty.pointsOf(b.id)).points, 35 + 50, 'the new patient: 35 for paying + 50 welcome');
      await billing.recordPayment({ patientId: b.id, amount: 10000, method: 'cash' });
      assert.equal((await loyalty.pointsOf(a.id)).points, 200, 'only once');

      // patient balances include the points discount
      const { invoice: inv2 } = await billing.createInvoice({ patientId: a.id, extraLines: line(100000), usePoints: true });
      assert.equal((await billing.patientAccount(a.id)).billed, 200000 + (100000 - 10000), 'first invoice + the new one after 100 EGP in points');
      assert.equal((await billing.redeemPoints(inv2.id).catch(() => 0)), 0, 'nothing left to use');

      await updateSettings('loyalty', { enabled: false });
      const c = await repos.patients.create({ name: 'بدون برنامج', fileNo: 'G-3', searchText: '' });
      await billing.recordPayment({ patientId: c.id, amount: 50000, method: 'cash' });
      assert.equal((await loyalty.pointsOf(c.id)).points, 0, 'program off: no points');
    } finally {
      await updateSettings('loyalty', { ...DEFAULT_LOYALTY });
      adapter.close();
      await deleteDatabase(name);
    }
  });
});
