/** «خامات الزيارة»: what every finished visit takes from stock, once per visit. */
import { html, ico, render } from '../../core/dom.js';
import { digits } from '../../core/format.js';
import { normalizeDigits } from '../../core/text.js';
import { toastSuccess, toastError } from '../../components/toast.js';
import { listItems, unitLabel, visitSupplies, saveVisitSupplies } from '../../services/inventory.js';
import { tr } from '../../core/i18n.js';

const num = (v) => Number(normalizeDigits(String(v ?? '')).replace(',', '.'));

/** @param {HTMLElement} body @param {{ canEdit: boolean, signal: AbortSignal }} opts */
export async function mountVisitSupplies(body, { canEdit, signal }) {
  const items = await listItems();
  const byId = new Map(items.map((i) => [i.id, i]));
  // a line whose item was deleted or stopped deducts nothing: leave it out
  let lines = (await visitSupplies()).filter((l) => byId.has(l.itemId)).map((l) => ({ ...l }));

  const covers = (l) => {
    const item = byId.get(l.itemId);
    if (!item || !(num(l.qty) > 0)) return '';
    const n = Math.max(0, Math.floor(item.qty / num(l.qty) + 1e-9));
    return html`<span class="badge badge--${n < 1 ? 'danger' : n <= 50 ? 'warning' : 'success'}">${n < 1 ? 'نفد' : tr`يكفي ${digits(n)} زيارة`}</span>`;
  };

  const draw = () => render(body, html`
    <section class="card">
      <div class="card__header"><div class="card__heading"><h2 class="card__title">خامات الزيارة</h2>
        <p class="card__subtitle">تُخصم مرة واحدة تلقائيًا لما الزيارة تخلص، وترجع لو رجّعت حالة الموعد</p></div></div>
      <div class="card__body stack">
        ${lines.length ? html`<ul class="list visit-supplies">${lines.map((l, i) => html`<li class="list__item visit-supplies__row">
          <select class="select" data-v-item="${i}" aria-label="الصنف" ${canEdit ? '' : 'disabled'}><option value="">اختر الصنف…</option>${items.map((it) => html`<option value="${it.id}" ${it.id === l.itemId ? 'selected' : ''}>${it.name}</option>`)}</select>
          <span class="visit-supplies__qty"><input class="input input--ltr" data-v-qty="${i}" value="${l.qty ?? ''}" inputmode="decimal" aria-label="الكمية" ${canEdit ? '' : 'disabled'}>
            <span class="muted text-sm">${unitLabel(byId.get(l.itemId)?.unit)}</span></span>
          <span class="visit-supplies__covers" data-v-covers="${i}">${covers(l)}</span>
          ${canEdit ? html`<button type="button" class="btn btn--ghost btn--icon btn--sm" data-v-rm="${i}" aria-label="حذف">${ico('x', { size: 16 })}</button>` : ''}
        </li>`)}</ul>` : html`<p class="muted">القائمة فارغة، ولا يُخصم شيء مع الزيارات.</p>`}
        ${canEdit ? html`<div class="row"><button type="button" class="btn" data-v-add ${items.length ? '' : 'disabled'}>${ico('plus', { size: 18 })} مادة</button>
          <button type="button" class="btn btn--primary" data-v-save>${ico('save', { size: 18 })} حفظ</button></div>` : ''}
        <p class="subtle text-sm">خامات كل إجراء (البنج، الكمبوزيت…) تُحدد من «الإجراءات والأسعار» وتُخصم عند «تم».</p>
      </div>
    </section>`);

  body.addEventListener('change', (e) => {
    const t = /** @type {HTMLInputElement} */ (e.target);
    if (t.dataset.vItem !== undefined) { lines[Number(t.dataset.vItem)].itemId = t.value; draw(); }
  }, { signal });
  body.addEventListener('input', (e) => {
    const t = /** @type {HTMLInputElement} */ (e.target);
    if (t.dataset.vQty === undefined) return;
    const i = Number(t.dataset.vQty);
    lines[i].qty = t.value;
    render(body.querySelector(`[data-v-covers="${i}"]`), html`${covers(lines[i])}`);
  }, { signal });
  body.addEventListener('click', async (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.closest('[data-v-add]')) { lines.push({ itemId: '', qty: 1 }); draw(); }
    const rm = /** @type {HTMLElement} */ (t.closest('[data-v-rm]'));
    if (rm) { lines.splice(Number(rm.dataset.vRm), 1); draw(); }
    if (t.closest('[data-v-save]')) {
      try { lines = (await saveVisitSupplies(lines.map((l) => ({ itemId: l.itemId, qty: num(l.qty) })))).map((l) => ({ ...l })); draw(); toastSuccess('تم حفظ خامات الزيارة'); }
      catch (err) { toastError(err.message); }
    }
  }, { signal });
  draw();
}
