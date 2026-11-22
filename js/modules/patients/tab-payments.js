/** Patient file → account: balance, unbilled work, invoices, payments, installments, ledger. */
import { html, ico, render, on, keep } from '../../core/dom.js';
import { formatMoney, formatDate, formatDateTime, digits } from '../../core/format.js';
import { PAYMENT_METHODS, INVOICE_STATUS } from '../../core/labels.js';
import { can, ownsOrAdmin, isAdmin } from '../../core/permissions.js';
import { onEvent } from '../../core/bus.js';
import { openMenu } from '../../components/menu.js';
import { emptyState } from '../../components/states.js';
import { toastSuccess } from '../../components/toast.js';
import { patientAccount, applyCreditToOpenInvoices, uninvoicedItems, invoiceInstallments, formatInvoiceNo, formatReceiptNo, lineFromItem } from '../../services/billing.js';
import { openInvoiceDialog, openPaymentDialog, voidPaymentFlow, voidInvoiceFlow, editInstallmentsDialog } from '../billing/dialogs.js';
import { printInvoice, printReceipt, choosePrintSize } from '../billing/print.js';
import { tr, t } from '../../core/i18n.js';
import { loyaltyOn, pointsOf, adjustPoints, LOYALTY_KINDS } from '../../services/loyalty.js';
import { openModal } from '../../components/modal.js';
import { normalizeDigits } from '../../core/text.js';

const INST_STATUS = { paid: ['مدفوع', 'success'], partial: ['جزئي', 'warning'], due: ['لم يحن', ''], overdue: ['متأخر', 'danger'] };

export async function renderTab({ body, patient, signal }) {
  const p = patient();
  const perm = { create: can('billing', 'create'), void: can('billing', 'delete') };
  let acc = null, unbilled = [], view = 'invoices', pts = null;

  const draw = () => {
    const unbilledTotal = unbilled.reduce((n, i) => n + lineFromItem(i).total, 0);
    render(body, html`
      <div class="stack">
        <div class="totals">
          <div class="totals__item totals__item--hero"><div class="totals__label">المتبقي على المريض</div><div class="totals__value">${formatMoney(Math.max(0, acc.balance))}</div></div>
          <div class="totals__item"><div class="totals__label">إجمالي الفواتير</div><div class="totals__value">${formatMoney(acc.billed)}</div></div>
          <div class="totals__item"><div class="totals__label">إجمالي المدفوع</div><div class="totals__value">${formatMoney(acc.paid)}</div></div>
          ${acc.credit ? html`<div class="totals__item"><div class="totals__label">رصيد مقدم</div><div class="totals__value">${formatMoney(acc.credit)}</div></div>` : ''}
          ${pts ? html`<div class="totals__item"><div class="totals__label">${ico('sparkles', { size: 14 })} نقاط الولاء</div><div class="totals__value">${digits(pts.points)} <small class="muted">= ${formatMoney(pts.value)}</small></div>${pts.nextExpiry ? html`<div class="muted text-sm">${tr`${digits(pts.nextExpiryPoints)} نقطة تنتهي ${formatDate(pts.nextExpiry)}`}</div>` : ''}</div>` : ''}
          ${unbilled.length ? html`<div class="totals__item"><div class="totals__label">علاجات لم تُفوتر</div><div class="totals__value">${formatMoney(unbilledTotal)}</div></div>` : ''}
        </div>

        ${acc.credit && perm.create && acc.invoices.some((i) => i.status !== 'void' && i.remaining > 0) ? html`
          <div class="alert alert--info">${ico('banknote')}
            <div class="alert__content"><div class="alert__title">للمريض رصيد مقدم ${formatMoney(acc.credit)} وعليه فواتير مفتوحة</div>
              <div class="alert__body">يُخصم الرصيد من الفواتير بالأقدم أولًا، فتظهر مدفوعة.</div></div>
            <button type="button" class="btn btn--primary btn--sm" data-apply-credit>خصم الرصيد من الفواتير</button>
          </div>` : ''}

        ${unbilled.length && perm.create ? html`
          <div class="alert alert--warning">${ico('receipt')}
            <div class="alert__content"><div class="alert__title">${digits(unbilled.length)} بند منتهٍ لم تُصدر له فاتورة</div>
              <div class="alert__body">${unbilled.map((i) => i.procedureName).join('، ')}</div></div>
            <button type="button" class="btn btn--primary btn--sm" data-new-invoice>${ico('plus', { size: 18 })} إصدار فاتورة</button>
          </div>` : ''}

        <div class="toolbar" style="margin:0">
          <div class="segmented" role="radiogroup" aria-label="العرض">
            <label><input type="radio" name="accView" value="invoices" ${view === 'invoices' ? 'checked' : ''}><span>الفواتير</span></label>
            <label><input type="radio" name="accView" value="payments" ${view === 'payments' ? 'checked' : ''}><span>المدفوعات</span></label>
            <label><input type="radio" name="accView" value="ledger" ${view === 'ledger' ? 'checked' : ''}><span>كشف الحساب</span></label>
            ${pts ? html`<label><input type="radio" name="accView" value="points" ${view === 'points' ? 'checked' : ''}><span>النقاط</span></label>` : ''}
          </div>
          <div class="grow"></div>
          <button type="button" class="btn btn--sm btn--soft" data-statement>${ico('printer', { size: 18 })} كشف حساب</button>
          ${perm.create ? html`
            <button type="button" class="btn btn--sm" data-new-invoice>${ico('receipt', { size: 18 })} إصدار فاتورة</button>
            <button type="button" class="btn btn--accent btn--sm" data-pay>${ico('banknote', { size: 18 })} تسجيل دفعة</button>` : ''}
        </div>

        <div id="acc-body">${view === 'invoices' ? invoicesMarkup() : view === 'payments' ? paymentsMarkup() : view === 'points' && pts ? pointsMarkup() : ledgerMarkup()}</div>
      </div>`);
  };

  const invoicesMarkup = () => (acc.invoices.length ? html`<div class="stack">${acc.invoices.map((inv) => {
    const st = INVOICE_STATUS[inv.status];
    const inst = invoiceInstallments(inv, inv.paid);
    return html`<section class="card ${inv.status === 'void' ? 'card--flat' : ''}">
      <div class="card__header">
        <div class="card__heading">
          <h3 class="card__title"><span class="ltr">${formatInvoiceNo(inv.number)}</span> <span class="badge badge--dot badge--${st.tone}">${st.label}</span></h3>
          <p class="card__subtitle">${formatDate(inv.date)} · ${inv.lines.map((l) => l.description).join('، ')}</p>
        </div>
        <div class="row" style="gap: var(--sp-1)">
          ${perm.create && (inv.status === 'open' || inv.status === 'partial') ? html`<button type="button" class="btn btn--accent btn--sm" data-pay-inv="${inv.id}">${ico('banknote', { size: 16 })} تحصيل</button>` : ''}
          <button type="button" class="btn btn--icon btn--sm" data-print-inv="${inv.id}" aria-label="طباعة الفاتورة">${ico('printer', { size: 18 })}</button>
          ${(perm.create || perm.void) && ownsOrAdmin(inv) ? html`<button type="button" class="btn btn--icon btn--sm" data-inv-menu="${inv.id}" aria-label="خيارات" aria-haspopup="menu">${ico('ellipsis-vertical', { size: 18 })}</button>` : ''}
        </div>
      </div>
      <div class="card__body">
        <div class="row" style="gap: var(--sp-6)">
          <span>المستحق: <strong>${formatMoney(inv.total)}</strong>${inv.discount ? html` <span class="muted text-sm">(بعد خصم ${formatMoney(inv.discount)})</span>` : ''}${inv.points ? html` <span class="muted text-sm">(${tr`منها ${formatMoney(inv.points)} بالنقاط`})</span>` : ''}</span>
          <span>المدفوع: <strong>${formatMoney(inv.paid)}</strong></span>
          ${inv.status !== 'void' ? html`<span>المتبقي: <strong style="color: ${inv.remaining ? 'var(--c-danger)' : 'var(--c-success)'}">${formatMoney(inv.remaining)}</strong></span>` : html`<span class="muted">سبب الإلغاء: ${inv.voidReason}</span>`}
        </div>
        ${inst.length && inv.status !== 'void' ? html`<div class="stack-sm" style="margin-block-start: var(--sp-3)">
          <span class="field__label">${ico('calendar-days', { size: 16 })} الأقساط</span>
          ${inst.map((i, n) => html`<div class="row row--between text-sm"><span>القسط ${digits(n + 1)} · ${formatDate(i.dueDate)}</span>
            <span class="row" style="gap: var(--sp-2)">${formatMoney(i.amount)} <span class="badge badge--${INST_STATUS[i.status][1]}">${INST_STATUS[i.status][0]}</span></span></div>`)}
        </div>` : ''}
      </div>
    </section>`;
  })}</div>` : html`<div class="card">${emptyState({ icon: 'receipt', title: 'لا توجد فواتير بعد', hint: 'عند انتهاء بنود خطة العلاج أنشئ لها فاتورة، أو سجّل دفعة مقدمة تحت الحساب.' })}</div>`);

  const paymentsMarkup = () => (acc.payments.length ? html`
    <div class="table-wrap"><table class="table table--stack">
      <thead><tr><th>الإيصال</th><th>التاريخ</th><th>عن</th><th>الطريقة</th><th>المستلم</th><th class="num">المبلغ</th><th></th></tr></thead>
      <tbody>${acc.payments.map((pay) => html`<tr ${pay.voided ? html`style="opacity:.55"` : ''}>
        <td data-label="الإيصال" class="ltr">${formatReceiptNo(pay.receiptNo)}${pay.voided ? html` <span class="badge">مُبطل</span>` : ''}</td>
        <td data-label="التاريخ">${formatDateTime(pay.at)}</td>
        <td data-label="عن">${pay.invoiceId ? html`<span class="ltr">${formatInvoiceNo(acc.invoices.find((i) => i.id === pay.invoiceId)?.number ?? 0)}</span>` : 'تحت الحساب'}</td>
        <td data-label="الطريقة">${PAYMENT_METHODS[pay.method]?.label}</td>
        <td data-label="المستلم">${pay.userName ?? '—'}</td>
        <td data-label="المبلغ" class="num"><strong>${pay.voided ? html`<s>${formatMoney(pay.amount)}</s>` : formatMoney(pay.amount)}</strong></td>
        <td data-label=""><div class="table__actions">
          <button type="button" class="btn btn--icon btn--sm" data-print-pay="${pay.id}" aria-label="طباعة الإيصال">${ico('printer', { size: 18 })}</button>
          ${perm.void && !pay.voided && ownsOrAdmin(pay) ? html`<button type="button" class="btn btn--ghost btn--icon btn--sm" data-void-pay="${pay.id}" aria-label="إبطال الإيصال">${ico('circle-x', { size: 18 })}</button>` : ''}
        </div></td>
      </tr>`)}</tbody>
    </table></div>` : html`<div class="card">${emptyState({ icon: 'banknote', title: 'لا توجد مدفوعات بعد' })}</div>`);

  const ledgerMarkup = () => (acc.ledger.length ? html`
    <div class="table-wrap"><table class="table table--stack">
      <thead><tr><th>التاريخ</th><th>المرجع</th><th>البيان</th><th class="num">مدين (عليه)</th><th class="num">دائن (دفع)</th><th class="num">الرصيد</th></tr></thead>
      <tbody>${acc.ledger.map((r) => html`<tr>
        <td data-label="التاريخ">${formatDate(r.date)}</td>
        <td data-label="المرجع" class="ltr">${r.ref}</td>
        <td data-label="البيان">${r.description}${r.method ? html` · <span class="muted">${PAYMENT_METHODS[r.method]?.label}</span>` : ''}</td>
        <td data-label="مدين" class="num">${r.debit ? formatMoney(r.debit) : ''}</td>
        <td data-label="دائن" class="num">${r.credit ? formatMoney(r.credit) : ''}</td>
        <td data-label="الرصيد" class="num"><strong>${formatMoney(r.balance)}</strong></td>
      </tr>`)}</tbody>
    </table></div>` : html`<div class="card">${emptyState({ icon: 'scroll-text', title: 'لا توجد حركات بعد' })}</div>`);

  /** Loyalty points: every movement, newest first; the Admin can add or take points. */
  const pointsMarkup = () => html`
    <div class="stack-sm">
      ${isAdmin() ? html`<div><button type="button" class="btn btn--soft btn--sm" data-adjust-points>${ico('pencil', { size: 16 })} إضافة / خصم نقاط</button></div>` : ''}
      ${pts.entries.length ? html`<ul class="list">${pts.entries.map((e) => html`<li class="list__item">
        <span class="list__main"><span class="list__title">${LOYALTY_KINDS[e.kind] ?? e.kind}${e.note ? html` — ${keep(e.note)}` : ''}</span>
          <span class="list__meta">${formatDateTime(e.at)}${e.userName ? ` · ${e.userName}` : ''}${e.expiresAt && e.points > 0 ? html` · ${tr`تنتهي ${formatDate(e.expiresAt)}`}` : ''}</span></span>
        <strong class="num ltr" style="color: ${e.points > 0 ? 'var(--c-success)' : 'var(--c-danger)'}">${e.points > 0 ? '+' : ''}${digits(e.points)}</strong></li>`)}</ul>`
        : html`<p class="muted">لم يكسب المريض نقاطًا بعد.</p>`}
    </div>`;

  const load = async () => { [acc, unbilled, pts] = await Promise.all([patientAccount(p.id), uninvoicedItems(p.id), loyaltyOn() ? pointsOf(p.id) : null]); draw(); };

  body.addEventListener('change', (e) => {
    const t = /** @type {HTMLInputElement} */ (e.target);
    if (t.name === 'accView') { view = t.value; draw(); }
  }, { signal });
  on(body, 'click', '[data-new-invoice]', () => openInvoiceDialog(p.id), { signal });
  on(body, 'click', '[data-statement]', async () => { const { openStatementDialog } = await import('./print-file.js'); openStatementDialog(p); }, { signal });
  on(body, 'click', '[data-apply-credit]', async () => {
    const settled = await applyCreditToOpenInvoices(p.id);
    if (settled.length) toastSuccess(tr`تم خصم ${formatMoney(settled.reduce((n, x) => n + x.amount, 0))} من ${settled.map((x) => formatInvoiceNo(x.number)).join('، ')}`);
  }, { signal });
  on(body, 'click', '[data-pay]', () => openPaymentDialog({ patientId: p.id }), { signal });
  on(body, 'click', '[data-pay-inv]', (_, b) => openPaymentDialog({ patientId: p.id, invoiceId: b.dataset.payInv }), { signal });
  on(body, 'click', '[data-print-inv]', (_, b) => choosePrintSize(b, (size) => printInvoice(b.dataset.printInv, size)), { signal });
  on(body, 'click', '[data-print-pay]', (_, b) => choosePrintSize(b, (size) => printReceipt(b.dataset.printPay, size)), { signal });
  on(body, 'click', '[data-void-pay]', (_, b) => voidPaymentFlow(acc.payments.find((x) => x.id === b.dataset.voidPay)), { signal });
  on(body, 'click', '[data-inv-menu]', (_, b) => {
    const inv = acc.invoices.find((x) => x.id === b.dataset.invMenu);
    openMenu(b, { items: [
      ...(perm.create && (inv.status === 'open' || inv.status === 'partial') ? [{ label: inv.installments?.length ? 'تعديل جدول الأقساط' : 'تقسيط المتبقي', icon: 'calendar-days', onSelect: () => editInstallmentsDialog(inv) }] : []),
      ...(perm.void && inv.status !== 'void' ? [{ label: 'إبطال الفاتورة', icon: 'circle-x', danger: true, onSelect: () => voidInvoiceFlow(inv) }] : []),
    ] });
  }, { signal });

  on(body, 'click', '[data-adjust-points]', async () => {
    const res = await openModal({
      title: 'إضافة / خصم نقاط', icon: 'sparkles',
      body: html`<div class="stack">
        <label class="field"><span class="field__label">عدد النقاط (بالسالب للخصم)</span><input class="input input--ltr" name="points" inputmode="numeric" placeholder="50 أو ‎-50"></label>
        <label class="field"><span class="field__label">السبب<span class="req">*</span></span><input class="input" name="reason" placeholder="مثال: تقييم على جوجل"></label>
        <span class="field__error" id="adj-err" role="alert"></span></div>`,
      actions: [{ label: 'حفظ', value: 'save', variant: 'primary' }, { label: 'إلغاء', value: null }],
      async beforeClose(v, d) {
        if (v !== 'save') return true;
        try {
          await adjustPoints(p.id, Number(normalizeDigits(d.querySelector('[name="points"]').value).replace(/[^0-9-]/g, '')), d.querySelector('[name="reason"]').value);
          return true;
        } catch (err) { d.querySelector('#adj-err').textContent = t(err.message); return false; }
      },
    });
    if (res === 'save') toastSuccess('تم تعديل النقاط');
  }, { signal });
  const off = onEvent('data:changed', ({ store }) => { if (['invoices', 'payments', 'treatmentItems', 'loyalty'].includes(store)) load(); });
  await load();
  return off;
}
