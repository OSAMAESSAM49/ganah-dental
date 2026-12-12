/**
 * Billing: invoices, payments, installments (due / overdue + WhatsApp reminder),
 * outstanding balances and the daily cash closing. Tab and dates live in the URL query.
 */
import { html, ico, render, on } from '../../core/dom.js';
import { formatMoney, formatDate, formatDateTime, digits, todayISO, parseDateInput, toISODate, toDate } from '../../core/format.js';
import { PAYMENT_METHODS, INVOICE_STATUS } from '../../core/labels.js';
import { normalizeArabic } from '../../core/text.js';
import { can, ownsOrAdmin, seesFinanceHistory } from '../../core/permissions.js';
import { href } from '../../core/router.js';
import { onEvent } from '../../core/bus.js';
import { repos } from '../../data/index.js';
import { getSettings } from '../../data/settings.js';
import { mountTable } from '../../components/table.js';
import { dateField, enhanceDateFields } from '../../components/date-field.js';
import { emptyState } from '../../components/states.js';
import {
  invoiceState, formatInvoiceNo, formatReceiptNo, allInstallments, outstandingBalances, dailyClosing, payersSummary,
} from '../../services/billing.js';
import { exportExcel, printReport } from '../../components/export.js';
import { toastSuccess, toastError } from '../../components/toast.js';
import { whatsappLink } from '../../services/appointments.js';
import { loadBalances, balanceOf } from '../../services/balances.js';
import { openPaymentDialog, voidPaymentFlow, pickPatient, openInvoiceDialog } from './dialogs.js';
import { printInvoice, printReceipt, printClosing, choosePrintSize } from './print.js';
import { tr, inArabic, inArabicAsync } from '../../core/i18n.js';

const TABS = [
  ['invoices', 'الفواتير', 'receipt'],
  ['payments', 'المدفوعات', 'banknote'],
  ['installments', 'الأقساط', 'calendar-days'],
  ['balances', 'أرصدة مستحقة', 'wallet'],
  ['closing', 'إقفال اليومية', 'clipboard-list'],
];

const monthStart = (iso = todayISO()) => `${iso.slice(0, 7)}-01`;
const patientLink = (id, name) => html`<a href="${href('/patients/:id', { id }, { tab: 'payments' })}">${name}</a>`;

export default {
  title: 'الحسابات والفواتير',
  async render({ el, query, signal }) {
    // Without «الأرقام المالية لأي فترة»: today only (no ranges, no clinic-wide balances).
    const history = seesFinanceHistory();
    const tabs = history ? TABS : TABS.filter(([k]) => k !== 'balances');
    const tab = tabs.some(([k]) => k === query.tab) ? query.tab : 'invoices';
    const today = todayISO();
    const st = history
      ? { from: query.from ?? (tab === 'payments' ? today : monthStart()), to: query.to ?? today, status: query.status ?? '', q: '', day: query.day ?? today, inst: 'overdue' }
      : { from: today, to: today, status: query.status ?? '', q: '', day: today, inst: 'overdue' };
    st.by = query.by === 'receipt' ? 'receipt' : 'patient'; // payments: one row per patient, or every receipt

    render(el, html`
      <header class="page-header">
        <div class="page-header__text">
          <h1 class="page-header__title">الحسابات والفواتير</h1>
          <p class="page-header__sub">الفواتير والمدفوعات والأقساط وإقفال الخزينة اليومي</p>
        </div>
        <div class="page-header__actions">
          ${can('billing', 'create') ? html`<button type="button" class="btn" data-new-invoice>${ico('receipt')} فاتورة جديدة</button>
            <button type="button" class="btn btn--accent" data-pay>${ico('banknote')} تسجيل دفعة</button>` : ''}
        </div>
      </header>
      <nav class="tabs" aria-label="أقسام الحسابات">
        ${tabs.map(([k, label, icon]) => html`<a class="tab" href="${href('/billing', {}, { tab: k })}" aria-selected="${String(k === tab)}">${ico(icon, { size: 18 })} ${label}</a>`)}
      </nav>
      <div id="bill-body"></div>`);
    const body = el.querySelector('#bill-body');

    const todayOnly = () => html`<p class="badge badge--info" style="align-self: center">${ico('calendar-check', { size: 14 })} ${tr`اليوم فقط — ${formatDate(today)}`}</p>`;
    const rangeToolbar = (extra = '') => html`
      <div class="toolbar" style="align-items: flex-end">
        ${history ? html`${dateField({ name: 'from', label: 'من', value: st.from })}
        ${dateField({ name: 'to', label: 'إلى', value: st.to })}` : todayOnly()}
        ${extra}
      </div>`;

    /* ---------- Invoices ---------- */
    const invoicesTab = async () => {
      const [invoices, payments] = await Promise.all([repos.invoices.list({ index: 'date', range: { gte: st.from, lte: st.to } }), repos.payments.list()]);
      // Group once: each invoice then looks at its own payments only (not all of them).
      const byInvoice = new Map();
      for (const p of payments) if (p.invoiceId) (byInvoice.get(p.invoiceId) ?? byInvoice.set(p.invoiceId, []).get(p.invoiceId)).push(p);
      const rows = invoices.map((i) => ({ ...i, ...invoiceState(i, byInvoice.get(i.id) ?? []) }))
        .filter((i) => (!st.status || i.status === st.status) && (!st.q || normalizeArabic(`${i.patientName} ${formatInvoiceNo(i.number)}`).includes(normalizeArabic(st.q))))
        .sort((a, b) => b.number - a.number);
      const live = rows.filter((r) => r.status !== 'void');
      render(body, html`
        ${rangeToolbar(html`
          <div class="input-group toolbar__search">${ico('search', { size: 20 })}<input class="input input--pill" id="inv-q" value="${st.q}" placeholder="اسم المريض أو رقم الفاتورة" aria-label="بحث"></div>`)}
        <div class="chips" style="margin-block-end: var(--sp-4)">
          <button type="button" class="chip" data-status="" aria-pressed="${String(!st.status)}">الكل</button>
          ${Object.entries(INVOICE_STATUS).map(([k, s]) => html`<button type="button" class="chip" data-status="${k}" aria-pressed="${String(st.status === k)}">${s.label}</button>`)}
        </div>
        <div class="totals" style="margin-block-end: var(--sp-4)">
          <div class="totals__item totals__item--hero"><div class="totals__label">إجمالي الفواتير</div><div class="totals__value">${formatMoney(live.reduce((n, r) => n + r.total, 0))}</div></div>
          <div class="totals__item"><div class="totals__label">المحصّل منها</div><div class="totals__value">${formatMoney(live.reduce((n, r) => n + r.paid, 0))}</div></div>
          <div class="totals__item"><div class="totals__label">المتبقي</div><div class="totals__value">${formatMoney(live.reduce((n, r) => n + r.remaining, 0))}</div></div>
          <div class="totals__item"><div class="totals__label">عدد الفواتير</div><div class="totals__value">${digits(live.length)}</div></div>
        </div>
        <div id="tbl"></div>`);
      mountTable(body.querySelector('#tbl'), {
        signal, caption: 'الفواتير', rows,
        empty: { icon: 'receipt', title: 'لا توجد فواتير في هذه الفترة', hint: 'اضغط «فاتورة جديدة» بالأعلى، أو من ملف المريض ← الحسابات.' },
        columns: [
          { key: 'number', label: 'الرقم', render: (r) => html`<span class="ltr num">${formatInvoiceNo(r.number)}</span>` },
          { key: 'date', label: 'التاريخ', render: (r) => formatDate(r.date) },
          { key: 'patient', label: 'المريض', render: (r) => patientLink(r.patientId, r.patientName) },
          { key: 'total', label: 'الإجمالي', num: true, render: (r) => formatMoney(r.total) },
          { key: 'paid', label: 'المدفوع', num: true, render: (r) => formatMoney(r.paid) },
          { key: 'remaining', label: 'المتبقي', num: true, render: (r) => (r.status === 'void' ? '—' : html`<strong>${formatMoney(r.remaining)}</strong>`) },
          { key: 'status', label: 'الحالة', render: (r) => html`<span class="badge badge--dot badge--${INVOICE_STATUS[r.status].tone}">${INVOICE_STATUS[r.status].label}</span>` },
          { key: 'a', label: '', render: (r) => html`<div class="table__actions">
            ${can('billing', 'create') && (r.status === 'open' || r.status === 'partial') ? html`<button type="button" class="btn btn--accent btn--sm" data-pay-inv="${r.id}" data-patient="${r.patientId}">تحصيل</button>` : ''}
            <button type="button" class="btn btn--icon btn--sm" data-print-inv="${r.id}" aria-label="طباعة">${ico('printer', { size: 18 })}</button></div>` },
        ],
      });
    };

    /* ---------- Payments ---------- */
    const owedCell = (v) => (v > 0 ? html`<strong class="text-danger">${formatMoney(v)}</strong>` : v < 0 ? html`<span class="muted">${tr`رصيد مقدم ${formatMoney(-v)}`}</span>` : html`<span class="badge badge--success">خالص</span>`);
    const owedText = (v) => (v > 0 ? 'عليه باقي' : v < 0 ? tr`رصيد مقدم ${formatMoney(-v)}` : 'خالص');
    let paymentsExport = null;
    const periodText = () => (st.from === st.to ? tr`يوم ${formatDate(st.from)}` : tr`من ${formatDate(st.from)} إلى ${formatDate(st.to)}`);
    /** The list as shown (per patient or every receipt), for Excel and PDF. Always Arabic. */
    const paymentsSections = () => {
      const x = paymentsExport;
      const methods = (r) => r.methods?.map((m) => PAYMENT_METHODS[m]?.label ?? m).join('، ');
      const byPatient = {
        name: 'حسب المريض', heading: 'المدفوعات حسب المريض', rows: x.payers,
        columns: [
          { header: 'المريض', key: 'patientName', width: 28 }, { header: 'عدد الإيصالات', key: 'count', type: 'number', width: 12 },
          { header: 'طريقة الدفع', key: 'methods', value: methods }, { header: 'المدفوع', key: 'paid', type: 'money' },
          { header: 'الباقي عليه', key: 'owed', type: 'money', value: (r) => (r.patientId ? Math.max(0, r.owed) : r.owed) },
          { header: 'الحالة', key: 'state', value: (r) => (r.patientId ? owedText(r.owed) : undefined) },
        ],
        totals: { patientName: 'الإجمالي', count: x.payers.reduce((n, r) => n + r.count, 0), paid: x.total, owed: x.stillOwed },
      };
      const receipts = {
        name: 'الإيصالات', heading: 'كل الإيصالات', rows: x.rows.filter((p) => !p.voided),
        columns: [
          { header: 'الإيصال', key: 'receiptNo', value: (p) => (p.id ? formatReceiptNo(p.receiptNo) : undefined) }, { header: 'الوقت', key: 'at', width: 18, value: (p) => (p.id ? formatDateTime(p.at) : undefined) },
          { header: 'المريض', key: 'patientName', width: 28 }, { header: 'الطريقة', key: 'method', value: (p) => PAYMENT_METHODS[p.method]?.label },
          { header: 'المستلم', key: 'userName' }, { header: 'المبلغ', key: 'amount', type: 'money' },
          { header: 'الباقي على المريض', key: 'owed', type: 'money', value: (p) => (p.id ? Math.max(0, balanceOf(p.patientId) ?? 0) : undefined) },
        ],
        totals: { patientName: 'الإجمالي', amount: x.total },
      };
      return st.by === 'patient' ? [byPatient, receipts] : [receipts, byPatient];
    };
    const paymentsTab = async () => {
      const rows = (await repos.payments.list({ index: 'date', range: { gte: st.from, lte: st.to } })).sort((a, b) => b.at.localeCompare(a.at));
      const live = rows.filter((p) => !p.voided);
      const byMethod = Object.keys(PAYMENT_METHODS).map((k) => [k, live.filter((p) => p.method === k).reduce((n, p) => n + p.amount, 0)]);
      // What each patient who paid still owes now (open invoices + treatment not billed − credit).
      await loadBalances();
      const stillOwed = [...new Set(live.map((p) => p.patientId))].reduce((n, id) => n + Math.max(0, balanceOf(id) ?? 0), 0);
      const payers = payersSummary(rows, balanceOf);
      paymentsExport = { rows, payers, total: live.reduce((n, p) => n + p.amount, 0), stillOwed };
      render(body, html`
        ${rangeToolbar(html`
          <div class="chips" role="group" aria-label="طريقة العرض">
            <button type="button" class="chip" data-by="patient" aria-pressed="${String(st.by === 'patient')}">حسب المريض <span class="chip__count">${digits(payers.length)}</span></button>
            <button type="button" class="chip" data-by="receipt" aria-pressed="${String(st.by === 'receipt')}">كل الإيصالات <span class="chip__count">${digits(rows.length)}</span></button>
          </div>
          <div class="row" style="margin-inline-start: auto">
            <button type="button" class="btn btn--sm" data-pay-excel ${rows.length ? '' : 'disabled'}>${ico('file-spreadsheet', { size: 18 })} Excel</button>
            <button type="button" class="btn btn--sm" data-pay-pdf ${rows.length ? '' : 'disabled'}>${ico('printer', { size: 18 })} PDF</button>
          </div>`)}
        <div class="totals" style="margin-block-end: var(--sp-4)">
          <div class="totals__item totals__item--hero"><div class="totals__label">إجمالي المقبوضات</div><div class="totals__value">${formatMoney(live.reduce((n, p) => n + p.amount, 0))}</div></div>
          <div class="totals__item"><div class="totals__label">الباقي على هؤلاء المرضى</div><div class="totals__value">${formatMoney(stillOwed)}</div></div>
          ${byMethod.map(([k, v]) => html`<div class="totals__item"><div class="totals__label">${PAYMENT_METHODS[k].label}</div><div class="totals__value">${formatMoney(v)}</div></div>`)}
        </div>
        <div id="tbl"></div>`);
      if (st.by === 'patient') {
        mountTable(body.querySelector('#tbl'), {
          signal, caption: 'المدفوعات حسب المريض', rows: payers,
          empty: { icon: 'banknote', title: 'لا توجد مدفوعات في هذه الفترة' },
          columns: [
            { key: 'patient', label: 'المريض', render: (r) => patientLink(r.patientId, r.patientName) },
            { key: 'count', label: 'الإيصالات', num: true, render: (r) => digits(r.count) },
            { key: 'methods', label: 'الطريقة', render: (r) => html`${r.methods.map((m, i) => html`${i ? '، ' : ''}<span>${PAYMENT_METHODS[m]?.label ?? m}</span>`)}` },
            { key: 'paid', label: 'دفع', num: true, render: (r) => html`<strong>${formatMoney(r.paid)}</strong>` },
            { key: 'owed', label: 'الباقي عليه', num: true, render: (r) => owedCell(r.owed) },
          ],
        });
        return;
      }
      mountTable(body.querySelector('#tbl'), {
        signal, caption: 'المدفوعات', rows,
        empty: { icon: 'banknote', title: 'لا توجد مدفوعات في هذه الفترة' },
        columns: [
          { key: 'r', label: 'الإيصال', render: (p) => html`<span class="ltr num">${formatReceiptNo(p.receiptNo)}</span>${p.voided ? html` <span class="badge" title="${p.voidReason}">مُبطل</span>` : ''}` },
          { key: 'at', label: 'الوقت', render: (p) => formatDateTime(p.at) },
          { key: 'patient', label: 'المريض', render: (p) => patientLink(p.patientId, p.patientName) },
          { key: 'method', label: 'الطريقة', render: (p) => PAYMENT_METHODS[p.method]?.label },
          { key: 'user', label: 'المستلم', render: (p) => p.userName ?? '—' },
          { key: 'amount', label: 'المبلغ', num: true, render: (p) => html`<strong>${p.voided ? html`<s>${formatMoney(p.amount)}</s>` : formatMoney(p.amount)}</strong>` },
          { key: 'owed', label: 'الباقي على المريض', num: true, render: (p) => owedCell(balanceOf(p.patientId) ?? 0) },
          { key: 'a', label: '', render: (p) => html`<div class="table__actions">
            <button type="button" class="btn btn--icon btn--sm" data-print-pay="${p.id}" aria-label="طباعة الإيصال">${ico('printer', { size: 18 })}</button>
            ${can('billing', 'delete') && !p.voided && ownsOrAdmin(p) ? html`<button type="button" class="btn btn--ghost btn--icon btn--sm" data-void-pay="${p.id}" aria-label="إلغاء">${ico('circle-x', { size: 18 })}</button>` : ''}</div>` },
        ],
      });
    };

    /* ---------- Installments ---------- */
    const installmentsTab = async () => {
      const today = todayISO();
      const all = await allInstallments(today);
      const in30 = toISODate(new Date(toDate(today).getTime() + 30 * 86_400_000));
      const groups = { overdue: all.filter((i) => i.status === 'overdue'), upcoming: all.filter((i) => i.status !== 'overdue' && i.dueDate <= in30), all };
      const rows = groups[st.inst];
      const patients = new Map((await repos.patients.list({ includeDeleted: true })).map((p) => [p.id, p]));
      const clinic = getSettings('clinic');
      render(body, html`
        <div class="chips" style="margin-block-end: var(--sp-4)">
          <button type="button" class="chip" data-inst="overdue" aria-pressed="${String(st.inst === 'overdue')}">متأخرة <span class="chip__count">${digits(groups.overdue.length)}</span></button>
          <button type="button" class="chip" data-inst="upcoming" aria-pressed="${String(st.inst === 'upcoming')}">خلال 30 يومًا <span class="chip__count">${digits(groups.upcoming.length)}</span></button>
          <button type="button" class="chip" data-inst="all" aria-pressed="${String(st.inst === 'all')}">كل الأقساط المفتوحة <span class="chip__count">${digits(all.length)}</span></button>
        </div>
        <div id="tbl"></div>`);
      mountTable(body.querySelector('#tbl'), {
        signal, caption: 'الأقساط', rows,
        empty: { icon: 'calendar-days', title: st.inst === 'overdue' ? 'لا توجد أقساط متأخرة 🎉' : 'لا توجد أقساط' },
        columns: [
          { key: 'due', label: 'الاستحقاق', render: (i) => html`${formatDate(i.dueDate)} ${i.status === 'overdue' ? html`<span class="badge badge--danger">متأخر</span>` : i.status === 'partial' ? html`<span class="badge badge--warning">جزئي</span>` : ''}` },
          { key: 'patient', label: 'المريض', render: (i) => patientLink(i.invoice.patientId, i.invoice.patientName) },
          { key: 'inv', label: 'الفاتورة', render: (i) => html`<span class="ltr">${formatInvoiceNo(i.invoice.number)}</span>` },
          { key: 'amount', label: 'المطلوب', num: true, render: (i) => html`<strong>${formatMoney(i.remainingOnInstallment)}</strong>` },
          { key: 'a', label: '', render: (i) => {
            const p = patients.get(i.invoice.patientId);
            const msg = inArabic(() => `مرحبًا ${(p?.name ?? '').split(' ')[0]}، نذكّرك بقسط مستحق بقيمة ${formatMoney(i.remainingOnInstallment)} بتاريخ ${formatDate(i.dueDate)} لدى ${clinic.name}. شكرًا لك.`);
            const link = whatsappLink(p?.phone, msg);
            return html`<div class="table__actions">
              ${link ? html`<a class="btn btn--whatsapp btn--icon btn--sm" href="${link}" target="_blank" rel="noopener" aria-label="تذكير واتساب">${ico('message-circle', { size: 18 })}</a>` : ''}
              ${can('billing', 'create') ? html`<button type="button" class="btn btn--accent btn--sm" data-pay-inv="${i.invoice.id}" data-patient="${i.invoice.patientId}">تحصيل</button>` : ''}</div>`;
          } },
        ],
      });
    };

    /* ---------- Balances ---------- */
    const balancesTab = async () => {
      const { rows, total } = await outstandingBalances();
      render(body, html`
        <div class="totals" style="margin-block-end: var(--sp-4)">
          <div class="totals__item totals__item--hero"><div class="totals__label">إجمالي المستحق على المرضى</div><div class="totals__value">${formatMoney(total)}</div></div>
          <div class="totals__item"><div class="totals__label">عدد المرضى</div><div class="totals__value">${digits(rows.length)}</div></div>
        </div>
        <div id="tbl"></div>`);
      mountTable(body.querySelector('#tbl'), {
        signal, caption: 'الأرصدة المستحقة', rows, sort: { key: 'balance', dir: 'desc' },
        empty: { icon: 'wallet', title: 'لا توجد أرصدة مستحقة 🎉' },
        columns: [
          { key: 'patientName', label: 'المريض', sortable: true, render: (r) => patientLink(r.patientId, r.patientName) },
          { key: 'billed', label: 'إجمالي الفواتير', num: true, sortable: true, render: (r) => formatMoney(r.billed) },
          { key: 'paid', label: 'المدفوع', num: true, sortable: true, render: (r) => formatMoney(r.paid) },
          { key: 'balance', label: 'المتبقي', num: true, sortable: true, render: (r) => html`<strong>${formatMoney(r.balance)}</strong>` },
          { key: 'a', label: '', render: (r) => (can('billing', 'create') ? html`<button type="button" class="btn btn--accent btn--sm" data-pay-patient="${r.patientId}">تحصيل</button>` : '') },
        ],
      });
    };

    /* ---------- Daily closing ---------- */
    const closingTab = async () => {
      const c = await dailyClosing(st.day);
      const methods = Object.keys(PAYMENT_METHODS);
      render(body, html`
        <div class="toolbar" style="align-items: flex-end">
          ${history ? dateField({ name: 'day', label: 'اليوم', value: st.day }) : todayOnly()}
          <div class="grow"></div>
          <button type="button" class="btn" data-print-closing>${ico('printer')} طباعة الإقفال</button>
        </div>
        <div class="bento">
          <section class="card card--hero span-4"><div class="kpi">
            <div class="kpi__head"><span class="kpi__icon">${ico('banknote', { size: 22 })}</span><span class="kpi__label">إجمالي المقبوضات</span></div>
            <div class="kpi__value">${formatMoney(c.total, { currency: false })}<small>ج.م</small></div>
            <div class="kpi__foot"><span class="kpi__meta">${digits(c.payments.length)} إيصال · ${digits(c.invoicesCount)} فاتورة بإجمالي ${formatMoney(c.billed)}</span></div>
          </div></section>
          <section class="card span-4">
            <div class="card__header"><div class="card__heading"><h2 class="card__title">حسب طريقة الدفع</h2></div></div>
            <div class="card__body"><dl class="dl">${methods.map((m) => html`<dt>${PAYMENT_METHODS[m].label} <span class="subtle">(${digits(c.countByMethod[m] ?? 0)})</span></dt><dd class="num">${formatMoney(c.byMethod[m] ?? 0)}</dd>`)}</dl></div>
          </section>
          <section class="card span-4">
            <div class="card__header"><div class="card__heading"><h2 class="card__title">حسب المستخدم</h2></div></div>
            <div class="card__body">${Object.keys(c.byUser).length ? html`<dl class="dl">${Object.entries(c.byUser).map(([u, v]) => html`<dt>${u}</dt><dd class="num">${formatMoney(v)}</dd>`)}</dl>` : html`<p class="muted">لا توجد مقبوضات.</p>`}</div>
          </section>
          <section class="card span-12">
            <div class="card__header"><div class="card__heading"><h2 class="card__title">إيصالات اليوم</h2>${c.voided.length ? html`<p class="card__subtitle">${digits(c.voided.length)} إيصال مُبطل (غير محسوب)</p>` : ''}</div></div>
            <div class="card__body">${c.payments.length ? html`<ul class="list">${c.payments.map((p) => html`<li class="list__item">
              <span class="ltr num muted">${formatReceiptNo(p.receiptNo)}</span>
              <span class="list__main"><span class="list__title">${p.patientName}</span><span class="list__meta">${formatDateTime(p.at)} · ${PAYMENT_METHODS[p.method]?.label} · ${p.userName ?? ''}</span></span>
              <strong>${formatMoney(p.amount)}</strong></li>`)}</ul>` : emptyState({ icon: 'banknote', title: 'لا توجد مقبوضات في هذا اليوم' })}</div>
          </section>
        </div>`);
    };

    const draw = async () => {
      await ({ invoices: invoicesTab, payments: paymentsTab, installments: installmentsTab, balances: balancesTab, closing: closingTab })[tab]();
      enhanceDateFields(body, signal);
    };

    body.addEventListener('change', (e) => {
      const t = /** @type {HTMLInputElement} */ (e.target);
      if (history && ['from', 'to', 'day'].includes(t.name)) {
        const iso = parseDateInput(t.value);
        if (iso) { st[t.name] = iso; draw(); }
      }
    }, { signal });
    let qt;
    body.addEventListener('input', (e) => {
      const t = /** @type {HTMLInputElement} */ (e.target);
      if (t.id === 'inv-q') { clearTimeout(qt); qt = setTimeout(async () => { st.q = t.value; await draw(); const i = /** @type {HTMLInputElement} */ (body.querySelector('#inv-q')); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }, 250); }
    }, { signal });
    on(body, 'click', '[data-status]', (_, b) => { st.status = b.dataset.status; draw(); }, { signal });
    on(body, 'click', '[data-inst]', (_, b) => { st.inst = b.dataset.inst; draw(); }, { signal });
    on(body, 'click', '[data-by]', (_, b) => { st.by = b.dataset.by; draw(); }, { signal });
    on(body, 'click', '[data-pay-excel]', async (_, b) => {
      if (!paymentsExport) return;
      b.disabled = true;
      try {
        await inArabicAsync(() => exportExcel({ fileName: `ganah-payments-${st.from}_${st.to}`, title: 'المدفوعات', subtitle: periodText(), sheets: paymentsSections() }));
        toastSuccess('تم تنزيل ملف Excel');
      } catch (err) { toastError(err.message); } finally { b.disabled = false; }
    }, { signal });
    on(body, 'click', '[data-pay-pdf]', () => {
      if (!paymentsExport) return;
      inArabic(() => printReport({
        title: 'المدفوعات', subtitle: periodText(),
        summary: [['إجمالي المقبوضات', formatMoney(paymentsExport.total)], ['عدد المرضى', digits(paymentsExport.payers.length)], ['الباقي على هؤلاء المرضى', formatMoney(paymentsExport.stillOwed)]],
        sections: paymentsSections().slice(0, 1),
      }));
    }, { signal });
    on(el, 'click', '[data-pay]', () => openPaymentDialog(), { signal });
    on(el, 'click', '[data-new-invoice]', async () => {
      const id = await pickPatient({ title: 'فاتورة جديدة — اختر المريض' });
      if (id) await openInvoiceDialog(id);
    }, { signal });
    on(body, 'click', '[data-pay-inv]', (_, b) => openPaymentDialog({ patientId: b.dataset.patient, invoiceId: b.dataset.payInv }), { signal });
    on(body, 'click', '[data-pay-patient]', (_, b) => openPaymentDialog({ patientId: b.dataset.payPatient }), { signal });
    on(body, 'click', '[data-print-inv]', (_, b) => choosePrintSize(b, (size) => printInvoice(b.dataset.printInv, size)), { signal });
    on(body, 'click', '[data-print-pay]', (_, b) => choosePrintSize(b, (size) => printReceipt(b.dataset.printPay, size)), { signal });
    on(body, 'click', '[data-void-pay]', async (_, b) => { const p = await repos.payments.get(b.dataset.voidPay); if (p) voidPaymentFlow(p); }, { signal });
    on(body, 'click', '[data-print-closing]', (_, b) => choosePrintSize(b, (size) => printClosing(st.day, size)), { signal });

    // One redraw per burst of changes (a sync pull or an invoice with its payment).
    let changeTimer;
    const offChanges = onEvent('data:changed', ({ store }) => {
      if (store !== 'invoices' && store !== 'payments') return;
      clearTimeout(changeTimer);
      changeTimer = setTimeout(draw, 300);
    });
    const off = () => { offChanges(); clearTimeout(changeTimer); };
    await draw();
    return off;
  },
};

