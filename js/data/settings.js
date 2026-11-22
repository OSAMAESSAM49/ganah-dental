/**
 * Clinic-wide settings with defaults and an in-memory cache.
 * Stored under the 'settings' key-value store: key 'clinic' (info) and 'app' (preferences).
 */
import { repos } from './index.js';
import { emit } from '../core/bus.js';

export const DEFAULT_CLINIC = {
  name: 'عيادة جنة لطب الفم والأسنان',
  shortName: 'عيادة جنة',
  tagline: 'لطب الفم والأسنان',
  phone: '01008137502',
  address: 'البجلات - شارع الماسورة',
  logoMediaId: null,
};

export const DEFAULT_APP = {
  digitStyle: 'western',        // 'western' 0-9 | 'arabic' ٠-٩
  idleLogoutMinutes: 15,
  backupReminderDays: 7,
};

/** Loyalty points («برنامج الولاء»). Money in piasters. Off until the Admin turns it on. */
export const DEFAULT_LOYALTY = {
  enabled: false,
  earnEvery: 1000,          // 1 point for every 10 EGP paid
  pointValue: 50,           // 1 point = 0.50 EGP off an invoice (≈ 5% back)
  minRedeem: 100,           // points needed before they can be used
  maxPercent: 20,           // at most this share of an invoice can be paid with points
  expiryMonths: 12,
  referrerBonus: 200,       // to the patient who referred someone…
  referredBonus: 50,        // …and to the new patient,
  referralMinPayment: 30000, // once the new patient has paid this much (300 EGP)
};

const cache = { clinic: { ...DEFAULT_CLINIC }, app: { ...DEFAULT_APP }, loyalty: { ...DEFAULT_LOYALTY } };

/** Loads settings into the cache. Call once after initData(). */
export async function loadSettings() {
  cache.clinic = { ...DEFAULT_CLINIC, ...(await repos.settings.get('clinic', {})) };
  cache.app = { ...DEFAULT_APP, ...(await repos.settings.get('app', {})) };
  cache.schedule = (await repos.settings.get('schedule', {})) ?? {};
  cache.messages = (await repos.settings.get('messages', {})) ?? {};
  cache.loyalty = { ...DEFAULT_LOYALTY, ...(await repos.settings.get('loyalty', {})) };
  return cache;
}

/** Synchronous read from cache. @param {'clinic'|'app'|'schedule'|'messages'|'loyalty'} key */
export const getSettings = (key) => cache[key];

/** Persists a partial update and notifies listeners. @param {'clinic'|'app'} key */
export async function updateSettings(key, patch) {
  cache[key] = { ...cache[key], ...patch };
  await repos.settings.set(key, cache[key]);
  emit('settings:changed', { key, value: cache[key] });
  return cache[key];
}
