import { Platform } from 'react-native';
import Purchases, {
  PURCHASES_ERROR_CODE,
  type PurchasesError,
  type PurchasesPackage,
} from 'react-native-purchases';

/**
 * In-app subscription through RevenueCat (App Store + Google Play).
 *
 * The app sells one plan, Standard. RevenueCat checks the store receipt and calls our API
 * (`POST /payments/revenuecat`), which writes the same subscription row the website's Payme
 * checkout writes — so a month bought here unlocks the website, and the other way round. The
 * app therefore never decides access from RevenueCat itself: it refreshes `/auth/me` after a
 * purchase and reads `subscription_plan`, like every other screen.
 *
 * Every pupil is logged in to RevenueCat as their own user id, which is how the webhook finds
 * the account. Keys come from EAS env vars; without one (or in Expo Go, which has no native
 * store module) the paywall says so instead of crashing.
 */

const API_KEY = Platform.select({
  ios: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
  android: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
}) ?? '';

let configuredFor: string | null = null;

export function purchasesAvailable(): boolean {
  return !!API_KEY && Platform.OS !== 'web';
}

/** Configure once, then switch users with logIn. Safe to call on every app start. */
export async function identifyPurchaser(userId: number): Promise<void> {
  if (!purchasesAvailable()) return;
  const id = String(userId);
  if (configuredFor === id) return;
  try {
    if (configuredFor === null) {
      Purchases.configure({ apiKey: API_KEY, appUserID: id });
    } else {
      await Purchases.logIn(id);
    }
    configuredFor = id;
  } catch (e) {
    throw new Error('Could not connect your store account. Please try again.');
  }
}

/** On sign-out, so the next account on this phone does not inherit this one's purchases. */
export async function forgetPurchaser(): Promise<void> {
  if (configuredFor === null) return;
  try {
    await Purchases.logOut();
  } catch {
    // Already anonymous: nothing to undo.
  } finally { configuredFor = 'anonymous'; }
}

/** The Standard package of the current offering (monthly first). */
export async function getStandardPackage(): Promise<PurchasesPackage | null> {
  if (!purchasesAvailable() || configuredFor === null) return null;
  const offerings = await Purchases.getOfferings();
  const current = offerings.current;
  if (!current) return null;
  return current.monthly ?? current.availablePackages[0] ?? null;
}

export type BuyResult = 'purchased' | 'cancelled';

export async function buyPackage(pkg: PurchasesPackage, userId: number): Promise<BuyResult> {
  if (!purchasesAvailable() || configuredFor !== String(userId)) throw new Error('Store account is not ready');
  try {
    await Purchases.purchasePackage(pkg);
    return 'purchased';
  } catch (e) {
    const err = e as PurchasesError & { userCancelled?: boolean | null };
    if (err.userCancelled || err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return 'cancelled';
    throw e;
  }
}

/** Restore: re-sends this store account's purchases to RevenueCat, which calls our webhook. */
export async function restorePurchases(userId: number): Promise<boolean> {
  if (!purchasesAvailable() || configuredFor === null) return false;
  if (configuredFor !== String(userId)) throw new Error('Store account is not ready');
  const info = await Purchases.restorePurchases();
  return Object.keys(info.entitlements.active).length > 0;
}

/** Opens the store's own subscription page (cancel, change card). */
export async function openManageSubscriptions(): Promise<void> {
  if (!purchasesAvailable() || configuredFor === null) return;
  await Purchases.showManageSubscriptions();
}

/** A store error a pupil can act on, in plain words. */
export function purchaseErrorMessage(e: unknown): string {
  const err = e as Partial<PurchasesError>;
  switch (err.code) {
    case PURCHASES_ERROR_CODE.NETWORK_ERROR:
      return 'No internet connection. Check it and try again.';
    case PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR:
      return 'Your payment is pending. Access opens as soon as the store confirms it.';
    case PURCHASES_ERROR_CODE.PURCHASE_NOT_ALLOWED_ERROR:
      return 'Purchases are turned off on this device.';
    case PURCHASES_ERROR_CODE.PRODUCT_ALREADY_PURCHASED_ERROR:
      return 'This store account already has Standard. Tap "Restore purchases".';
    default:
      return 'The purchase could not be completed. Please try again.';
  }
}
