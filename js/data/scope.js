/**
 * Doctors who work with their own patients only (user.patientScope === 'own', set by the
 * Admin). Every read through the repositories hides other doctors' patients and everything
 * linked to them, and the clinic's own money (expenses), so every screen, total and report
 * follows without changes. The Admin and everyone else see all patients.
 *
 * The clinic's data is still on the device (offline-first, one clinic account): like the
 * other permissions this limits what the app shows, not what the browser stores.
 */
import { repoHooks } from './repository.js';
import { getSession } from '../core/session.js';
import { onEvent } from '../core/bus.js';
import { ADMIN_ROLE_ID } from '../core/permissions.js';

/** Stores whose records belong to a patient (record.patientId). */
const LINKED = new Set(['appointments', 'treatmentPlans', 'treatmentItems', 'toothEvents', 'invoices', 'payments',
  'followUps', 'prescriptions', 'labCases', 'media', 'cases', 'caseVisits', 'loyalty']);
/** The clinic's own money: never shown to a doctor limited to their patients. */
const CLINIC_MONEY = new Set(['expenses', 'recurringExpenses']);

let me = null;          // the signed-in doctor when limited to their own patients, else null
let mine = new Set();   // their patients' ids
let ready = Promise.resolve();
let adapter = null;

/** Does the signed-in user see only their own patients? */
export const ownPatientsOnly = () => me !== null;

/** Is this user record limited to their own patients? */
export const limitedToOwn = (user) => !!user && user.roleId !== ADMIN_ROLE_ID && user.patientScope === 'own';

function refresh() {
  const user = getSession()?.user;
  me = limitedToOwn(user) ? user.id : null;
  ready = (async () => {
    mine = me ? new Set((await adapter.list('patients')).filter((p) => p.doctorId === me).map((p) => p.id)) : new Set();
  })();
}

/** Wires the filter into the repositories (once, at start-up, before the session is restored). */
export function installPatientScope(storageAdapter) {
  adapter = storageAdapter;
  repoHooks.ready = () => ready;
  repoHooks.visible = (store, rec) => {
    if (me === null) return true;
    if (store === 'patients') return rec.doctorId === me;
    if (LINKED.has(store)) return mine.has(rec.patientId);
    return !CLINIC_MONEY.has(store);
  };
  repoHooks.filtering = () => me !== null;
  // A patient they add (or that is moved to them) is theirs at once, before anything reloads.
  repoHooks.written = (store, after) => {
    if (me === null || store !== 'patients' || !after) return;
    if (after.doctorId === me) mine.add(after.id); else mine.delete(after.id);
  };
  onEvent('auth:changed', refresh);
  onEvent('data:changed', ({ store, id }) => { if (me !== null && store === 'patients' && !id) refresh(); }); // synced from another device
  refresh();
}

/**
 * Other patients' bookings in a date range as anonymous «محجوز» blocks, so a doctor limited
 * to their own patients never double-books a chair or a time. Empty for everyone else.
 */
export async function otherBookings(fromDay, toDay) {
  if (me === null) return [];
  await ready;
  const rows = await adapter.list('appointments', { index: 'date', range: { gte: fromDay, lte: toDay } });
  return rows
    .filter((a) => !a.deletedAt && !mine.has(a.patientId) && a.status !== 'cancelled' && a.status !== 'no_show')
    .map((a) => ({ id: `busy-${a.id}`, busy: true, date: a.date, startMin: a.startMin, duration: a.duration, chairId: a.chairId, doctorId: a.doctorId, status: 'booked', patientId: null, patientName: '', procedureNames: [] }));
}
