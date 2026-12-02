# PWA verification

The service-worker tests use synthetic data. They do not call production APIs,
export personal data, request notification permission, or send live Push.

## Automated checks

`node --test tests/pwa-runtime.test.mjs tests/pwa-icons.test.mjs`

The runtime suite executes `public/sw.js` with isolated storage, network, badge
and notification capabilities. It covers complete first-install asset warming,
failed and mixed-release installation, one-generation compatibility, legacy
query cleanup, private API exclusions, incorrect MIME responses, cache quota
failures, synthetic Push and persisted notification click validation.

An optional native-browser test uses the real browser service worker and
CacheStorage, a temporary local HTTP server and synthetic release assets:

```sh
HOMEFLOW_PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
HOMEFLOW_BROWSER_EXECUTABLE=/path/to/chromium \
HOMEFLOW_PWA_REPORT=/tmp/homeflow-native-pwa-summary.json \
node tests/pwa/native-service-worker-smoke.mjs
```

If Playwright is already resolvable, omit `HOMEFLOW_PLAYWRIGHT_MODULE`. If its
browser is installed normally, omit `HOMEFLOW_BROWSER_EXECUTABLE`. Set
`HOMEFLOW_BROWSER=webkit` to run an installed WebKit engine; this is still not
a physical iPhone test. Chromium clears its HTTP cache before the offline cases
to prove that CacheStorage contains the required entry and lazy modules.

The native suite checks:

- First install, offline reload, and an unopened lazy module.
- No API, authorization response, or navigation query data in the shell cache.
- A still-open old page loading its old lazy module after a new worker activates.
- A newly opened offline page using the current installed build.
- Failed chunk installation and HTML/manifest release mismatch preserving the
  last complete offline build.

`npm test` runs the deterministic runtime suite. The native smoke is an explicit
separate check because it requires an installed browser. A successful result
identifies the actual engine and version; it does not establish iOS Push delivery.

## Minimal physical-device acceptance

Status: **pending physical-device verification**. Do not mark these steps passed
based on unit tests, desktop Chromium or simulated mobile viewport dimensions.
Record the device model, OS/browser version, HomeFlow URL, test time, account
aliases and observed result. Use a designated test household for any task writes.

1. Open the installed HomeFlow icon on the device and sign in to test account A.
   Keep the app online long enough for background installation to finish. Visit
   Today, Family and Management and check that navigation and account identity
   are correct. The first page need not execute every lazy panel, while the
   background worker still downloads their public code for offline use.
2. In Management → Notification settings, enable Push using the existing
   control. Tap **测试本机推送**, lock the device and observe its actual lock-screen
   or notification-center arrival. Tap the notification to reopen HomeFlow.
   Record server acceptance separately from actual OS display. This manual step
   sends a real test notification; automated checks do not perform it.
3. While the authenticated app is still open, disconnect the network and open
   a previously unopened panel. Its code should load without a blank screen.
   Private APIs and photos are not provided by the shell cache; an offline
   reload must not be treated as proof of offline access to private records.
   If validating task sync, create one clearly named test task while offline,
   confirm it appears in pending work, reconnect and confirm exactly one task
   is created for A. Remove the test task using normal UI afterward.
4. In a second real session, sign in as test account B. Verify that A's private
   data and A's pending operations do not appear or execute as B. Return to A
   and verify its pending work remains associated with A. For shared-cookie
   sessions, an old page should reload when its expected actor no longer matches.
5. When a release update or lazy-module error offers **刷新应用**, open its
   confirmation and choose **返回** first: the current document must remain.
   Save any work, then confirm refresh and verify that the newest page opens.
   A panel stylesheet failure must not show an unstyled working panel.

These steps complement `docs/mobile-first-device-acceptance.md`. They do not
replace its keyboard, photo-picker, touch gesture and accessibility checks.
