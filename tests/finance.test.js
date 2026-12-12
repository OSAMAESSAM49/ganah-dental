import { describe, test, assert } from './runner.js';
import { DEFAULT_ROLES, rolePermissions, effectivePermissions, diffOverrides, fullMatrix } from '../js/core/permissions.js';
import { cardVisible } from '../js/core/dashboard-cards.js';
import { getSession, setSession, clearSession } from '../js/core/session.js';

const role = (id) => DEFAULT_ROLES.find((r) => r.id === id);

describe('money figures: today only or any period', () => {
  test('new clinics: the nurse sees today only; doctor and reception see any period', () => {
    const p = (id) => effectivePermissions(role(id), null);
    assert.ok(p('nurse').finance.view && !p('nurse').financeHistory.view);
    assert.ok(p('doctor').finance.view && p('doctor').financeHistory.view);
    assert.ok(p('reception').finance.view && p('reception').financeHistory.view);
  });
  test('roles saved before the new rows keep what they could see', () => {
    const old = (id, billing) => ({ id, permissions: { billing: { view: billing } } });
    assert.deepEqual([rolePermissions(old('x', true)).finance.view, rolePermissions(old('x', true)).financeHistory.view], [true, true], 'billing viewers: as before');
    assert.deepEqual([rolePermissions(old('x', false)).finance.view, rolePermissions(old('x', false)).financeHistory.view], [false, false]);
    assert.deepEqual([rolePermissions(old('nurse', false)).finance.view, rolePermissions(old('nurse', false)).financeHistory.view], [true, false], 'nurse: today only');
    const saved = { id: 'x', permissions: { billing: { view: true }, finance: { view: true }, financeHistory: { view: false } } };
    assert.equal(rolePermissions(saved).financeHistory.view, false, 'a saved choice wins');
  });
  test('per-user: limiting one user to today only', () => {
    const r = role('reception');
    const want = effectivePermissions(r, null);
    want.financeHistory.view = false;
    const overrides = diffOverrides(r, want);
    assert.deepEqual(overrides, { financeHistory: { view: false } });
    assert.equal(effectivePermissions(r, { permOverrides: overrides }).financeHistory.view, false);
  });
  test('home cards: today\'s money needs «أرقام اليوم», the 12-month chart needs any period', () => {
    const saved = getSession();
    try {
      const perms = fullMatrix();
      perms.financeHistory.view = false;
      perms.billing.view = false;
      setSession({ user: { id: 'u', roleId: 'nurse' }, role: { id: 'nurse' }, permissions: perms });
      assert.ok(cardVisible('net', null) && cardVisible('collections', null) && cardVisible('invoices', null));
      assert.ok(!cardVisible('trend', null));
      perms.finance.view = false;
      assert.ok(!cardVisible('net', null));
    } finally {
      if (saved) setSession(saved); else clearSession();
    }
  });
});

describe('payments by patient', () => {
  test('one row per patient: receipts, methods, total paid and what is still owed', async () => {
    const { payersSummary } = await import('../js/services/billing.js');
    const pays = [
      { patientId: 'a', patientName: 'أ', amount: 30000, method: 'cash', at: '2026-12-12T09:00:00Z' },
      { patientId: 'b', patientName: 'ب', amount: 50000, method: 'card', at: '2026-12-12T10:00:00Z' },
      { patientId: 'a', patientName: 'أ', amount: 40000, method: 'instapay', at: '2026-12-12T11:00:00Z' },
      { patientId: 'a', patientName: 'أ', amount: 99999, method: 'cash', at: '2026-12-12T12:00:00Z', voided: true },
    ];
    const owed = { a: 20000, b: -5000 };
    const rows = payersSummary(pays, (id) => owed[id]);
    assert.deepEqual(rows.map((r) => r.patientId), ['a', 'b'], 'biggest payer first');
    assert.equal(rows[0].paid, 70000, 'voided receipts are left out');
    assert.equal(rows[0].count, 2);
    assert.deepEqual(rows[0].methods, ['cash', 'instapay']);
    assert.equal(rows[0].owed, 20000);
    assert.equal(rows[1].owed, -5000, 'credit stays negative');
    assert.equal(payersSummary([{ patientId: 'c', patientName: 'ج', amount: 100, method: 'cash' }], () => undefined)[0].owed, 0);
  });
});
