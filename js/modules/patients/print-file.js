/**
 * Patient papers (A4 — «حفظ بصيغة PDF» in the print dialog gives the PDF):
 *   - the account statement (كشف حساب), for the whole account or a period, with the balance
 *     brought forward, every invoice and payment, and the balance after each;
 *   - the whole patient file: personal data, medical history, the dental chart, treatment,
 *     visits, prescriptions, follow-ups, labs, ortho / implant files and, for users who see
 *     money, the account. Printing the file is written to the activity log.
 * Papers are always Arabic.
 */
import { html, ico } from '../../core/dom.js';
import { formatMoney, formatDate, formatDateTime, digits, todayISO, parseDateInput } from '../../core/format.js';
import { can } from '../../core/permissions.js';
import { ROWS, sortTeeth, surfacesText } from '../../core/teeth.js';
import { toothConditions } from '../../core/chart-conditions.js';
import { openModal } from '../../components/modal.js';
import { toastError } from '../../components/toast.js';
import { printHTML } from '../../components/print.js';
import { printTable } from '../../components/export.js';
import { dateField, enhanceDateFields, dateRule } from '../../components/date-field.js';
import { odontogram } from '../../components/odontogram.js';
import { patientAccount } from '../../services/billing.js';
import { getChart } from '../../services/chart.js';
import { listCases, listVisits, CASE_TYPES, CASE_STATUS } from '../../services/cases.js';
import { loyaltyOn, pointsOf } from '../../services/loyalty.js';
import { collectArchive } from '../../services/patient-archive.js';
import { logEvent } from '../../services/audit.js';
import { patientSection } from '../settings/archive-export.js';
import { defaultDentition } from './tab-chart.js';
import { visitSummary } from './case-dialogs.js';
import { t, tr, inArabicAsync } from '../../core/i18n.js';

/* ---------- Statement ---------- */

/**
 * The ledger for a period: balance brought forward, the rows inside it with a running
 * balance, totals and the closing balance. Pure; exported for tests.
 * @param {Array<{ date: string, debit: number, credit: number }>} ledger in date order
 * @param {string} [from] 'YYYY-MM-DD' (empty = from the start) @param {string} [to] (empty = until today)
 */
export function statementFor(ledger, from = '', to = '') {
  let running = 0;
  for (const e of ledger) if (from && e.date < from) running += e.debit - e.credit;
  const opening = running;
  const rows = ledger.filter((e) => (!from || e.date >= from) && (!to || e.date <= to)).map((e) => {
    running += e.debit - e.credit;
    return { ...e, balance: running };
  });
  const debit = rows.reduce((n, e) => n + e.debit, 0);
  const credit = rows.reduce((n, e) => n + e.credit, 0);
  return { opening, rows, debit, credit, closing: opening + debit - credit };
}

const balanceText = (v) => (v > 0 ? tr`${formatMoney(v)} مستحق` : v < 0 ? tr`${formatMoney(-v)} رصيد مقدم` : formatMoney(0));

const STATEMENT_COLS = [
  { header: 'التاريخ', key: 'date', type: 'date' },
  { header: 'المستند', key: 'ref' },
  { header: 'البيان', key: 'description' },
  { header: 'مدين (فواتير)', key: 'debit', type: 'money' },
  { header: 'دائن (مدفوعات)', key: 'credit', type: 'money' },
  { header: 'الرصيد', key: 'balanceText', value: (r) => r.balanceText ?? balanceText(r.balance) },
];

function statementMarkup(patient, acc, from, to) {
  const s = statementFor(acc.ledger, from, to);
  const rows = [
    ...(from ? [{ date: from, ref: '', description: 'رصيد سابق', debit: null, credit: null, balanceText: balanceText(s.opening) }] : []),
    ...s.rows,
  ];
  return html`
    <div class="inv-meta">
      <span>المريض: <strong>${patient.name}</strong></span>
      <span>رقم الملف: <strong class="ltr">${digits(patient.fileNo)}</strong></span>
      ${patient.phone ? html`<span>الموبايل: <span class="ltr">${digits(patient.phone)}</span></span>` : ''}
      <span>الفترة: <strong>${from || to ? tr`من ${from ? formatDate(from) : 'البداية'} إلى ${formatDate(to || todayISO())}` : 'كل الحساب'}</strong></span>
    </div>
    ${rows.length ? printTable({ columns: STATEMENT_COLS, rows, totals: { date: undefined, ref: undefined, description: 'الإجمالي', debit: s.debit, credit: s.credit, balanceText: balanceText(s.closing) } }) : html`<p>لا توجد فواتير أو مدفوعات في هذه الفترة.</p>`}
    <table class="print-table" style="inline-size: 60%; margin-block-start: 4mm"><tbody>
      ${from ? html`<tr><th>رصيد أول الفترة</th><td>${balanceText(s.opening)}</td></tr>` : ''}
      <tr><th>فواتير الفترة</th><td class="num">${formatMoney(s.debit)}</td></tr>
      <tr><th>مدفوعات الفترة</th><td class="num">${formatMoney(s.credit)}</td></tr>
      <tr><th>الرصيد في نهاية الفترة</th><td><strong>${balanceText(s.closing)}</strong></td></tr>
    </tbody></table>
    <p style="font-size: 9pt; margin-block-start: 3mm">الفواتير الملغاة والإيصالات المُبطلة غير محسوبة. «مستحق» = على المريض، «رصيد مقدم» = للمريض عند العيادة.</p>`;
}

/** Prints the statement (A4). @param {object} patient @param {{ from?: string, to?: string }} [period] */
export const printStatement = (patient, period = {}) => inArabicAsync(async () => {
  const acc = await patientAccount(patient.id);
  printHTML(statementMarkup(patient, acc, period.from ?? '', period.to ?? ''), { size: 'a4', title: 'كشف حساب' });
});

/** Asks for the period (the whole account, or from / to) and prints the statement. */
export async function openStatementDialog(patient) {
  let mode = 'all';
  await openModal({
    title: tr`كشف حساب — ${patient.name}`, icon: 'printer',
    body: html`<form class="stack" novalidate>
      <div class="segmented" role="radiogroup" aria-label="الفترة">
        <label><input type="radio" name="period" value="all" checked><span>الحساب كله</span></label>
        <label><input type="radio" name="period" value="range"><span>فترة محددة</span></label>
      </div>
      <div class="form-grid" id="st-range" hidden>
        ${dateField({ name: 'from', label: 'من', value: `${todayISO().slice(0, 7)}-01` })}
        ${dateField({ name: 'to', label: 'إلى', value: todayISO() })}
      </div>
      <p class="muted text-sm">${ico('info', { size: 14 })} اختر «حفظ بصيغة PDF» في نافذة الطباعة لو عاوز ملف PDF.</p>
    </form>`,
    actions: [{ label: 'طباعة', value: 'print', variant: 'primary' }, { label: 'إلغاء', value: null }],
    onOpen(d) {
      const form = d.querySelector('form');
      enhanceDateFields(form);
      form.addEventListener('change', (e) => {
        const target = /** @type {HTMLInputElement} */ (e.target);
        if (target.name === 'period') { mode = target.value; /** @type {HTMLElement} */ (form.querySelector('#st-range')).hidden = mode !== 'range'; }
      });
    },
    async beforeClose(v, d) {
      if (v !== 'print') return true;
      let period = {};
      if (mode === 'range') {
        const val = (n) => /** @type {HTMLInputElement} */ (d.querySelector(`[name="${n}"]`)).value;
        const err = dateRule(val('from'), { required: true, label: 'من' }) || dateRule(val('to'), { required: true, label: 'إلى' });
        if (err) { toastError(t(err)); return false; }
        period = { from: parseDateInput(val('from')), to: parseDateInput(val('to')) };
        if (period.from > period.to) { toastError(t('تاريخ البداية بعد تاريخ النهاية')); return false; }
      }
      // let the window close before the print dialog opens
      setTimeout(() => printStatement(patient, period).catch((err) => toastError(err.message)), 50);
      return true;
    },
  });
}

/* ---------- The whole file ---------- */

/** «16: حشو (MO)، حشو عصب» for every tooth with something recorded. */
function chartLines(state) {
  const all = sortTeeth([...ROWS.adultUpper, ...ROWS.adultLower, ...ROWS.primaryUpper, ...ROWS.primaryLower]);
  return all.map((tooth) => {
    const conds = toothConditions(state, tooth);
    return conds.length ? { tooth, text: conds.map((c) => (c.surface && c.surfaces.length ? `${c.label} (${surfacesText(tooth, c.surfaces)})` : c.label)).join('، ') } : null;
  }).filter(Boolean);
}

async function casesMarkup(patientId) {
  const cases = await listCases(patientId);
  if (!cases.length) return '';
  const parts = [];
  for (const c of cases) {
    const visits = await listVisits(c.id);
    const imps = (c.implants ?? []).filter((i) => i.tooth);
    parts.push(html`
      <h3 class="print-sub">${CASE_TYPES[c.type].title} — ${CASE_STATUS[c.status]?.label ?? c.status} · من ${formatDate(c.startDate)}</h3>
      ${c.plan?.notes ? html`<p class="arch-med"><strong>الخطة:</strong> ${c.plan.notes}</p>` : ''}
      ${imps.length ? html`<p class="arch-med"><strong>الزرعات:</strong> ${imps.map((i) => [i.tooth, i.brand, i.diameter && i.length ? `${i.diameter}×${i.length}` : '', i.graft ? `جرافت ${i.graftType ?? ''}` : ''].filter(Boolean).join(' ')).join(' · ')}</p>` : ''}
      ${visits.length ? html`<table class="print-table"><thead><tr><th>الزيارة</th><th>التاريخ</th><th>التفاصيل</th></tr></thead><tbody>
        ${visits.map((v, i) => html`<tr><td>${digits(visits.length - i)}</td><td>${formatDate(v.date)}</td><td>${visitSummary(c, v).map((l) => html`<div>${l}</div>`)}</td></tr>`)}
      </tbody></table>` : ''}`);
  }
  return html`<h3 class="print-sub">التقويم والزراعة</h3>${parts}`;
}

/** Prints everything recorded about the patient (A4; «حفظ بصيغة PDF» gives the file). */
export const printPatientFile = (patient) => inArabicAsync(async () => {
  const money = can('billing');
  const [archive, chart, cases, acc, pts] = await Promise.all([
    collectArchive({ patientId: patient.id }),
    can('chart') ? getChart(patient.id) : null,
    can('treatment') ? casesMarkup(patient.id) : '',
    money ? patientAccount(patient.id) : null,
    money && loyaltyOn() ? pointsOf(patient.id) : null,
  ]);
  const p = archive.patients[0];
  if (!p) throw new Error('ملف المريض غير موجود');
  const teeth = chart ? chartLines(chart.state) : [];
  printHTML(html`
    <div class="pfile-print">
      ${patientSection(p, archive, { money })}
      ${chart ? html`
        <h3 class="print-sub">خريطة الأسنان</h3>
        <div class="pfile-print__chart">${odontogram({ dentition: defaultDentition(patient), state: chart.state, readonly: true })}</div>
        ${teeth.length ? html`<table class="print-table"><thead><tr><th>السن</th><th>الحالة</th></tr></thead><tbody>${teeth.map((x) => html`<tr><td class="ltr">${x.tooth}</td><td>${x.text}</td></tr>`)}</tbody></table>` : html`<p class="arch-med">لا توجد حالات مسجّلة على الأسنان.</p>`}` : ''}
      ${cases}
      ${pts ? html`<p class="arch-med"><strong>نقاط الولاء:</strong> ${digits(pts.points)} نقطة = ${formatMoney(pts.value)}</p>` : ''}
      ${acc ? html`<h3 class="print-sub">كشف الحساب</h3>${statementMarkup(patient, acc, '', '')}` : ''}
      <p style="font-size: 9pt; margin-block-start: 4mm">استُخرج في ${formatDateTime(new Date())} — بيانات طبية سرية.</p>
    </div>`, { size: 'a4', title: 'ملف المريض' });
  await logEvent({ action: 'patients_export', entity: 'patients', entityId: patient.id, summary: `طباعة ملف ${patient.name} كاملًا` });
});

