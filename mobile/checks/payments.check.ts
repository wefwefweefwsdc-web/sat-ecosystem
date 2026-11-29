import { beforeEach, expect, mock, test } from "bun:test";
import { paymentChannel, validPaymeRedirect } from "../lib/paymentPolicy";
const calls: string[] = [];
mock.module("react-native", () => ({
  Platform: { OS: "android", select: (values: any) => values.android },
}));
mock.module("react-native-purchases", () => ({
  default: {
    configure: () => calls.push("configure"),
    logIn: async (id: string) => calls.push("login:" + id),
    logOut: async () => calls.push("logout"),
    purchasePackage: async () => calls.push("purchase"),
    restorePurchases: async () => ({
      entitlements: { active: { standard: {} } },
    }),
    getOfferings: async () => ({
      current: { monthly: { identifier: "standard_monthly" } },
    }),
  },
  PURCHASES_ERROR_CODE: {
    PURCHASE_CANCELLED_ERROR: "cancelled",
    NETWORK_ERROR: "network",
  },
}));
process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY = "goog_local_test";
const { identifyPurchaser, forgetPurchaser, buyPackage, restorePurchases } =
  await import("../lib/purchases");
test("Payme is restricted to direct Android distribution", () => {
  expect(paymentChannel("android", "direct")).toBe("payme");
  expect(paymentChannel("ios", "direct")).toBe("store");
  expect(paymentChannel("android", "store")).toBe("store");
  expect(paymentChannel("android")).toBe("store");
  expect(paymentChannel("web", "direct")).toBe("none");
});
test("checkout redirect accepts only HTTPS Payme hosts", () => {
  expect(validPaymeRedirect("https://checkout.paycom.uz/example")).toBe(true);
  expect(validPaymeRedirect("https://checkout.payme.uz/example")).toBe(true);
  for (const value of [
    "http://checkout.paycom.uz",
    "https://checkout.paycom.uz.evil.test",
    "https://evil.test",
    "javascript:alert(1)",
    "https://user:pass@checkout.paycom.uz",
  ])
    expect(validPaymeRedirect(value)).toBe(false);
});
test("signing out then back in logs the purchaser in again", async () => {
  await identifyPurchaser(1);
  await forgetPurchaser();
  await identifyPurchaser(1);
  expect(calls).toEqual(["configure", "logout", "login:1"]);
});
test("store purchase cannot use another account identity", async () => {
  await identifyPurchaser(2);
  await expect(buyPackage({} as any, 1)).rejects.toThrow(
    "Store account is not ready",
  );
  expect(calls).not.toContain("purchase");
  await buyPackage({} as any, 2);
  expect(calls).toContain("purchase");
});
test("restore is tied to the identified account", async () => {
  await expect(restorePurchases(1)).rejects.toThrow(
    "Store account is not ready",
  );
  expect(await restorePurchases(2)).toBe(true);
});
