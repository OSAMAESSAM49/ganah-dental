/**
 * Dashboard for one day (today by default; ?day=YYYY-MM-DD moves backwards or forwards
 * without limit): the day's appointments and patient flow, collections, net, new patients,
 * the day's invoices with what still needs collecting, plus things that need attention now,
 * the 12-month cash chart and system status.
 * Each card shows only when the user may view its module and the Admin has not hidden it
 * for that user (core/dashboard-cards.js).
 */
import { html, ico, render, on, toElement } from '../../core/dom.js';
import { formatBytes, formatMoney, formatDate, formatDateTime, digits, todayISO, toISODate, parseDateInput } from '../../core/format.js';
import { getAdapter, repos } from '../../data/index.js';
import { getSettings } from '../../data/settings.js';
import { emptyState } from '../../components/states.js';
import { dateField, enhanceDateFields } from '../../components/date-field.js';
import { can, isAdmin, seesFinanceHistory } from '../../core/permissions.js';
import { balanceMark, loadBalances } from '../../components/balance-mark.js';
import { getPref, setPref } from '../../core/prefs.js';
import { currentUser } from '../../core/session.js';
import { cardVisible } from '../../core/dashboard-cards.js';
import { backupStatus } from '../../services/backup.js';
import { paymentsBetween, dayBilling, visitAccount, formatInvoiceNo } from '../../services/billing.js';
import { expensesTotal } from '../../services/expenses.js';
import { collectAlerts } from '../../services/alerts.js';
import { financialReport, presetRange, change } from '../../services/reports.js';
import { cloudEnabled } from '../../services/cloud-sync.js';
import { usageItem, loadUsage, cachedUsage } from '../../components/cloud-usage.js';
import { mountChart, wireCharts } from '../../components/chart.js';
import { allPatients } from '../../services/patients.js';
import { listDay, setAppointmentStatus, buildReminders, markReminded, NEXT_STEPS, PREVIOUS } from '../../services/appointments.js';
import { toWhatsAppNumber } from '../../core/validate.js';
import { openAppointmentForm } from '../appointments/appt-form.js';
import { openAppointmentDetails } from '../appointments/appt-details.js';
import { APPT_STATUS, APPT_ACTIONS, INVOICE_STATUS, TREATMENT_STATUS } from '../../core/labels.js';
import { medicalAlerts } from '../../core/medical.js';
import { formatClock, MONTHS, addDays, dayLabel } from '../../core/time.js';
import { href, navigate } from '../../core/router.js';
import { onEvent } from '../../core/bus.js';
import { toastSuccess, toastError } from '../../components/toast.js';
import { tr, inArabicAsync } from '../../core/i18n.js';
import { ownPatientsOnly } from '../../data/scope.js';

const QUICK = { arrived: APPT_ACTIONS.arrived, in_chair: APPT_ACTIONS.in_chair, done: APPT_ACTIONS.done };
const INV_STATUS = Object.fromEntries(Object.entries(INVOICE_STATUS).map(([k, v]) => [k, [v.label, v.tone]]));

function greeting(d = new Date()) {
  const h = d.getHours();
  if (h < 12) return 'صباح الخير';
  if (h < 18) return 'نهارك سعيد';
  return 'مساء الخير';
}

async function systemStatus() {
  const storage = navigator.storage;
  const persisted = (await storage?.persisted?.()) ?? false;
  const { usage, quota } = (await storage?.estimate?.()) ?? {};
  return { dbVersion: getAdapter().version, persisted, usage, quota, offline: !!navigator.serviceWorker?.controller };
}

/** "▲ 12%" pill vs the same weekday of the previous week; up is good unless invert. */
function deltaPill(prev, cur, { invert = false } = {}) {
  const c = change(prev, cur);
  if (c === null) return '';
  const pct = Math.round(Math.abs(c) * 100);
  const title = 'مقارنة بنفس اليوم من الأسبوع السابق';
  if (pct === 0) return html`<span class="delta delta--flat" title="${title}">= 0%</span>`;
  const up = c > 0;
  return html`<span class="delta ${up !== invert ? 'delta--up' : 'delta--down'}" title="${title}">${up ? '▲' : '▼'} ${digits(pct)}%</span>`;
}

const alertItem = ({ icon, tone, title, sub, link }) => html`
  <a class="dash-alert" href="${link}"><span class="dash-alert__icon dash-alert__icon--${tone}">${ico(icon, { size: 20 })}</span>
    <span class="dash-alert__text"><strong>${title}</strong><span class="muted text-sm">${sub}</span></span></a>`;

const kpi = ({ key, icon, tone = '', label, value, meta, link = '', linkLabel = '' }) => html`
  <article class="card span-3" data-dash="${key}" data-kpi>
    <div class="kpi">
      <div class="kpi__head">
        <span class="kpi__icon ${tone ? `kpi__icon--${tone}` : ''}">${ico(icon, { size: 22 })}</span>
        <span class="kpi__label">${label}</span>
        ${link ? html`<a class="round-btn" href="${link}" aria-label="${linkLabel}" title="${linkLabel}">${ico('arrow-up-left', { size: 18 })}</a>` : ''}
      </div>
      <div class="kpi__value">${value}</div>
      <div class="kpi__foot">${meta}</div>
    </div>
  </article>`;

/** «ابدأ هنا»: what the Admin still has to set up, each with the place to do it. */
async function setupSteps() {
  const [clinic, schedule, procedures, users, lastBackupAt] = await Promise.all([
    repos.settings.get('clinic', null), repos.settings.get('schedule', null), repos.procedures.list(),
    repos.users.list(), repos.meta.get('lastBackupAt', null),
  ]);
  return [
    { label: 'بيانات العيادة والشعار', hint: 'تظهر في الفواتير والروشتات', done: !!clinic, link: '#/settings?tab=clinic' },
    { label: 'أيام ومواعيد العمل والكراسي', hint: 'لحجز المواعيد في أوقاتها', done: !!schedule && Object.keys(schedule).length > 0, link: '#/settings?tab=schedule' },
    { label: 'أسعار الإجراءات', hint: 'الأسعار تبدأ صفرًا', done: procedures.some((p) => p.active && p.price > 0), link: '#/procedures' },
    { label: 'حسابات الفريق', hint: 'لكل موظف حسابه وصلاحياته', done: users.filter((u) => u.active !== false).length > 1, link: '#/users' },
    { label: 'ربط السحابة', hint: 'لتعمل كل الأجهزة على نفس البيانات', done: cloudEnabled(), link: '#/settings?tab=cloud' },
    { label: 'أول نسخة احتياطية', hint: 'احفظها خارج الجهاز', done: !!lastBackupAt, link: '#/settings?tab=backup' },
  ];
}

const setupCard = (steps) => {
  const done = steps.filter((s) => s.done).length;
  return html`<section class="card span-12 setup-card" aria-labelledby="setup-title">
    <div class="card__header">
      <div class="card__heading"><h2 class="card__title" id="setup-title">${ico('sparkles', { size: 20 })} ابدأ هنا</h2>
        <p class="card__subtitle">تم ${digits(done)} من ${digits(steps.length)} — بعدها يختفي هذا المربع</p></div>
      <button type="button" class="btn btn--ghost btn--sm" data-hide-setup>إخفاء</button>
    </div>
    <div class="card__body"><ul class="setup-steps">${steps.map((s) => html`<li class="setup-step ${s.done ? 'is-done' : ''}">
      <span class="setup-step__mark">${ico(s.done ? 'circle-check' : 'clock', { size: 20 })}</span>
      <span class="setup-step__text"><strong>${s.label}</strong><span class="muted text-sm">${s.hint}</span></span>
      ${s.done ? '' : html`<a class="btn btn--soft btn--sm" href="${s.link}">ابدأ</a>`}
    </li>`)}</ul></div>
  </section>`;
};

const money = (v) => html`${formatMoney(v, { currency: false })}<small>ج.م</small>`;
const sum = (rows) => rows.reduce((n, p) => n + p.amount, 0);
const localDay = (iso) => toISODate(new Date(iso));

/** "اليوم" · "أمس" · "غدًا" · "الخميس 15 أكتوبر" */
function dayWord(day, today) {
  if (day === today) return 'اليوم';
  if (day === addDays(today, -1)) return 'أمس';
  if (day === addDays(today, 1)) return 'غدًا';
  return dayLabel(day, { year: day.slice(0, 4) !== today.slice(0, 4) });
}

export default {
  title: 'الرئيسية',
  async render({ el, query, signal }) {
    const today = todayISO();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(query.day ?? '') ? query.day : today;
    const word = dayWord(day, today);
    const dayHref = (d) => (d === today ? '#/' : href('/', {}, { day: d }));
    const clinic = getSettings('clinic');
    let me = null;
    // Money cards follow the day shown: only today's, unless this user may see other periods.
    const MONEY = new Set(['collections', 'net', 'invoices']);
    const history = seesFinanceHistory();
    const show = (key) => cardVisible(key, me) && (!MONEY.has(key) || day === today || history);
    const weekAgo = addDays(day, -7);
    let filter = 'all';
    const openAcc = new Set(); // cards whose «الحساب» panel is open

    /* ---------- data ---------- */
    /**
     * Loads the cards' data. After a change only the cards that read the changed stores are
     * worked out again; the rest keep what `prev` had (a payment doesn't redo the calendar).
     * @param {Set<string>|null} changed null = everything
     */
    const load = async (changed = null, prev = {}) => {
      const needs = (...stores) => !changed || stores.some((s) => changed.has(s));
      // Fresh copy: the Admin may have changed this user's cards (possibly on another device).
      if (needs('users') || !me) me = currentUser() ? await repos.users.get(currentUser().id) : null;
      const d = { ...prev };
      if ((show('appointments') || show('patientsList')) && (needs('appointments', 'patients') || !prev.appts)) {
        d.appts = (await listDay(day)).filter((a) => a.status !== 'cancelled');
        d.patientsById = new Map((await allPatients()).map((p) => [p.id, p]));
      }
      if ((show('collections') || show('net')) && (needs('payments', 'expenses') || prev.collections === undefined)) {
        const [cur, prev, exp, expPrev] = await Promise.all([paymentsBetween(day, day), paymentsBetween(weekAgo, weekAgo), expensesTotal(day, day), expensesTotal(weekAgo, weekAgo)]);
        d.collections = sum(cur); d.collectionsPrev = sum(prev); d.paymentsCount = cur.length;
        d.expenses = exp; d.net = d.collections - exp; d.netPrev = d.collectionsPrev - expPrev;
      }
      if (show('newPatients') && (needs('patients') || prev.newPatients === undefined)) {
        const all = await allPatients();
        d.newPatients = all.filter((p) => localDay(p.createdAt) === day).length;
        d.newPrev = all.filter((p) => localDay(p.createdAt) === weekAgo).length;
      }
      if (show('invoices') && (needs('invoices', 'payments', 'treatmentItems', 'appointments', 'patients') || !prev.billing)) d.billing = await dayBilling(day);
      if (show('patientsList')) await loadBalances(); // account marks next to names
      if (show('alerts')) d.alerts = await collectAlerts(can('settings', 'edit') ? await backupStatus() : null);
      if (show('trend') && (needs('payments', 'expenses') || !prev.trend)) d.trend = (await financialReport(...presetRange('last12', today))).series;
      if (show('system')) d.system = await systemStatus();
      if (isAdmin() && !getPref('hideSetupCard', false) && (needs('settings', 'procedures', 'users', 'meta') || prev.setup === undefined)) {
        const steps = await setupSteps();
        d.setup = steps.every((s) => s.done) ? null : steps;
      }
      return d;
    };

    /* ---------- cards ---------- */
    const invoicesCard = (b) => {
      const outstanding = b.invoices.reduce((n, i) => n + i.remaining, 0) + b.uninvoiced.reduce((n, g) => n + g.owed, 0);
      const canCollect = can('billing', 'create');
      return html`<section class="card span-4" aria-labelledby="inv-title" data-dash="invoices">
        <div class="card__header">
          <div class="card__heading">
            <h2 class="card__title" id="inv-title">فواتير ${word} ${b.due ? html`<span class="count-badge" aria-label="${digits(b.due)} بانتظار الدفع">${digits(b.due)}</span>` : ''}</h2>
            <p class="card__subtitle">${b.due ? html`مطلوب تحصيل <strong>${formatMoney(outstanding)}</strong>` : b.invoices.length ? 'كل فواتير اليوم مدفوعة' : 'لا توجد فواتير'}</p>
          </div>
          ${can('billing') ? html`<a class="round-btn" href="${href('/billing', {}, { tab: 'payments', from: day, to: day })}" aria-label="مدفوعات اليوم">${ico('arrow-up-left', { size: 18 })}</a>` : ''}
        </div>
        <div class="card__body">${b.uninvoiced.length || b.invoices.length ? html`<ul class="inv-list">
          ${b.uninvoiced.map((g) => html`<li class="inv-row ${g.owed > 0 ? 'inv-row--new' : ''}">
            <span class="inv-row__main"><a href="${href('/patients/:id', { id: g.patientId }, { tab: 'payments' })}" class="bold">${g.patientName}</a>
              <span class="muted text-sm">${ico('stethoscope', { size: 14 })} ${g.owed > 0 ? 'علاج بدأ ولم يُدفع' : 'علاج بدون فاتورة'}: ${g.items.map((i) => i.procedureName).join('، ')}</span>
              ${g.advance ? html`<span class="muted text-sm">${tr`قيمة العلاج ${formatMoney(g.value)} · مدفوع مقدمًا ${formatMoney(g.advance)}`}</span>` : ''}</span>
            <span class="inv-row__end">${g.owed > 0 ? html`<strong title="المطلوب تحصيله">${formatMoney(g.owed)}</strong>` : html`<span class="badge badge--success">مدفوع مقدمًا</span>`}
              ${canCollect ? html`<button type="button" class="btn ${g.owed > 0 ? 'btn--accent' : 'btn--soft'} btn--sm" data-new-inv="${g.patientId}">${g.owed > 0 ? 'تحصيل' : 'إصدار الفاتورة'}</button>` : g.owed > 0 ? html`<span class="badge badge--danger">بانتظار الفاتورة</span>` : ''}</span>
          </li>`)}
          ${b.invoices.map((i) => html`<li class="inv-row">
            <span class="inv-row__main"><a href="${href('/patients/:id', { id: i.invoice.patientId }, { tab: 'payments' })}" class="bold">${i.invoice.patientName}</a>
              <span class="muted text-sm"><span class="ltr">${formatInvoiceNo(i.invoice.number)}</span> · ${formatMoney(i.total)}${i.invoice.date !== day ? tr` · فاتورة ${formatDate(i.invoice.date)}` : ''}</span></span>
            <span class="inv-row__end">
              <span class="badge badge--dot badge--${INV_STATUS[i.status]?.[1] ?? ''}">${INV_STATUS[i.status]?.[0] ?? i.status}</span>
              ${i.remaining > 0 && canCollect ? html`<button type="button" class="btn btn--soft btn--sm" data-collect="${i.invoice.id}" data-patient="${i.invoice.patientId}">تحصيل ${formatMoney(i.remaining)}</button>` : ''}</span>
          </li>`)}
        </ul>` : emptyState({ icon: 'receipt', title: tr`لا توجد فواتير ${word}`, hint: 'عند انتهاء علاج يظهر هنا حساب المريض حتى تُصدر فاتورته ويُحصَّل.' })}</div>
      </section>`;
    };

    const paint = (d) => {
      render(el, html`
        <header class="page-header">
          <div class="page-header__text">
            <h1 class="page-header__title">${greeting()}، ${currentUser()?.displayName ?? ''} 👋</h1>
            <p class="page-header__sub">${clinic.name}</p>
          </div>
          <div class="page-header__actions">
            ${can('appointments', 'create') ? html`<button type="button" class="btn btn--dark" data-book>${ico('plus')} موعد جديد</button>` : ''}
            ${can('patients', 'create') ? html`<a class="btn" href="#/patients/new">${ico('user-plus')} مريض جديد</a>` : ''}
          </div>
        </header>

        <nav class="day-nav" aria-label="اختيار اليوم">
          <a class="round-btn" href="${dayHref(addDays(day, -1))}" aria-label="اليوم السابق" title="اليوم السابق">${ico('chevron-right', { size: 20 })}</a>
          <div class="day-nav__label">
            <strong>${dayLabel(day, { year: true })}</strong>
            <span class="muted text-sm">${day === today ? 'اليوم' : word === 'أمس' || word === 'غدًا' ? word : day < today ? 'يوم سابق' : 'يوم قادم'}</span>
          </div>
          <a class="round-btn" href="${dayHref(addDays(day, 1))}" aria-label="اليوم التالي" title="اليوم التالي">${ico('chevron-left', { size: 20 })}</a>
          <form class="day-nav__pick" id="day-pick" novalidate>${dateField({ name: 'goto', label: 'اذهب إلى يوم', value: day })}</form>
          ${day !== today ? html`<a class="btn btn--primary btn--sm" href="#/">${ico('calendar-check', { size: 18 })} اليوم</a>` : ''}
        </nav>

        <div class="bento">
          ${d.setup ? setupCard(d.setup) : ''}
          ${show('appointments') ? html`<article class="card card--hero span-3" data-dash="appointments">
            <div class="kpi">
              <div class="kpi__head">
                <span class="kpi__icon">${ico('calendar-check', { size: 22 })}</span>
                <span class="kpi__label">مواعيد ${word}</span>
                <a class="round-btn round-btn--on-hero" href="${href('/appointments', {}, { view: 'day', date: day })}" aria-label="فتح المواعيد">${ico('arrow-up-left', { size: 18 })}</a>
              </div>
              <div class="kpi__value">${digits(d.appts.length)}</div>
              <div class="kpi__foot">${d.appts.some((a) => a.status === 'arrived') ? html`<span class="delta delta--up">${digits(d.appts.filter((a) => a.status === 'arrived').length)} في الانتظار</span>` : ''}<span class="kpi__meta">${d.appts.filter((a) => a.status === 'done').length ? tr`انتهى ${digits(d.appts.filter((a) => a.status === 'done').length)}` : 'اضغط للتقويم'}</span></div>
            </div>
          </article>` : ''}
          ${show('collections') ? kpi({ key: 'collections', icon: 'banknote', tone: 'lime', label: tr`مدفوعات ${word}`, value: money(d.collections), link: can('billing') ? href('/billing', {}, { tab: 'payments', from: day, to: day, by: 'patient' }) : '', linkLabel: 'المدفوعين والمتبقي عليهم', meta: html`${history ? deltaPill(d.collectionsPrev, d.collections) : ''}<span class="kpi__meta">${digits(d.paymentsCount)} عملية دفع · <a href="#/billing?tab=closing">إقفال اليومية</a></span>` }) : ''}
          ${show('net') ? kpi({ key: 'net', icon: 'trending-up', tone: 'success', label: tr`صافي ${word}`, value: money(d.net), meta: html`${history ? deltaPill(d.netPrev, d.net) : ''}<span class="kpi__meta">${ownPatientsOnly() ? '' : html`مصروفات ${formatMoney(d.expenses)}`}${can('reports') ? html` · <a href="#/reports">تقارير الشهر</a>` : ''}</span>` }) : ''}
          ${show('newPatients') ? kpi({ key: 'newPatients', icon: 'user-round', tone: 'info', label: tr`مرضى جدد ${word}`, value: digits(d.newPatients), meta: html`${deltaPill(d.newPrev, d.newPatients)}<span class="kpi__meta"><a href="#/patients">عرض المرضى</a></span>` }) : ''}

          ${show('patientsList') ? html`<section class="card ${show('invoices') ? 'span-8' : 'span-12'}" aria-labelledby="today-title" data-dash="patientsList">
            <div class="card__header">
              <div class="card__heading"><h2 class="card__title" id="today-title">مرضى ${word}</h2></div>
            </div>
            <div class="card__body stack-sm">
              <div class="chips today-chips" id="today-filter" role="group" aria-label="تصفية مرضى ${word}"></div>
              <div id="today-list"></div>
            </div>
          </section>` : ''}
          ${show('invoices') ? invoicesCard(d.billing) : ''}

          ${show('alerts') ? html`<section class="card span-4" aria-labelledby="alerts-title">
            <div class="card__header"><div class="card__heading"><h2 class="card__title" id="alerts-title">يحتاج انتباهك</h2>
              <p class="card__subtitle">${d.alerts.length ? tr`${digits(d.alerts.length)} تنبيه الآن` : 'لا شيء عاجل'}</p></div></div>
            <div class="card__body">${d.alerts.length ? html`<div class="stack-sm">${d.alerts.map(alertItem)}</div>` : emptyState({ icon: 'circle-check', title: 'كل شيء تمام', hint: 'لا متابعات متأخرة ولا أقساط ولا نواقص في المخزون.' })}</div>
          </section>` : ''}

          ${show('trend') ? html`<section class="card ${show('alerts') ? 'span-8' : 'span-12'}" aria-labelledby="trend-title">
            <div class="card__header"><div class="card__heading"><h2 class="card__title" id="trend-title">المقبوضات والمصروفات — آخر 12 شهرًا</h2>
              <p class="card__subtitle">مرّر على العمود لرؤية القيم${can('reports') ? html` · <a href="#/reports?tab=finance&preset=last12">التقرير الكامل</a>` : ''}</p></div></div>
            <div class="card__body"><div class="chart-box" id="trend-chart"></div></div>
          </section>` : ''}

          ${show('system') ? html`<aside class="card card--inverse span-12" aria-labelledby="status-title">
            <div class="card__header"><div class="card__heading">
              <h2 class="card__title" id="status-title">حالة النظام</h2>
              <p class="card__subtitle">${cloudEnabled() ? 'البيانات على هذا الجهاز ومتزامنة مع السحابة' : 'البيانات محفوظة على هذا الجهاز فقط'}</p>
            </div></div>
            <div class="card__body">
              <ul class="list sys-list">
                <li class="list__item">${ico('database', { size: 20 })}<div class="list__main"><span class="list__title">قاعدة البيانات</span><span class="list__meta muted">إصدار المخطط ${digits(d.system.dbVersion)}</span></div><span class="badge badge--success">تعمل</span></li>
                <li class="list__item">${ico('lock', { size: 20 })}<div class="list__main"><span class="list__title">تخزين دائم</span><span class="list__meta muted">${d.system.persisted ? 'المتصفح لن يحذف البيانات تلقائيًا' : 'ثبّت التطبيق لضمان عدم حذف البيانات'}</span></div><span class="badge ${d.system.persisted ? 'badge--success' : 'badge--warning'}">${d.system.persisted ? 'مفعّل' : 'غير مضمون'}</span></li>
                <li class="list__item">${ico('download', { size: 20 })}<div class="list__main"><span class="list__title">العمل بدون إنترنت</span><span class="list__meta muted">${d.system.offline ? 'كل ملفات التطبيق محفوظة على الجهاز' : 'سيكون جاهزًا بعد إعادة التحميل'}</span></div><span class="badge ${d.system.offline ? 'badge--success' : 'badge--info'}">${d.system.offline ? 'جاهز' : 'يُجهَّز'}</span></li>
                <li class="list__item">${ico('save', { size: 20 })}<div class="list__main"><span class="list__title">مساحة هذا الجهاز</span><span class="list__meta muted">بيانات البرنامج في متصفح هذا الجهاز${d.system.quota ? tr` · المتاح ${formatBytes(d.system.quota)}` : ''}</span></div><span class="bold">${formatBytes(d.system.usage)}</span></li>
                ${cloudEnabled() ? usageItem({ usage: cachedUsage(), stale: false }) : ''}
              </ul>
            </div>
          </aside>` : ''}
        </div>`);

      enhanceDateFields(el.querySelector('#day-pick'), signal);
      if (show('trend')) {
        const t = d.trend;
        const monthName = (k) => MONTHS[Number(k.slice(5, 7)) - 1];
        mountChart(el.querySelector('#trend-chart'), {
          labels: t.map((x) => monthName(x.key)), tipLabels: t.map((x) => `${monthName(x.key)} ${digits(x.key.slice(0, 4))}`),
          series: [{ name: 'المقبوضات', values: t.map((x) => x.income) }, { name: 'المصروفات', values: t.map((x) => x.expenses) }],
          format: (v) => formatMoney(v), tick: (v) => { const p = v / 100; return p >= 1e3 ? `${digits(+(p / 1e3).toFixed(1))}K` : digits(Math.round(p)); },
          label: 'المقبوضات والمصروفات آخر 12 شهرًا', height: 220,
        }, signal);
      }
      if (show('patientsList')) drawList(d);
      // Cloud usage needs the internet: fill it in after the page is shown.
      const slot = el.querySelector('[data-cloud-usage]');
      if (slot) loadUsage().then((u) => { if (!signal.aborted && slot.isConnected) slot.replaceWith(toElement(usageItem(u))); });
    };

    const drawList = (d) => {
      const all = d.appts;
      const by = (st) => all.filter((a) => a.status === st);
      const groups = [['all', 'الكل', all], ...['booked', 'arrived', 'in_chair', 'done', 'no_show'].map((k) => [k, APPT_STATUS[k].label, by(k)])]
        .filter(([k, , list]) => k === 'all' || list.length || k === filter);
      render(el.querySelector('#today-filter'), html`${groups.map(([k, label, list]) => html`<button type="button" class="chip" data-filter="${k}" aria-pressed="${String(filter === k)}">${label} <span class="chip__count">${digits(list.length)}</span></button>`)}`);
      const list = groups.find(([k]) => k === filter)[2];
      render(el.querySelector('#today-list'), list.length ? html`<ul class="list">${list.map((a) => {
        const st = APPT_STATUS[a.status];
        const p = d.patientsById.get(a.patientId);
        return html`<li class="today-item" style="--st:${st.color}">
          <span class="today-item__time">${formatClock(a.startMin)}</span>
          <span class="today-item__main"><a href="${href('/patients/:id', { id: a.patientId })}" class="bold">${a.patientName}${balanceMark(a.patientId)}</a>
            <span class="muted text-sm">${a.procedureNames?.length ? a.procedureNames.join('، ') : 'زيارة'}</span></span>
          ${p && medicalAlerts(p).critical.length ? html`<span class="badge badge--danger" title="${medicalAlerts(p).critical.join('، ')}">${ico('triangle-alert', { size: 14 })} تنبيه</span>` : ''}
          <span class="badge badge--dot badge--${st.tone}">${st.label}</span>
          <span class="today-item__actions">
            ${can('appointments', 'edit') && a.status === 'booked' && toWhatsAppNumber(p?.phone) ? html`<button type="button" class="btn btn--whatsapp btn--sm" data-remind="${a.id}"
              title="${a.reminderSentAt ? tr`أُرسل التذكير ${formatDateTime(a.reminderSentAt)}` : 'تذكير بالموعد على واتساب'}">${ico(a.reminderSentAt ? 'circle-check' : 'message-circle', { size: 16 })} تذكير</button>` : ''}
            ${can('appointments', 'edit') ? NEXT_STEPS[a.status].filter((x) => QUICK[x]).map((x) => html`<button type="button" class="btn btn--sm ${x === 'done' ? 'btn--accent' : 'btn--soft'}" data-quick="${x}" data-id="${a.id}">${QUICK[x]}</button>`) : ''}
            ${can('billing') ? html`<button type="button" class="btn btn--ghost btn--sm" data-acc="${a.id}" aria-expanded="${String(openAcc.has(a.id))}">${ico('wallet', { size: 16 })} الحساب</button>` : ''}
            <button type="button" class="btn btn--ghost btn--icon btn--sm" data-appt="${a.id}" aria-label="تفاصيل">${ico('eye', { size: 18 })}</button>
          </span>
          ${can('billing') ? html`<div class="today-acc" data-acc-panel="${a.id}" ${openAcc.has(a.id) ? '' : 'hidden'}></div>` : ''}
        </li>`;
      })}</ul>` : emptyState({ icon: 'calendar-days', title: filter === 'all' ? tr`لا توجد مواعيد ${word}` : 'لا أحد في هذه الحالة الآن', hint: filter === 'all' ? 'احجز موعدًا من زر «موعد جديد» أو من صفحة المواعيد.' : '' }));
      for (const id of openAcc) fillAccount(id).catch((err) => toastError(err.message));
    };

    /** «الحساب» under a card: the visit's treatment, required / paid / remaining, and collecting. */
    const fillAccount = async (id) => {
      const a = data.appts.find((x) => x.id === id);
      const panel = el.querySelector(`[data-acc-panel="${id}"]`);
      if (!a || !panel) return;
      const v = await visitAccount(a.patientId, a.treatmentItemIds ?? []);
      if (signal.aborted || !panel.isConnected) return;
      const canCollect = can('billing', 'create');
      render(panel, html`
        ${v.items.length ? html`<ul class="today-acc__items">${v.items.map((i) => html`<li>
          <span class="grow">${i.procedureName}${i.teeth?.length ? html` <span class="muted text-sm">(<bdi>${i.teeth.join('، ')}</bdi>)</span>` : ''}</span>
          <span class="badge badge--dot badge--${TREATMENT_STATUS[i.status]?.tone ?? ''}">${TREATMENT_STATUS[i.status]?.label ?? i.status}</span>
          ${i.unbilled ? html`<span class="badge badge--warning">بدون فاتورة</span>` : ''}
          <strong class="num">${formatMoney(i.total)}</strong></li>`)}</ul>` : html`<p class="muted text-sm">لا يوجد علاج جاري أو مسجّل لهذه الزيارة.</p>`}
        <div class="today-acc__totals">
          <span>المطلوب <strong>${formatMoney(v.required)}</strong></span>
          <span>المدفوع <strong>${formatMoney(v.paid)}</strong></span>
          <span class="${v.remaining > 0 ? 'today-acc__due' : ''}">${v.remaining < 0 ? 'رصيد مقدم' : 'الباقي'} <strong>${formatMoney(Math.abs(v.remaining))}</strong></span>
        </div>
        <div class="row">
          ${canCollect ? html`<button type="button" class="btn btn--accent btn--sm" data-collect="" data-patient="${a.patientId}">${ico('banknote', { size: 16 })} تسجيل دفعة</button>` : ''}
          ${canCollect && v.unbilled ? html`<button type="button" class="btn btn--soft btn--sm" data-new-inv="${a.patientId}">${ico('receipt', { size: 16 })} فاتورة بالعلاج</button>` : ''}
          <a class="btn btn--ghost btn--sm" href="${href('/patients/:id', { id: a.patientId }, { tab: 'payments' })}">الحساب كامل</a>
        </div>`);
    };

    let data = await load();
    paint(data);
    wireCharts(el, signal);

    on(el, 'change', '#day-pick input', (_, input) => {
      const d = parseDateInput(/** @type {HTMLInputElement} */ (input).value);
      if (d && d !== day) navigate(d === today ? '/' : `/?day=${d}`);
    }, { signal });
    on(el, 'submit', '#day-pick', (e) => e.preventDefault(), { signal });
    on(el, 'click', '[data-hide-setup]', () => { setPref('hideSetupCard', true); data.setup = null; paint(data); }, { signal });
    on(el, 'click', '[data-filter]', (_, b) => { filter = b.dataset.filter; drawList(data); }, { signal });
    on(el, 'click', '[data-book]', () => openAppointmentForm(day >= today ? { date: day } : {}), { signal });
    on(el, 'click', '[data-acc]', (_, b) => {
      const id = b.dataset.acc;
      const panel = /** @type {HTMLElement} */ (el.querySelector(`[data-acc-panel="${id}"]`));
      if (openAcc.has(id)) openAcc.delete(id); else openAcc.add(id);
      b.setAttribute('aria-expanded', String(openAcc.has(id)));
      if (panel) panel.hidden = !openAcc.has(id);
      if (openAcc.has(id)) fillAccount(id).catch((err) => toastError(err.message));
    }, { signal });
    // WhatsApp reminder from the card: the «تذكيرات الغد» message; the appointment is marked reminded.
    on(el, 'click', '[data-remind]', async (_, b) => {
      const a = data.appts.find((x) => x.id === b.dataset.remind);
      if (!a) return;
      try {
        const [r] = await inArabicAsync(() => buildReminders([a]));
        if (!r?.link) { toastError('لا يوجد موبايل صالح'); return; }
        window.open(r.link, '_blank', 'noopener');
        await markReminded(a.id);
      } catch (err) { toastError(err.message); }
    }, { signal });
    on(el, 'click', '[data-appt]', (_, b) => { const a = data.appts.find((x) => x.id === b.dataset.appt); if (a) openAppointmentDetails(a); }, { signal });
    // One tap moves the patient on; the row's buttons lock until saved (a double tap can't
    // skip a step) and the toast offers «تراجع».
    on(el, 'click', '[data-quick]', async (_, b) => {
      const a = data.appts.find((x) => x.id === b.dataset.id);
      const to = b.dataset.quick;
      const row = b.closest('.today-item');
      row?.querySelectorAll('[data-quick]').forEach((x) => { /** @type {HTMLButtonElement} */ (x).disabled = true; });
      try {
        await setAppointmentStatus(a.id, to);
        const back = PREVIOUS[to] === a.status ? a.status : null;
        toastSuccess(`${a.patientName}: ${APPT_STATUS[to].label}`, back ? {
          action: { label: 'تراجع', onClick: () => setAppointmentStatus(a.id, back).catch((err) => toastError(err.message)) },
        } : undefined);
      } catch (err) {
        toastError(err.message);
        row?.querySelectorAll('[data-quick]').forEach((x) => { /** @type {HTMLButtonElement} */ (x).disabled = false; });
      }
    }, { signal });
    on(el, 'click', '[data-new-inv]', async (_, b) => { const { openInvoiceDialog } = await import('../billing/dialogs.js'); openInvoiceDialog(b.dataset.newInv); }, { signal });
    on(el, 'click', '[data-collect]', async (_, b) => { const { openPaymentDialog } = await import('../billing/dialogs.js'); openPaymentDialog({ patientId: b.dataset.patient, invoiceId: b.dataset.collect }); }, { signal });

    // Live: changes made here or synced from other devices (a doctor finishing a treatment,
    // reception collecting a payment…) update the cards within a moment.
    const RELEVANT = new Set(['appointments', 'invoices', 'payments', 'treatmentItems', 'patients', 'expenses', 'followUps', 'inventoryItems', 'labCases', 'users', 'settings', 'procedures', 'meta']);
    let timer = 0;
    let pending = new Set();
    const refresh = async () => {
      if (signal.aborted) return;
      // Never repaint under an open dialog: try again once it is closed.
      if (document.querySelector('dialog[open]')) { timer = setTimeout(refresh, 800); return; }
      const changed = pending;
      pending = new Set();
      data = await load(changed, data);
      if (!signal.aborted) paint(data);
    };
    const off = onEvent('data:changed', ({ store }) => {
      if (!RELEVANT.has(store)) return;
      pending.add(store);
      clearTimeout(timer);
      timer = setTimeout(refresh, 400);
    });
    return () => { off(); clearTimeout(timer); };
  },
};
