> Revision companion updates, payment-channel rules, preview gallery, and verification limits: [mobile handoff](../docs/mobile/README.md). The direct Android APK uses a separate Payme profile; store builds keep in-app billing.

# Releasing the app (1.1.0: in-app Standard subscription)

The app sells one auto-renewable subscription, **Standard**, through RevenueCat. A purchase is
confirmed by RevenueCat's webhook to `POST /api/v1/payments/revenuecat`, which writes the same
`subscriptions` row the website uses (`lib/purchases.ts`, `api/src/modules/payments/revenuecat.ts`).

Do the steps in order. A store build made before step 4 cannot sell anything.

## 1. App Store Connect (iOS)
1. **Business → Agreements:** the *Paid Apps* agreement is **Active**, with bank and tax info
   filled in. Without it, the store returns no products, the paywall says "Subscriptions aren't
   available", and App Review rejects the app (guideline 2.1).
2. **Your app → Monetization → Subscriptions:** create a group `Standard`, then a subscription:
   - Product ID: `standard_monthly`, duration **1 month**, set the price.
   - Localization (English): display name `Standard`, description `Every lesson, video and AI help`.
   - **Review information:** a screenshot of the paywall (Profile → Your Plan) and a note.
   - The status must reach **Ready to Submit**.
3. **Users and Access → Integrations → In-App Purchase:** generate a key (.p8). It goes to
   RevenueCat in step 3.
4. **App Information:** the Privacy Policy URL is `https://satecosystem.uz/privacy`. Leave the
   EULA as Apple's standard one; the app and the description link to it.

## 2. Google Play Console (Android)
1. **Monetize → Subscriptions:** create the product ID `standard_monthly`, add a base plan
   `monthly` (auto-renewing, 1 month) with a price, and **activate** it.
2. **Setup → API access:** create a service account with *View financial data* and *Manage
   orders and subscriptions*, and download its JSON key for RevenueCat (step 3).
3. **App content → Data safety:** add **Financial info → Purchase history** (collected, used
   for app functionality, not shared).

## 3. RevenueCat (app.revenuecat.com)
1. Create a project with two apps:
   - App Store app: bundle ID `com.satislom.satprep`. Upload the .p8 key from 1.3.
   - Play Store app: package `com.satislom.satprep`. Upload the JSON key from 2.2.
2. **Products:** add `standard_monthly` for both stores.
3. **Entitlements:** create `standard` and attach both products.
4. **Offerings:** make the `default` offering *current*, with a **Monthly** package holding
   both products.
5. **API keys:** copy the two *public* SDK keys (`appl_…` and `goog_…`).
6. **Integrations → Webhooks:** set the URL to
   `https://satecosystem.uz/api/v1/payments/revenuecat`, and the Authorization header to a long
   random string (`openssl rand -hex 32`). Send events for both Production and Sandbox.

## 4. Secrets
- **Railway → web service → Variables:** `REVENUECAT_WEBHOOK_AUTH` = the exact Authorization
  value from 3.6. Redeploy. Then press "Send test event" in RevenueCat; the deploy log shows
  `[revenuecat] TEST …`.
- **EAS:** from `mobile/`, run
  ```bash
  eas env:create --name EXPO_PUBLIC_REVENUECAT_IOS_KEY --value appl_xxx --environment production --visibility plaintext
  eas env:create --name EXPO_PUBLIC_REVENUECAT_ANDROID_KEY --value goog_xxx --environment production --visibility plaintext
  ```

## 5. Build and submit
From `mobile/`:
```bash
npm install
eas build --platform ios --profile production
eas build --platform android --profile production
eas submit --platform ios --latest
eas submit --platform android --latest
```
In-app purchases do not work in Expo Go; test on the production build through TestFlight, or on
an internal-testing track with a sandbox or license-tester account.

## 6. Before pressing "Submit for Review" (App Store)
- In `store.config.json` → `apple.review`, fill in `email`, `phone`, `demoUsername` and
  `demoPassword`. Use a **free** student account, so the reviewer sees the paywall and can buy
  with their sandbox account.
- On the version page, under *In-App Purchases and Subscriptions*, **add `standard_monthly`** to
  this version. A first subscription must be submitted together with a build.
- **Replace the screenshots.** The old ones show Tests, Drills and Insights, which are gone
  (guideline 2.3.3). Use: Home, a course, a lesson, Words, and the Standard screen.
- `eas metadata:push` uploads the new description and review notes from `store.config.json`.

## Quick test after release
Buy with a sandbox account → within seconds the app says "Welcome to Standard!" and every lesson
opens → the same account on satecosystem.uz shows Standard.
