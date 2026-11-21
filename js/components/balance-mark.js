/**
 * The small mark after a patient's name: green check = account clear, red dollar = owes.
 * Shown to users who see money (billing or today's figures); the amount itself only to
 * billing users. Not used on the accounts screens, which show the balance anyway.
 * Callers await loadBalances() before drawing.
 */
import { html, ico } from '../core/dom.js';
import { can } from '../core/permissions.js';
import { formatMoney } from '../core/format.js';
import { balanceOf } from '../services/balances.js';
import { t, tr } from '../core/i18n.js';

export { loadBalances } from '../services/balances.js';

export const showsBalanceMarks = () => can('billing') || can('finance');

/** @param {string} patientId */
export function balanceMark(patientId) {
  if (!patientId || !showsBalanceMarks()) return '';
  const owed = balanceOf(patientId);
  if (owed === undefined) return ''; // never charged: nothing to say yet
  const owes = owed > 0;
  const text = !owes ? t('حسابه خالص') : can('billing') ? tr`عليه ${formatMoney(owed)}` : t('عليه مبلغ');
  return html`<span class="bal-mark bal-mark--${owes ? 'owes' : 'clear'}" role="img" aria-label="${text}" title="${text}" data-bal="${text}">${ico(owes ? 'dollar-sign' : 'check', { size: 13 })}</span>`;
}
