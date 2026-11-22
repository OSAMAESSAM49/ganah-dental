/**
 * Loyalty points («برنامج الولاء»): a ledger of movements per patient.
 *   earn     on every payment (1 point per settings.earnEvery paid)
 *   redeem   used as a discount on an invoice (billing.js applies the discount)
 *   referral / welcome   when a referred patient's first payments reach the minimum
 *   adjust   by the Admin, with a reason
 *   expire   points not used before their date
 *   reverse  a voided receipt takes back what it earned
 *   restore  a voided invoice gives back the points used on it
 * Each positive movement is a batch with its own expiry; uses and expiries take from the
 * oldest batch first. Movements that must happen once (earn per payment, expiry per batch,
 * a referral) have fixed ids, so two devices doing the same thing offline sync to one record.
 */
import { repos } from '../data/index.js';
import { getSettings } from '../data/settings.js';
import { todayISO, toISODate } from '../core/format.js';
import { currentUser } from '../core/session.js';

export const LOYALTY_KINDS = {
  earn: 'نقاط على دفعة',
  redeem: 'خصم على فاتورة',
  referral: 'دعوة مريض جديد',
  welcome: 'هدية ترحيب',
  adjust: 'تعديل يدوي',
  expire: 'انتهت صلاحيتها',
  reverse: 'إلغاء إيصال',
  restore: 'إرجاع من فاتورة ملغاة',
};

export class LoyaltyError extends Error {
  constructor(message) { super(message); this.name = 'LoyaltyError'; }
}

export const loyaltySettings = () => getSettings('loyalty');
export const loyaltyOn = () => !!loyaltySettings()?.enabled;

/** 'YYYY-MM-DD' n months later. */
export function plusMonths(iso, n) {
  const d = new Date(`${iso}T00:00:00`);
  d.setMonth(d.getMonth() + n);
  return toISODate(d);
}

/** Points earned for a payment (piasters). */
export const pointsFor = (amount, cfg = loyaltySettings()) => Math.max(0, Math.floor(amount / cfg.earnEvery));

/** Batches still holding points after every use, in time order. Pure; exported for tests. */
export function openBatches(entries) {
  const sorted = [...entries].sort((a, b) => a.at.localeCompare(b.at) || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  const batches = [];
  for (const e of sorted) {
    if (e.points > 0) { batches.push({ id: e.id, left: e.points, expiresAt: e.expiresAt || '9999-12-31', kind: e.kind }); continue; }
    let need = -e.points;
    const own = e.lotId ? batches.filter((b) => b.id === e.lotId) : [];
    // An expiry takes only from its own batch; other uses fall back to the oldest batches
    // that were still valid on the day of the use.
    const day = e.at.slice(0, 10);
    const rest = e.kind === 'expire' ? [] : batches.filter((b) => b.id !== e.lotId && b.expiresAt > day).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    for (const b of [...own, ...rest]) {
      if (need <= 0) break;
      const take = Math.min(need, b.left);
      b.left -= take;
      need -= take;
    }
  }
  return batches.filter((b) => b.left > 0);
}

/**
 * A patient's points: what can be used now, its value, the next expiry and the movements.
 * @returns {Promise<{ points: number, value: number, nextExpiry: string|null, nextExpiryPoints: number, entries: object[] }>}
 */
export async function pointsOf(patientId, today = todayISO()) {
  const entries = await repos.loyalty.findBy('patientId', patientId);
  const live = openBatches(entries).filter((b) => b.expiresAt > today).sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  const points = live.reduce((n, b) => n + b.left, 0);
  const nextExpiry = live[0]?.expiresAt ?? null;
  return {
    points,
    value: points * loyaltySettings().pointValue,
    nextExpiry: nextExpiry && nextExpiry !== '9999-12-31' ? nextExpiry : null,
    nextExpiryPoints: live.filter((b) => b.expiresAt === nextExpiry).reduce((n, b) => n + b.left, 0),
    entries: entries.sort((a, b) => b.at.localeCompare(a.at) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
  };
}

/** Everyone's usable points (for the patient badge in lists). */
export async function allPoints(today = todayISO()) {
  const byPatient = new Map();
  for (const e of await repos.loyalty.list()) (byPatient.get(e.patientId) ?? byPatient.set(e.patientId, []).get(e.patientId)).push(e);
  const out = new Map();
  for (const [id, entries] of byPatient) {
    const n = openBatches(entries).filter((b) => b.expiresAt > today).reduce((s, b) => s + b.left, 0);
    if (n > 0) out.set(id, n);
  }
  return out;
}

/**
 * How many points can go on an invoice: the patient's balance, at most maxPercent of the
 * invoice (after its own discount, minus points already used on it) and at most what is
 * still unpaid. 0 when below the minimum.
 * @param {{ base: number, already: number, remaining: number, available: number }} o money in piasters
 */
export function maxRedeemPoints({ base, already = 0, remaining, available }, cfg = loyaltySettings()) {
  const capMoney = Math.max(0, Math.min(Math.floor((base * cfg.maxPercent) / 100) - already, remaining));
  const n = Math.min(available, Math.floor(capMoney / cfg.pointValue));
  return n >= cfg.minRedeem ? n : 0;
}

async function add(entry) {
  const me = currentUser();
  return repos.loyalty.create({ note: '', invoiceId: null, paymentId: null, lotId: null, refPatientId: null, expiresAt: null, at: new Date().toISOString(), userName: me?.displayName ?? null, ...entry });
}

/** Points for a payment (once per payment). */
export async function earnForPayment(payment) {
  const cfg = loyaltySettings();
  if (!cfg.enabled || payment.voided) return null;
  const points = pointsFor(payment.amount, cfg);
  if (!points || await repos.loyalty.get(`earn-${payment.id}`)) return null;
  return add({ id: `earn-${payment.id}`, kind: 'earn', patientId: payment.patientId, points, paymentId: payment.id, expiresAt: plusMonths(payment.date || todayISO(), cfg.expiryMonths) });
}

/** A voided receipt takes back what it earned (as far as the patient still has points). */
export async function reverseForPayment(payment) {
  const earned = await repos.loyalty.get(`earn-${payment.id}`);
  if (!earned || await repos.loyalty.get(`rev-${payment.id}`)) return null;
  const { points } = await pointsOf(payment.patientId);
  const take = Math.min(earned.points, points);
  if (!take) return null;
  return add({ id: `rev-${payment.id}`, kind: 'reverse', patientId: payment.patientId, points: -take, paymentId: payment.id, lotId: earned.id });
}

/** Records points used on an invoice (billing.js applies the discount). */
export const recordRedeem = (patientId, invoiceId, points) => add({ kind: 'redeem', patientId, points: -points, invoiceId });

/** A voided invoice gives back the points used on it. */
export async function restoreForInvoice(invoice) {
  if (!(invoice.pointsUsed > 0) || await repos.loyalty.get(`restore-${invoice.id}`)) return null;
  return add({ id: `restore-${invoice.id}`, kind: 'restore', patientId: invoice.patientId, points: invoice.pointsUsed, invoiceId: invoice.id, expiresAt: plusMonths(todayISO(), loyaltySettings().expiryMonths) });
}

/**
 * Referral: once a referred patient has paid the minimum, the referrer and the new patient
 * get their bonus (once ever). @param {string} patientId the one who just paid
 */
export async function referralCheck(patientId) {
  const cfg = loyaltySettings();
  if (!cfg.enabled) return null;
  const patient = await repos.patients.get(patientId);
  if (!patient?.referredBy || await repos.loyalty.get(`ref-${patientId}`)) return null;
  const referrer = await repos.patients.get(patient.referredBy);
  if (!referrer) return null;
  const paid = (await repos.payments.findBy('patientId', patientId)).filter((p) => !p.voided).reduce((n, p) => n + p.amount, 0);
  if (paid < cfg.referralMinPayment) return null;
  const expiresAt = plusMonths(todayISO(), cfg.expiryMonths);
  const bonus = await add({ id: `ref-${patientId}`, kind: 'referral', patientId: referrer.id, points: cfg.referrerBonus, refPatientId: patientId, note: patient.name, expiresAt });
  if (cfg.referredBonus > 0) await add({ id: `refw-${patientId}`, kind: 'welcome', patientId, points: cfg.referredBonus, refPatientId: referrer.id, note: referrer.name, expiresAt });
  return bonus;
}

/** Admin: add or take points with a reason. */
export async function adjustPoints(patientId, points, reason) {
  const n = Math.trunc(Number(points));
  if (!n) throw new LoyaltyError('اكتب عدد النقاط');
  if (!String(reason ?? '').trim()) throw new LoyaltyError('اكتب السبب');
  if (n < 0 && (await pointsOf(patientId)).points < -n) throw new LoyaltyError('رصيد المريض أقل من ذلك');
  return add({ kind: 'adjust', patientId, points: n, note: String(reason).trim(), expiresAt: n > 0 ? plusMonths(todayISO(), loyaltySettings().expiryMonths) : null });
}

/** Writes expiry movements for batches past their date (run when the app opens). */
export async function expireDue(today = todayISO()) {
  const byPatient = new Map();
  for (const e of await repos.loyalty.list()) (byPatient.get(e.patientId) ?? byPatient.set(e.patientId, []).get(e.patientId)).push(e);
  let n = 0;
  for (const [patientId, entries] of byPatient) {
    for (const b of openBatches(entries).filter((x) => x.expiresAt <= today)) {
      if (await repos.loyalty.get(`exp-${b.id}`)) continue;
      await add({ id: `exp-${b.id}`, kind: 'expire', patientId, points: -b.left, lotId: b.id, at: `${b.expiresAt}T00:00:00.000Z` });
      n++;
    }
  }
  return n;
}

/** Patients whose points (some of them) expire within `days`, soonest first. */
export async function expiringSoon(days = 30, today = todayISO()) {
  const until = toISODate(new Date(new Date(`${today}T00:00:00`).getTime() + days * 86_400_000));
  const byPatient = new Map();
  for (const e of await repos.loyalty.list()) (byPatient.get(e.patientId) ?? byPatient.set(e.patientId, []).get(e.patientId)).push(e);
  const out = [];
  for (const [patientId, entries] of byPatient) {
    const soon = openBatches(entries).filter((b) => b.expiresAt > today && b.expiresAt <= until);
    if (!soon.length) continue;
    out.push({ patientId, points: soon.reduce((s, b) => s + b.left, 0), expiresAt: soon.map((b) => b.expiresAt).sort()[0] });
  }
  return out.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
}

/**
 * The program over a period: points given and used (and their value), what expired, what
 * patients still hold (the clinic's promised discounts), who is about to lose points and
 * who brought the most new patients.
 */
export async function loyaltyReport(from, to, today = todayISO()) {
  const cfg = loyaltySettings();
  const [entries, patients] = await Promise.all([repos.loyalty.list(), repos.patients.list({ includeDeleted: true })]);
  const byId = new Map(patients.map((p) => [p.id, p]));
  const day = (e) => toISODate(new Date(e.at));
  const inRange = entries.filter((e) => day(e) >= from && day(e) <= to);
  const total = (pred) => inRange.filter(pred).reduce((n, e) => n + e.points, 0);
  const earned = total((e) => e.kind === 'earn');
  const bonus = total((e) => e.kind === 'referral' || e.kind === 'welcome' || (e.kind === 'adjust' && e.points > 0));
  const used = -total((e) => e.kind === 'redeem') - total((e) => e.kind === 'restore') || 0; // || 0: never «-0»
  const expired = -total((e) => e.kind === 'expire') || 0;
  const held = [...(await allPoints(today)).values()].reduce((n, v) => n + v, 0);
  const refs = new Map();
  for (const e of inRange.filter((x) => x.kind === 'referral')) {
    const r = refs.get(e.patientId) ?? { patientId: e.patientId, name: byId.get(e.patientId)?.name ?? '', count: 0, points: 0 };
    r.count++; r.points += e.points;
    refs.set(e.patientId, r);
  }
  const soon = (await expiringSoon(30, today)).map((x) => ({ ...x, name: byId.get(x.patientId)?.name ?? '', phone: byId.get(x.patientId)?.phone ?? '', value: x.points * cfg.pointValue }));
  return {
    earned, bonus, used, expired, held,
    value: { earned: earned * cfg.pointValue, bonus: bonus * cfg.pointValue, used: used * cfg.pointValue, expired: expired * cfg.pointValue, held: held * cfg.pointValue },
    referrals: [...refs.values()].sort((a, b) => b.count - a.count || b.points - a.points),
    expiring: soon,
  };
}
