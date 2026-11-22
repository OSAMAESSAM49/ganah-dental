/** Loyalty points program («برنامج الولاء»): on/off and its rules (Admin). */
import { html, ico, render, formData, showFieldErrors } from '../../core/dom.js';
import { formatMoney, digits, toPiasters, piastersToInput } from '../../core/format.js';
import { normalizeDigits } from '../../core/text.js';
import { isAdmin } from '../../core/permissions.js';
import { getSettings, updateSettings } from '../../data/settings.js';
import { textField } from '../../components/form.js';
import { toastSuccess } from '../../components/toast.js';
import { tr } from '../../core/i18n.js';

const int = (v) => Number(normalizeDigits(String(v ?? '')).trim());

/** «مريض دفع 2,000 ج.م يكسب 200 نقطة = 100 ج.م خصم». */
function example(cfg) {
  const paid = 200000;
  const points = Math.floor(paid / cfg.earnEvery);
  return tr`مريض دفع ${formatMoney(paid)} يكسب ${digits(points)} نقطة = ${formatMoney(points * cfg.pointValue)} خصم على زيارة قادمة (حوالي ${digits(Math.round((cfg.pointValue / cfg.earnEvery) * 1000) / 10)}٪ من المدفوع).`;
}

export async function renderTab({ body, signal }) {
  const edit = isAdmin();
  const draw = () => {
    const cfg = getSettings('loyalty');
    render(body, html`
      <form class="stack" id="loyalty-form" novalidate>
        <section class="card">
          <div class="card__body stack">
            <label class="check" style="font-size: var(--fs-lg)"><input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''} ${edit ? '' : 'disabled'}> ${ico('sparkles', { size: 18 })} تفعيل برنامج نقاط الولاء</label>
            <p class="muted">المريض يكسب نقاط على كل مبلغ يدفعه، ويستخدمها خصمًا في زيارة قادمة. النقاط ليست فلوس: لا تُرد ولا تُحوَّل.</p>
            <div class="alert alert--info">${ico('info')}<div class="alert__content"><div class="alert__body" id="loyalty-example">${example(cfg)}</div></div></div>
          </div>
        </section>
        <section class="card">
          <div class="card__header"><div class="card__heading"><h2 class="card__title">الكسب والاستخدام</h2></div></div>
          <div class="card__body">
            <div class="form-grid">
              ${textField({ name: 'earnEvery', label: 'نقطة واحدة لكل (ج.م مدفوعة)', value: piastersToInput(cfg.earnEvery), ltr: true, inputmode: 'decimal' })}
              ${textField({ name: 'pointValue', label: 'قيمة النقطة عند الاستخدام (ج.م)', value: piastersToInput(cfg.pointValue), ltr: true, inputmode: 'decimal' })}
            </div>
            <div class="form-grid">
              ${textField({ name: 'minRedeem', label: 'أقل عدد نقاط للاستخدام', value: cfg.minRedeem, ltr: true, inputmode: 'numeric' })}
              ${textField({ name: 'maxPercent', label: 'أقصى نسبة من الفاتورة تُدفع بالنقاط (%)', value: cfg.maxPercent, ltr: true, inputmode: 'numeric' })}
            </div>
            ${textField({ name: 'expiryMonths', label: 'صلاحية النقاط (شهور من يوم كسبها)', value: cfg.expiryMonths, ltr: true, inputmode: 'numeric', hint: 'الأقدم يُستخدم أولًا' })}
          </div>
        </section>
        <section class="card">
          <div class="card__header"><div class="card__heading"><h2 class="card__title">دعوة مريض جديد</h2>
            <p class="card__subtitle">تُمنح بعد أن يدفع المريض الجديد المبلغ المحدد، مرة واحدة فقط</p></div></div>
          <div class="card__body">
            <div class="form-grid">
              ${textField({ name: 'referrerBonus', label: 'نقاط للمريض اللي دعاه', value: cfg.referrerBonus, ltr: true, inputmode: 'numeric' })}
              ${textField({ name: 'referredBonus', label: 'نقاط ترحيب للمريض الجديد', value: cfg.referredBonus, ltr: true, inputmode: 'numeric' })}
            </div>
            ${textField({ name: 'referralMinPayment', label: 'بعد ما يدفع المريض الجديد (ج.م)', value: piastersToInput(cfg.referralMinPayment), ltr: true, inputmode: 'decimal' })}
          </div>
        </section>
        ${edit ? html`<div><button type="submit" class="btn btn--primary">${ico('save', { size: 18 })} حفظ</button></div>` : html`<p class="muted">تعديل البرنامج لمدير النظام فقط.</p>`}
      </form>`);
    if (!edit) body.querySelectorAll('input').forEach((i) => { /** @type {HTMLInputElement} */ (i).disabled = true; });
  };
  draw();

  const read = (form) => {
    const d = formData(form);
    const money = (v) => toPiasters(v);
    return {
      enabled: !!d.enabled,
      earnEvery: money(d.earnEvery), pointValue: money(d.pointValue),
      minRedeem: int(d.minRedeem), maxPercent: int(d.maxPercent), expiryMonths: int(d.expiryMonths),
      referrerBonus: int(d.referrerBonus), referredBonus: int(d.referredBonus), referralMinPayment: money(d.referralMinPayment),
    };
  };
  const errorsOf = (v) => ({
    earnEvery: v.earnEvery > 0 ? '' : 'أدخل مبلغًا أكبر من صفر',
    pointValue: v.pointValue > 0 ? '' : 'أدخل مبلغًا أكبر من صفر',
    minRedeem: Number.isInteger(v.minRedeem) && v.minRedeem >= 1 ? '' : 'رقم صحيح من 1',
    maxPercent: Number.isInteger(v.maxPercent) && v.maxPercent >= 1 && v.maxPercent <= 100 ? '' : 'من 1 إلى 100',
    expiryMonths: Number.isInteger(v.expiryMonths) && v.expiryMonths >= 1 && v.expiryMonths <= 60 ? '' : 'من 1 إلى 60',
    referrerBonus: Number.isInteger(v.referrerBonus) && v.referrerBonus >= 0 ? '' : 'رقم صحيح',
    referredBonus: Number.isInteger(v.referredBonus) && v.referredBonus >= 0 ? '' : 'رقم صحيح',
    referralMinPayment: v.referralMinPayment >= 0 ? '' : 'أدخل مبلغًا صحيحًا',
  });

  body.addEventListener('input', (e) => {
    const form = /** @type {HTMLFormElement} */ (/** @type {HTMLElement} */ (e.target).closest('form'));
    if (!form) return;
    const v = read(form);
    if (v.earnEvery > 0 && v.pointValue > 0) render(form.querySelector('#loyalty-example'), example(v));
  }, { signal });

  body.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!edit) return;
    const form = /** @type {HTMLFormElement} */ (e.target);
    const v = read(form);
    if (!showFieldErrors(form, errorsOf(v))) return;
    await updateSettings('loyalty', v);
    toastSuccess(v.enabled ? 'تم الحفظ — البرنامج مفعّل' : 'تم الحفظ');
    draw();
  }, { signal });
}
