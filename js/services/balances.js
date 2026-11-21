/**
 * Each patient's money status, for the mark next to their name: what they owe = invoices not
 * yet paid + treatment already started without an invoice − money paid in advance.
 * Worked out for every patient in one pass and kept until invoices, payments or treatment
 * change, so lists of hundreds of patients stay fast.
 */
import { repos } from '../data/index.js';
import { onEvent } from '../core/bus.js';
import { invoiceTotals, isBillable } from './billing.js';
import { itemMath } from './treatment.js';

/** @type {Map<string, number>|null} patientId → owed (piasters; ≤ 0 = clear) */
let owedBy = null;
let loading = null;

const reset = () => { owedBy = null; loading = null; };
onEvent('data:changed', ({ store }) => { if (['invoices', 'payments', 'treatmentItems'].includes(store)) reset(); });
onEvent('auth:changed', reset); // another user may see other patients

/** Loads (or reuses) everyone's balance. Call before drawing marks. */
export function loadBalances() {
  loading ??= (async () => {
    const [invoices, payments, items] = await Promise.all([repos.invoices.list(), repos.payments.list(), repos.treatmentItems.list()]);
    const owed = new Map();
    const add = (id, v) => owed.set(id, (owed.get(id) ?? 0) + v);
    for (const i of invoices) if (i.status !== 'void') add(i.patientId, invoiceTotals(i).total);
    for (const p of payments) if (!p.voided) add(p.patientId, -p.amount);
    for (const it of items) if (isBillable(it)) add(it.patientId, itemMath(it).total);
    owedBy = owed;
    return owed;
  })();
  return loading;
}

/** What the patient owes (piasters), or undefined when nothing was ever charged or paid. */
export const balanceOf = (patientId) => owedBy?.get(patientId);
