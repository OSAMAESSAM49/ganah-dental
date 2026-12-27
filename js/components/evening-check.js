/**
 * Evening reminder: every day from 8 PM each device asks whoever is signed in to review the
 * day's payments, and syncs right away so nothing stays on this device only.
 *
 * It comes back every 15 minutes until someone confirms on this device; confirming while
 * edits are still waiting to upload does not count. A device that was closed at 8 shows it
 * the next time it is opened that evening (a static site cannot wake a closed app).
 */
import { html, ico, render } from '../core/dom.js';
import { onEvent } from '../core/bus.js';
import { can } from '../core/permissions.js';
import { getPref, setPref } from '../core/prefs.js';
import { hasLeaveGuard, navigate } from '../core/router.js';
import { getSession } from '../core/session.js';
import { SYNC_UI, ago } from '../core/shell.js';
import { digits, formatMoney, todayISO } from '../core/format.js';
import { nowMinutes } from '../core/time.js';
import { tr } from '../core/i18n.js';
import { PAYMENT_METHODS } from '../core/labels.js';
import { dailyClosing } from '../services/billing.js';
import { syncNow, syncStatus } from '../services/cloud-sync.js';
import { hasOpenModal, openModal } from './modal.js';
import { toast } from './toast.js';

const FROM_MIN = 20 * 60;
const SNOOZE_MS = 15 * 60_000;
const CHECK_MS = 30_000;
/** A round that takes longer than this is reported as not finished. */
const SYNC_WAIT_MS = 20_000;
const FRESH_SYNC_MS = 10 * 60_000;
const DONE_PREF = 'eveningCheckDone';

/** @param {{ minutes: number, today: string, doneDay?: string, now: number, snoozedUntil: number }} o */
export const reminderDue = ({ minutes, today, doneDay, now, snoozedUntil }) => minutes >= FROM_MIN && doneDay !== today && now >= snoozedUntil;

/** True when everything on this device reached the cloud (or it is not linked to one). */
export function syncIsDone(st, now = Date.now()) {
  if (st.state === 'off') return true;
  if (st.pending || !['ok', 'syncing'].includes(st.state) || !st.lastSyncAt) return false;
  return now - Date.parse(st.lastSyncAt) < FRESH_SYNC_MS;
}

let snoozedUntil = 0;
let showing = false;

function moneyMarkup(c) {
  const methods = Object.keys(PAYMENT_METHODS).filter((m) => c.countByMethod[m]);
  return html`<section class="evening__card">
    <span class="evening__icon">${ico('wallet', { size: 22 })}</span>
    <div class="evening__main">
      <span class="muted text-sm">مدفوعات اليوم المسجلة</span>
      <strong class="evening__total">${formatMoney(c.total)}</strong>
      <span class="muted text-sm">${tr`عدد الإيصالات: ${digits(c.payments.length)}`}</span>
      ${methods.length ? html`<div class="evening__methods">${methods.map((m) => html`<span class="badge badge--primary">${PAYMENT_METHODS[m].label} · ${formatMoney(c.byMethod[m])}</span>`)}</div>` : ''}
    </div>
  </section>`;
}

function syncMarkup(st, stuck) {
  if (st.state === 'off') return '';
  const done = syncIsDone(st);
  const tone = done ? 'ok' : st.state === 'syncing' && !stuck ? 'busy' : 'bad';
  const title = done ? 'كل ما على هذا الجهاز وصل للسحابة'
    : tone === 'busy' ? 'جارٍ المزامنة…'
      : stuck ? 'تعذّرت المزامنة'
        : st.pending ? tr`${digits(st.pending)} تعديل لم يصل للسحابة بعد` : SYNC_UI[st.state]?.[1] ?? '';
  const help = done || tone === 'busy' ? ''
    : st.state === 'auth' ? 'اطلب من مدير النظام إعادة تسجيل الدخول بحساب العيادة من الإعدادات ← المزامنة.'
      : stuck ? 'المزامنة لم تكتمل. تأكد من الإنترنت، ثم أغلق البرنامج وافتحه من جديد.'
        : 'تأكد من الإنترنت، ثم اضغط «مزامنة الآن».';
  return html`<section class="evening__card" data-tone="${tone}">
    <span class="evening__icon">${ico(tone === 'ok' ? 'circle-check' : tone === 'busy' ? 'refresh-cw' : 'triangle-alert', { size: 22 })}</span>
    <div class="evening__main">
      <strong>${title}</strong>
      ${help ? html`<span class="text-sm">${help}</span>` : ''}
      <span class="muted text-sm">آخر مزامنة: ${ago(st.lastSyncAt)}</span>
    </div>
    ${tone === 'bad' ? html`<button type="button" class="btn btn--sm" data-evening-sync>${ico('refresh-cw', { size: 16 })} مزامنة الآن</button>` : ''}
  </section>`;
}

async function show() {
  showing = true;
  const day = todayISO();
  const seesMoney = can('finance', 'view');
  let closing = null, stuck = false, box = null, dismiss = () => {};
  const draw = () => {
    if (!box) return;
    const st = syncStatus();
    const parts = [closing ? moneyMarkup(closing) : '', syncMarkup(st, stuck)];
    // A sync problem goes first, so a phone shows it without scrolling.
    render(box, html`${syncIsDone(st) ? parts : parts.reverse()}`);
  };
  const loadMoney = async () => { if (seesMoney) { closing = await dailyClosing(day); draw(); } };
  const sync = async () => {
    stuck = false;
    const round = syncNow();
    draw();
    const slow = setTimeout(() => { stuck = true; draw(); }, SYNC_WAIT_MS);
    await round;
    clearTimeout(slow);
    stuck = false;
    draw();
  };
  const offs = [
    // The idle lock can run while this is opening: never leave the day's money over the sign-in page.
    onEvent('auth:changed', ({ user }) => { if (!user) dismiss(); }),
    onEvent('sync:status', draw),
    onEvent('data:changed', ({ store }) => { if (store === 'payments') loadMoney().catch((err) => console.warn('[evening]', err)); }),
  ];
  try {
    await loadMoney();
    if (!getSession() || hasOpenModal()) return;
    const res = await openModal({
      title: 'مراجعة نهاية اليوم', icon: 'bell',
      body: html`<div class="stack">
        <p>راجع أن كل مدفوعات اليوم مسجلة، وأنها وصلت لباقي الأجهزة قبل إغلاق العيادة.</p>
        <div class="stack-sm" data-evening aria-live="polite"></div>
      </div>`,
      actions: [
        { label: 'تمت المراجعة', value: 'done', variant: 'primary' },
        ...(can('billing', 'view') ? [{ label: 'عرض مدفوعات اليوم', value: 'review' }] : []),
        { label: 'ذكّرني بعد ربع ساعة', value: 'later', variant: 'ghost' },
      ],
      onOpen(dialog, close) {
        dismiss = () => close(null);
        box = dialog.querySelector('[data-evening]');
        box.addEventListener('click', (e) => { if (/** @type {HTMLElement} */ (e.target).closest('[data-evening-sync]')) sync(); });
        draw();
        sync();
      },
    });
    box = null;
    // Locked while it was open: ask whoever signs in next, without waiting.
    if (!getSession()) return;
    if (res === 'done' && syncIsDone(syncStatus())) { setPref(DONE_PREF, day); return; }
    snoozedUntil = Date.now() + SNOOZE_MS;
    if (res === 'done') toast('المزامنة لم تكتمل بعد — سنذكّرك بعد ربع ساعة.', { type: 'warning' });
    if (res === 'review') navigate(`/billing?tab=payments&from=${day}&to=${day}&by=patient`);
  } finally {
    offs.forEach((off) => off());
    showing = false;
  }
}

/** Shows the reminder when it is due and nothing the user is working on would be covered. */
function check() {
  if (showing || document.visibilityState !== 'visible' || !getSession() || hasOpenModal() || hasLeaveGuard()) return;
  const now = new Date();
  if (!reminderDue({ minutes: nowMinutes(now), today: todayISO(), doneDay: getPref(DONE_PREF), now: now.getTime(), snoozedUntil })) return;
  show().catch((err) => console.warn('[evening]', err));
}

export function startEveningCheck() {
  setInterval(check, CHECK_MS);
  // Waking the device: let the idle lock go first.
  document.addEventListener('visibilitychange', () => setTimeout(check, 1500));
  // Give the first page a moment to open: changing page closes open windows.
  onEvent('auth:changed', ({ user }) => { if (user) setTimeout(check, 3000); });
  setTimeout(check, 3000);
}
