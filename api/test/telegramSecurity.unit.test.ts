import { expect, test } from "bun:test";
import { allowTelegramLinkAttempt, privateTelegramSender, validWebhookSecret } from "../src/lib/telegramSecurity";

test("Telegram webhooks fail closed and require the exact secret", () => {
  expect(validWebhookSecret(undefined, undefined)).toBe(false);
  expect(validWebhookSecret("attacker", undefined)).toBe(false);
  expect(validWebhookSecret(undefined, "configured-secret")).toBe(false);
  expect(validWebhookSecret("wrong-value", "configured-secret")).toBe(false);
  expect(validWebhookSecret("configured-secret", "configured-secret")).toBe(true);
});

test("account linking only accepts a real sender's matching private chat", () => {
  const message = { chat: { id: 123, type: "private" }, from: { id: 123 } };
  expect(privateTelegramSender(message)).toBe(123);
  expect(privateTelegramSender({ ...message, chat: { id: -123, type: "group" } })).toBeNull();
  expect(privateTelegramSender({ ...message, from: { id: 456 } })).toBeNull();
  expect(privateTelegramSender({ ...message, from: { id: 123, is_bot: true } })).toBeNull();
  expect(privateTelegramSender({ chat: { id: "123", type: "private" }, from: { id: "123" } })).toBeNull();
  expect(privateTelegramSender(null)).toBeNull();
});

test("six-digit code attempts are limited per sender and reset after a minute", () => {
  for (let i = 0; i < 5; i++) expect(allowTelegramLinkAttempt(9981, 1000)).toBe(true);
  expect(allowTelegramLinkAttempt(9981, 1001)).toBe(false);
  expect(allowTelegramLinkAttempt(9982, 1001)).toBe(true);
  expect(allowTelegramLinkAttempt(9981, 61000)).toBe(true);
});

test("webhook secrets: an explicit one wins, otherwise one is derived per bot", async () => {
  const { telegramWebhookSecret } = await import("../src/lib/telegramSecurity");
  const keys = ["TELEGRAM_SAT_WEBHOOK_SECRET", "TELEGRAM_ORDER_WEBHOOK_SECRET", "TELEGRAM_SAT_BOT_TOKEN", "TELEGRAM_BOT_TOKEN", "JWT_SECRET_KEY"];
  const previous = keys.map((k) => process.env[k]);
  try {
    keys.forEach((k) => delete process.env[k]);
    expect(telegramWebhookSecret("sat")).toBeUndefined();
    expect(telegramWebhookSecret("order")).toBeUndefined();

    process.env.JWT_SECRET_KEY = "local-signing-key";
    process.env.TELEGRAM_SAT_BOT_TOKEN = "sat-token";
    process.env.TELEGRAM_BOT_TOKEN = "order-token";
    const sat = telegramWebhookSecret("sat");
    const order = telegramWebhookSecret("order");
    expect(sat).toMatch(/^[0-9a-f]{64}$/);
    expect(order).toMatch(/^[0-9a-f]{64}$/);
    expect(sat).not.toBe(order);
    expect(telegramWebhookSecret("sat")).toBe(sat!);

    process.env.TELEGRAM_ORDER_WEBHOOK_SECRET = "explicit-secret";
    expect(telegramWebhookSecret("order")).toBe("explicit-secret");

    delete process.env.JWT_SECRET_KEY;
    expect(telegramWebhookSecret("sat")).toBeUndefined();
  } finally {
    keys.forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    });
  }
});
