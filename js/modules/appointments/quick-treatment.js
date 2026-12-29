/**
 * Quick "add procedure" — from an appointment or straight from a patient (file / list card):
 * the patient's dental chart and the procedure list in one window. Tap teeth (or a surface), pick the procedure, «إضافة» — the item joins
 * the active treatment plan, is linked to this visit, and (by default) starts right away so
 * its charge shows in the day's invoices. «إضافة وإجراء آخر» keeps the window open.
 * Users who may issue invoices get one unpaid invoice for everything started in the window,
 * issued when it closes; the payment is recorded later by whoever collects it.
 * Opened from a patient, the work is linked to their visit today if they have one.
 */
import { html, ico, render } from '../../core/dom.js';
import { formatMoney, digits, todayISO, toPiasters, piastersToInput } from '../../core/format.js';
import { sortTeeth, toothName, DENTITIONS } from '../../core/teeth.js';
import { CONDITION } from '../../core/chart-conditions.js';
import { normalizeDigits } from '../../core/text.js';
import { repos } from '../../data/index.js';
import { odontogram, archTeeth, archButtons } from '../../components/odontogram.js';
import { openModal } from '../../components/modal.js';
import { toast, toastSuccess, toastError } from '../../components/toast.js';
import { can } from '../../core/permissions.js';
import { getChart } from '../../services/chart.js';
import { ensureActivePlan, addItems, setItemStatus, listItems, listPlans, plannedByTooth, itemMath, chargedPerTooth } from '../../services/treatment.js';
import { loadCatalog } from '../../services/procedures.js';
import { getPatient } from '../../services/patients.js';
import { issueUnpaidInvoice, formatInvoiceNo } from '../../services/billing.js';
import { defaultDentition } from '../patients/tab-chart.js';
import { tr, t as tl } from '../../core/i18n.js';

/** The patient's visit today (not cancelled / no-show), if any. */
async function visitToday(patientId) {
  const today = todayISO();
  return (await repos.appointments.findBy('patientId', patientId))
    .filter((a) => a.date === today && a.status !== 'cancelled' && a.status !== 'no_show')
    .sort((a, b) => a.startMin - b.startMin)[0] ?? null;
}

/**
 * @param {{ patientId: string, appt?: object|null }} target  appt: the visit the work belongs to
 *   (omitted → today's visit of the patient, when there is one)
 * @returns {Promise<number>} how many items were added
 */
export async function openQuickTreatment({ patientId, appt }) {
  appt = appt === undefined ? await visitToday(patientId) : appt;
  const patient = await getPatient(patientId);
  const [{ state }, catalog, items, plans] = await Promise.all([getChart(patientId), loadCatalog({ includeInactive: false }), listItems(patientId), listPlans(patientId)]);
  const all = catalog.flatMap((c) => c.procedures);
  // price: piasters per item (per tooth for per-tooth procedures); discount: amount on the whole, or %
  const ui = { dentition: defaultDentition(patient), selected: new Set(), surfaces: new Set(), procedureId: '', start: true, price: 0, discountType: 'amount', discount: 0 };
  let planned = plannedByTooth(items, plans);
  let added = 0;
  const canInvoice = can('billing', 'create');
  const billed = []; // started here: they go on one invoice when the window closes
  let caseType = ''; // an ortho / implant procedure was added: offer its follow-up file after

  const proc = () => all.find((p) => p.id === ui.procedureId);
  const chart = () => odontogram({ dentition: ui.dentition, state, planned, selected: ui.selected, selectedSurfaces: ui.surfaces });
  const selection = () => {
    const teeth = sortTeeth([...ui.selected]);
    const p = proc();
    return html`${teeth.length
      ? html`<span class="qt__teeth">${ico('tooth', { size: 16 })} ${teeth.length === 1 ? toothName(teeth[0]) : tr`${digits(teeth.length)} أسنان: ${teeth.join('، ')}`}${ui.surfaces.size ? html` · <span class="ltr">${[...ui.surfaces].join('')}</span>` : ''}</span>
        <button type="button" class="link-btn" data-qt-clear>مسح الاختيار</button>`
      : html`<span class="muted text-sm">اضغط على السن (أو على سطح منه). اتركه بدون اختيار للإجراءات العامة مثل التنظيف.</span>`}
      ${p ? html`<span class="qt__price">${p.name}: <strong>${formatMoney(totals().total)}</strong>${totals().discount ? html` <span class="muted text-sm">بعد خصم ${formatMoney(totals().discount)}</span>` : ''}</span>` : ''}`;
  };
  /** How many items this adds (one per tooth for per-tooth procedures). */
  const perTooth = () => chargedPerTooth(proc(), [...ui.selected]);
  const count = () => (perTooth() ? Math.max(1, ui.selected.size) : 1);
  const totals = () => {
    const gross = ui.price * count();
    const discount = ui.discountType === 'percent' ? Math.round((gross * Math.min(100, ui.discount)) / 100) : Math.min(gross, ui.discount);
    return { gross, discount, total: gross - discount };
  };
  const priceFields = () => {
    const p = proc();
    if (!p) return '';
    return html`<div class="qt__money">
      <label class="field"><span class="field__label">السعر${perTooth() ? ' (للسن)' : ''} ج.م</span>
        <input class="input input--ltr" id="qt-price" inputmode="decimal" value="${piastersToInput(ui.price)}" placeholder="0"></label>
      <div class="field"><span class="field__label">خصم${perTooth() && ui.selected.size > 1 && ui.discountType === 'amount' ? ' (على الإجمالي)' : ''}</span>
        <div class="qt__discount">
          <input class="input input--ltr" id="qt-discount" inputmode="decimal" value="${ui.discount ? (ui.discountType === 'percent' ? ui.discount : piastersToInput(ui.discount)) : ''}" placeholder="0" aria-label="قيمة الخصم">
          <div class="segmented" role="radiogroup" aria-label="نوع الخصم">
            <label><input type="radio" name="qt-dtype" value="amount" ${ui.discountType === 'amount' ? 'checked' : ''}><span>ج.م</span></label>
            <label><input type="radio" name="qt-dtype" value="percent" ${ui.discountType === 'percent' ? 'checked' : ''}><span>%</span></label>
          </div>
        </div></div>
    </div>`;
  };

  /** What is already on this window's invoice (after «إضافة وإجراء آخر»). */
  const pending = () => (billed.length ? html`<div class="qt__bill" role="status">
      <span class="qt__bill-head">${ico('receipt', { size: 18 })} في فاتورة هذه الزيارة</span>
      <ul>${billed.map((b) => html`<li><span>${b.name}${b.teeth.length ? html` <span class="ltr subtle">${b.teeth.length <= 6 ? b.teeth.join(',') : `×${digits(b.teeth.length)}`}</span>` : ''}</span><strong>${formatMoney(b.total)}</strong></li>`)}</ul>
      <span class="qt__bill-total"><span>الإجمالي</span><strong>${formatMoney(billed.reduce((n, b) => n + b.total, 0))}</strong></span>
      <span class="muted text-sm">${billed.some((b) => b.total > 0) ? 'تصدر الفاتورة بدون أي دفعة عند إغلاق النافذة.' : 'السعر صفر: لن تصدر فاتورة إلا إذا أضفت إجراءً بسعر.'}</span>
    </div>` : '');
  const addLabel = () => (canInvoice && ui.start ? 'إضافة وإصدار الفاتورة' : 'إضافة');

  const body = html`
    <div class="qt">
      <div id="qt-bill"></div>
      <div class="row row--between">
        <div class="segmented" role="radiogroup" aria-label="نوع الأسنان">
          ${Object.entries(DENTITIONS).map(([k, d]) => html`<label><input type="radio" name="qt-dent" value="${k}" ${ui.dentition === k ? 'checked' : ''}><span>${d.label}</span></label>`)}
        </div>
      </div>
      ${archButtons()}
      <div class="odo-wrap qt__chart" id="qt-chart">${chart()}</div>
      <div class="qt__sel" id="qt-sel">${selection()}</div>
      <div class="field">
        <label class="field__label" for="qt-proc">الإجراء<span class="req">*</span></label>
        <select class="select" id="qt-proc">
          <option value="">اختر الإجراء…</option>
          ${catalog.map((cat) => html`<optgroup label="${cat.name}">${cat.procedures.map((p) => html`<option value="${p.id}">${p.name}${p.price ? ` — ${formatMoney(p.price)}` : ''}</option>`)}</optgroup>`)}
        </select>
      </div>
      <div id="qt-money">${priceFields()}</div>
      <label class="check"><input type="checkbox" id="qt-start" checked> <span>${canInvoice
        ? html`ابدأ العلاج وأصدر الفاتورة الآن <span class="muted text-sm">(غير مدفوعة، ويُسجَّل الدفع عليها بعد ذلك)</span>`
        : html`ابدأ العلاج الآن <span class="muted text-sm">(يظهر حسابه فورًا في «فواتير اليوم»)</span>`}</span></label>
    </div>`;

  const add = async (d) => {
    const p = proc();
    const teeth = sortTeeth([...ui.selected]);
    if (!p) { toastError('اختر الإجراء'); d.querySelector('#qt-proc').focus(); return false; }
    if (p.perTooth && !teeth.length) { toastError('هذا الإجراء لكل سن: اختر السن من الخريطة'); return false; }
    try {
      const plan = await ensureActivePlan(patientId);
      const surfaces = CONDITION[p.chartEffect]?.surface ? [...ui.surfaces] : [];
      // A discount in pounds covers the whole addition: split it over the items (per tooth).
      const n = chargedPerTooth(p, teeth) ? teeth.length : 1;
      const per = ui.discountType === 'amount' ? Array.from({ length: n }, (_, i) => {
        const each = Math.floor(Math.min(ui.discount, ui.price * n) / n);
        return each + (i === 0 ? Math.min(ui.discount, ui.price * n) - each * n : 0);
      }) : ui.discount;
      const created = await addItems(plan.id, { procedure: p, teeth, surfaces, unitPrice: ui.price, discountType: ui.discountType, discountValue: per });
      if (appt) {
        const cur = await repos.appointments.get(appt.id, { includeDeleted: true });
        await repos.appointments.update(appt.id, {
          treatmentItemIds: [...(cur.treatmentItemIds ?? []), ...created.map((i) => i.id)],
          procedureIds: [...new Set([...(cur.procedureIds ?? []), p.id])],
          procedureNames: [...new Set([...(cur.procedureNames ?? []), p.name])],
        });
      }
      if (ui.start) for (const i of created) await setItemStatus(i.id, 'in_progress');
      added += created.length;
      if (p.chartEffect === 'braces') caseType = 'ortho';
      if (p.chartEffect === 'implant') caseType = 'implant';
      const total = created.reduce((s, i) => s + itemMath(i).total, 0);
      if (ui.start && canInvoice) billed.push({ ids: created.map((i) => i.id), name: p.name, teeth, total });
      // a whole arch or mouth: the count, not 28 numbers
      const where = !teeth.length ? '' : teeth.length <= 6 ? tr` على ${teeth.join('، ')}` : teeth.length <= 10 ? tr` على ${digits(teeth.length)} أسنان` : tr` على ${digits(teeth.length)} سنًا`;
      toastSuccess(tr`أُضيف «${p.name}»${where} — ${formatMoney(total)}${ui.start ? ' وبدأ العلاج' : ''}`);
      return true;
    } catch (err) { toastError(err.message); return false; }
  };

  await openModal({
    title: canInvoice ? tr`إضافة إجراء وإصدار فاتورة — ${patient?.name ?? appt?.patientName ?? ''}` : tr`إضافة إجراء — ${patient?.name ?? appt?.patientName ?? ''}`,
    icon: 'tooth',
    size: 'lg',
    body,
    actions: [
      { label: addLabel(), value: 'add', variant: 'primary' },
      { label: 'إضافة وإجراء آخر', value: 'more' },
      { label: 'إغلاق', value: null },
    ],
    onOpen(d) {
      const redraw = () => {
        render(d.querySelector('#qt-chart'), chart());
        render(d.querySelector('#qt-sel'), selection());
        if (proc()) render(d.querySelector('#qt-money'), priceFields()); // "(للسن)" / "(على الإجمالي)" follow the teeth
      };
      // On a phone the chart is wider than the screen: start at the middle (between 11 and 21).
      const wrap = d.querySelector('#qt-chart');
      requestAnimationFrame(() => { wrap.scrollLeft = (wrap.scrollWidth - wrap.clientWidth) / 2; });
      d.addEventListener('click', (e) => {
        const t = /** @type {Element} */ (e.target);
        if (t.closest('[data-qt-clear]')) { ui.selected.clear(); ui.surfaces.clear(); redraw(); return; }
        const arch = t.closest('[data-select-arch]');
        if (arch) { ui.selected = new Set(archTeeth(ui.dentition, arch.dataset.selectArch, state)); ui.surfaces.clear(); redraw(); return; }
        const g = t.closest('[data-tooth]');
        if (!g) return;
        const tooth = Number(g.getAttribute('data-tooth'));
        const surf = t.closest('[data-surface]');
        if (surf) {
          ui.selected.add(tooth);
          const s = surf.getAttribute('data-surface');
          if (ui.surfaces.has(s)) ui.surfaces.delete(s); else ui.surfaces.add(s);
        } else if (ui.selected.has(tooth)) ui.selected.delete(tooth);
        else ui.selected.add(tooth);
        if (!ui.selected.size) ui.surfaces.clear();
        redraw();
      });
      // Price and discount update the total as they are typed.
      d.addEventListener('input', (e) => {
        const t = /** @type {HTMLInputElement} */ (e.target);
        if (t.id === 'qt-price') ui.price = toPiasters(t.value) || 0;
        else if (t.id === 'qt-discount') ui.discount = ui.discountType === 'percent' ? Math.min(100, Math.max(0, Number(normalizeDigits(t.value).replace(/[^\d.]/g, '')) || 0)) : toPiasters(t.value) || 0;
        else return;
        render(d.querySelector('#qt-sel'), selection());
      });
      d.addEventListener('change', (e) => {
        const t = /** @type {HTMLInputElement} */ (e.target);
        if (t.id === 'qt-proc') {
          ui.procedureId = t.value;
          ui.price = proc()?.price ?? 0; ui.discount = 0; ui.discountType = 'amount';
          render(d.querySelector('#qt-money'), priceFields());
          render(d.querySelector('#qt-sel'), selection());
        }
        if (t.name === 'qt-dtype') { ui.discountType = t.value; ui.discount = 0; render(d.querySelector('#qt-money'), priceFields()); render(d.querySelector('#qt-sel'), selection()); }
        if (t.id === 'qt-start') { ui.start = t.checked; d.querySelector('[data-action-index="0"]').textContent = tl(addLabel()); }
        if (t.name === 'qt-dent') { ui.dentition = t.value; redraw(); }
      });
    },
    async beforeClose(v, d) {
      if (v !== 'add' && v !== 'more') return true;
      if (v === 'add' && !proc() && billed.length) return true; // nothing more to add: close and issue
      const ok = await add(d);
      if (!ok) return false;
      if (v === 'add') return true;
      // keep the window open for the next procedure
      ui.selected.clear(); ui.surfaces.clear(); ui.procedureId = ''; ui.price = 0; ui.discount = 0; ui.discountType = 'amount';
      render(d.querySelector('#qt-money'), '');
      render(d.querySelector('#qt-bill'), pending());
      planned = plannedByTooth(await listItems(patientId), await listPlans(patientId));
      /** @type {HTMLSelectElement} */ (d.querySelector('#qt-proc')).value = '';
      render(d.querySelector('#qt-chart'), chart());
      render(d.querySelector('#qt-sel'), selection());
      return false;
    },
  });
  // However the window was closed: what was recorded here is invoiced, once.
  if (billed.length) {
    try {
      const inv = await issueUnpaidInvoice(patientId, billed.flatMap((b) => b.ids));
      if (inv) toastSuccess(inv.paid
        ? tr`صدرت ${formatInvoiceNo(inv.number)} بمبلغ ${formatMoney(inv.total)} — خُصم منها الرصيد المقدم ${formatMoney(inv.paid)} والمتبقي ${formatMoney(inv.remaining)}`
        : tr`صدرت ${formatInvoiceNo(inv.number)} بمبلغ ${formatMoney(inv.total)} — غير مدفوعة`);
      else toast('لم تصدر فاتورة لأن السعر صفر.', { type: 'info' });
    } catch (err) { toastError(tr`أُضيف الإجراء لكن لم تصدر الفاتورة: ${err.message}`); }
  }
  if (caseType && can('treatment', 'edit')) offerCaseFile(patient, caseType);
  return added;
}

/** After an ortho / implant procedure: «فتح ملف المتابعة» when the patient has none open. */
async function offerCaseFile(patient, type) {
  const { noOpenCase, openCases } = await import('../patients/case-dialogs.js');
  if (!patient || !(await noOpenCase(patient.id, type))) return;
  toast(type === 'ortho' ? 'حالة تقويم جديدة؟ افتح ملف المتابعة لتسجيل الخطة والزيارات.' : 'حالة زراعة جديدة؟ افتح ملف المتابعة لتسجيل الزرعات والمواعيد.', {
    type: 'info', duration: 12000,
    action: { label: 'فتح ملف المتابعة', onClick: () => openCases(patient, { start: type }) },
  });
}
