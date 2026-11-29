# Android and iOS revision companion

## What is in the app

- Today: a short-session entry point for SAT words and math terms, course access, recent study shortcuts, and the website companion.
- Words: English flashcards, Learn rounds, math vocabulary study/quiz/review, and server-saved results.
- Courses: course/topic lists and lesson videos. Existing server access and teacher/group ordering remain authoritative.
- Profile: account settings, privacy, password changes, account deletion, theme, Telegram connection, and subscriptions.
- Domla: study assistance with explicit AI consent, an animated accessible launcher, and error reports with an automatically captured screenshot preview on native devices. Users can remove the image before sending it to support. Native screenshots are not redacted automatically; review is required.
- Telegram: account linking via the existing bot; status refreshes after returning to the app.
- Recent study is remembered per account on this device; this is navigation history, not a scored progress metric or an offline content cache.

Longer sessions remain on the website: mock exams (`/mock-exams`), targeted practice (`/drill`), and the learning dashboard. These links contain no authentication tokens. The website may require a separate sign-in with the same account. Removed question-bank features were not restored to the native app.

## Payment channels

| Distribution | Digital Standard plan |
| --- | --- |
| Apple App Store | Apple in-app subscription through the existing RevenueCat integration |
| Google Play | Google Play subscription through the existing RevenueCat integration |
| Separately distributed Android APK | One-time 30-day Payme checkout |

The channel defaults to store billing. `EXPO_PUBLIC_DISTRIBUTION_CHANNEL=direct` enables Payme **only on Android**. The `direct-android` EAS profile produces an APK and must not be uploaded to Google Play as a store-billing build. iOS ignores the direct setting.

Payme orders are created by the authenticated backend, redirect only to allowed Payme HTTPS hosts, and retain a pending order on the device for resuming checkout. Returning from the browser is not proof of payment: `GET /payments/orders/:id` checks the current user's order, and only the verified Payme callback grants access. A paid account refreshes `/auth/me`. Payme credentials stay on the server. The existing merchant setup is required.

Store subscription prices come from the stores. RevenueCat must be configured for `standard_monthly`, the `standard` entitlement, the current offering, per-platform public SDK keys, and the authenticated backend webhook. See `mobile/RELEASE.md` for the existing setup. Store and website access use the same server subscription row. A store account is re-identified after logout; purchases and restores refuse a mismatched platform account.

Current official references:
- Apple: https://developer.apple.com/app-store/review/guidelines/#in-app-purchase
- Google Play: https://support.google.com/googleplay/android-developer/answer/9858738
- Payme mobile integration: https://developer.help.paycom.uz/integratsiya-s-mobilnym-prilozheniem/

Regional alternative billing programs have additional eligibility and enrollment requirements. They are not enabled by this implementation. Payme support is not blanket permission to replace store billing.

## Screenshots

`screenshots/` contains actual renders of the mobile source using React Native Web at iPhone-sized and Android-sized viewports, with invented demo records. They are UI previews, not native simulator/device captures and not store-review screenshots. `verification.json` records browser errors from the capture run.

The local preview is development-only, web-only, explicitly enabled, and localhost-only. It substitutes an in-memory API adapter before rendering screens. Production/native builds do not enable the fixture initializer. The capture script fulfills localhost requests from exported files and blocks non-local requests; it starts no web server and calls no production API or payment provider.

Reproduce from `mobile/`:

```text
node scripts/export-local.mjs web
node scripts/screenshots.mjs
```

The screenshot script uses a locally installed Chrome executable, configurable through `PLAYWRIGHT_CHROMIUM_EXECUTABLE`. Its default is the Windows Chrome path. Browser previews keep credentials in memory, while native builds continue using Expo SecureStore.

## Verification and release limits

```text
npm run typecheck
bun test ./checks/payments.check.ts
node scripts/export-local.mjs android
node scripts/export-local.mjs ios
```

The local export helper disables dotenv loading, supplies no RevenueCat keys, and compiles JS/Hermes bundles. It does **not** create a signed APK/AAB/IPA and is not a production release artifact. It stays on the repository's installed Expo SDK 54; mobile agent instructions required reading version 56 documentation but did not request an SDK upgrade.

Before a release: deploy the updated authenticated payment-status endpoint and report fields; configure merchant/store settings; install a new native build containing view-shot; test video playback, screenshot reporting, account switching, purchase/restore/refund, and Payme completion/cancellation on physical devices. Store builds require developer account setup, signing, a test track/TestFlight, review metadata, privacy disclosures, and real native screenshots. No store submission, paid cloud build, live transaction, signing credential access, or production deployment was performed.
