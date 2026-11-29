export type Distribution = "store" | "direct";
/** Direct Payme checkout is available only in the separately distributed Android APK. */
export function paymentChannel(
  platform: string,
  distribution?: string,
): "payme" | "store" | "none" {
  if (platform === "android" && distribution === "direct") return "payme";
  return platform === "android" || platform === "ios" ? "store" : "none";
}
export function validPaymeRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      ["checkout.paycom.uz", "checkout.payme.uz", "test.paycom.uz"].includes(
        url.hostname,
      ) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
