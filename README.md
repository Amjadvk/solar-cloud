# Solom

An iPhone-style web app for watching the rooftop solar system from anywhere: a live 3D view of the roof, power, history, insights and inverter health. It is a Cloudflare Worker: it signs in to the SOLARMAN portal with your session, keeps the session fresh, and serves the dashboard. It also installs as an app on the iPhone home screen.

It is **read-only** towards SOLARMAN. The Worker can only call a fixed list of SOLARMAN read endpoints. It never changes inverter settings, and it never passes arbitrary paths through to SOLARMAN. The only things it saves are your KSEB bills (below), in its own storage. Besides SOLARMAN it talks to Open-Meteo for weather and to kseb.in (Know your bill) when you fetch a bill.

```
iPhone / any browser ──► Worker (4-digit passcode lock) ──► indiahome.solarmanpv.com
                                   │
                                   ├─ Durable Object: the rotating SOLARMAN session (one renewal at a time)
                                   └─ KV: KSEB bills and PDFs
```

## Deploy (about 10 minutes, one time)

Run everything from this folder:

```bash
cd /Users/amjadk/Solar/solar-cloud
```

**1. Sign in to Cloudflare.** This opens a browser window for you to approve.

```bash
npx wrangler login
```

**2. Create the token store.** Copy the `id` it prints into `wrangler.jsonc`, replacing `REPLACE_WITH_KV_ID`. If wrangler offers to add it to the config for you, say yes.

```bash
npx wrangler kv namespace create TOKENS
```

**3. Deploy.** Note the URL it prints, for example `https://solar-cloud.<your-subdomain>.workers.dev`.

```bash
npx wrangler deploy
```

**4. Check that Cloudflare can reach SOLARMAN.** Open `https://<your-worker-url>/api/health?probe=1`.

- **Good:** `"probe": {"status": 401, "contentType": "application/json…"}`. SOLARMAN answered and only wants a login.
- **Bad:** a 403, or `text/html`. SOLARMAN is blocking Cloudflare's network. Stop and tell me; there are workarounds.

**5. Give the Worker your session.** You do this step yourself. Never paste the token into a chat.

1. In Chrome, open an **Incognito window** (⇧⌘N) and sign in at `https://indiahome.solarmanpv.com`. Use a private window so the Worker gets its own sign-in: SOLARMAN cancels the old token every time a session renews, so a token copied from your everyday Chrome dies as soon as that tab renews.
2. Open DevTools (⌥⌘I), then go to **Application → Cookies → https://indiahome.solarmanpv.com**.
3. Find the cookie named **`442287045fabeaa868450dec4baee7f4`** and copy its **Value**. It is the long text starting `eyJ`.
4. With the value still on the clipboard, run the command below. It reads the clipboard directly (pasting into the terminal prompt can silently cut a long token short), checks the token is complete, and only then saves it:

   ```bash
   cd /Users/amjadk/Solar/solar-cloud && T=$(pbpaste | tr -d '[:space:]') && [ "$(printf %s "$T" | cut -d. -f3 | tr -d '\n' | wc -c | tr -d ' ')" = 342 ] && printf %s "$T" | npx wrangler secret put SOLARMAN_REFRESH_TOKEN || echo "The clipboard does not hold a complete token. Copy the cookie value again."
   ```

5. **Close the whole Incognito window right after Success, without logging out.** Logging out, or leaving it open, renews or revokes the token the Worker just took over.

Open `https://<your-worker-url>/api/health` again. You should now see `"configured": true` and a `sessionExpires` date.

**6. Set the passcode.** Pick a 4-digit code to share with the family, then run this and type it when asked:

```bash
npx wrangler secret put APP_PASSCODE
```

Until it is set, the whole site stays locked (it shows "Passcode not set up yet"). Everything is behind the lock except the app icon, the manifest and the font the lock screen needs.

- Each phone or browser asks once, then remembers it for a year.
- **To sign everyone out** (say a phone is lost), put a new code with the same command. Every phone then asks for the new one.
- 4 digits is only 10,000 codes, so guessing is capped: 10 wrong tries an hour from one network, and 100 a day in total. Past the daily cap nobody new can unlock until the next day (UTC), but phones that are already unlocked keep working.
- Locally the test code lives in `.dev.vars` as `APP_PASSCODE`.

**7. Put it on the iPhone.** Open the URL in Safari, then tap **Share → Add to Home Screen**. It appears as **Solom** and opens full screen like an app. The home-screen app keeps its own sign-in, separate from Safari, so it asks for the passcode once more the first time you open it.

**8. Android.** Two ways, same app and same data. Either open the URL in Chrome and tap **⋮ → Install app**, or install the APK from `android/` (below), which adds a home-screen widget.

## Android app (APK)

`android/` is a small Android app (Kotlin, no framework) that shows this same web app full screen. Screens, data and passcode are all the web app's, so anything deployed with `npx wrangler deploy` shows up in the APK too, with no new APK. The phone never holds the SOLARMAN token; it only needs the passcode, once.

What the Android side adds:
- **Back button:** closes a dialog or the day view, then goes back to Today, then leaves the app (`window.solomBack` in `app.js`).
- **Edge to edge:** the page draws behind the status and navigation bars; their heights reach the CSS as `--safe-top` / `--safe-bottom` / `--safe-left` / `--safe-right`. The status-bar icons switch dark or light with the sky (`SolomNative.statusBar`).
- **PDFs:** the picker for the bill PDF, and saved bill PDFs open in the phone's PDF app (the web view can't show PDFs).
- **Home-screen widget** (`LiveWidget.kt`): solar power now and today's kWh, using the app's sign-in. Android refreshes widgets about every 30 minutes at most; it also refreshes each time the app is closed.

Build it (needs Java 21 and the Android SDK; both came from Homebrew: `openjdk@21`, `android-commandlinetools`):

```bash
cd /Users/amjadk/Solar/solar-cloud/android && JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew assembleRelease
```

The APK lands in `android/app/build/outputs/apk/release/app-release.apk` (the current one is also copied to `android/Solom.apk`).
- **Testing:** `./gradlew assembleDebug` makes "Solom (test)", which opens the local preview (`npx wrangler dev`, test data and the test passcode) at `10.0.2.2:8787`, the Mac as seen from the Android emulator. It installs beside the real app.
- **Before a new APK, raise `versionCode`** in `android/app/build.gradle.kts`. Android only installs it as an update when the number is higher.
- **The signing key** is `android/solom-release.jks`, and its passwords are in `android/keystore.properties`. Keep both safe and private. Android installs an update only if it is signed with the same key, so if they're lost the phone has to uninstall the app and install it fresh. Neither file is ever needed on the phone.
- **Installing on a phone:** send the APK (WhatsApp, Drive, USB). The first time, Android asks to allow installs from that app ("Install unknown apps"); it may also show a Play Protect check for an app it doesn't know. Then open Solom, enter the passcode, and long-press the home screen → Widgets → Solom to add the widget.

## Looking after it

- **Re-login before 20 May 2027.** That is when the SOLARMAN session chain itself expires. Until then the Worker renews access every 6 hours, even when nobody opens the app.
  - To renew, repeat step 5. Putting a new secret automatically restarts the chain.
  - System → *Connection* in the app shows the expiry date.
- **If the app shows "SOLARMAN sign-in expired"**, SOLARMAN has revoked the session. This happens, for example, if you log out everywhere or change your password. Repeat step 5.
- **The Wi-Fi logger goes quiet sometimes.** The app marks gaps as **No data** (hatched on the charts, and listed under Insights) rather than drawing them as zero. The panels usually kept producing during a gap, and the day total from the inverter's own counter is still right.
- **Updates.** Edit the files, then run `npx wrangler deploy`.
- **KSEB bills (once a month).** Bills are monthly, dated around the 3rd. There are two ways to add one, both under **System → Electricity bill**.
  - **Fetch from KSEB.** The Worker opens [kseb.in/knowyourbill](https://kseb.in/knowyourbill) with your consumer and mobile numbers, shows you KSEB's captcha, and after you type it KSEB returns the latest bill PDF. The app reads it and saves the numbers and the PDF straight away; if any number can't be read it shows them for you to check first. The captcha stays a manual step on purpose: the app never solves it. The numbers are saved once as Worker secrets:

    ```bash
    npx wrangler secret put KSEB_CONSUMER
    ```

    ```bash
    npx wrangler secret put KSEB_MOBILE
    ```

    Locally they live in `.dev.vars`. They are never sent to the browser. You get 8 captcha images an hour.

    **The Mumbai relay.** kseb.in only answers Indian internet addresses (tested 24 Nov 2026: India answers; Singapore, Tokyo, Hong Kong, Frankfurt and New York time out), and Cloudflare's servers don't count as Indian. So the Worker sends its kseb.in requests through `relay/`, a single function on Vercel's free Hobby plan pinned to Mumbai (`bom1`), at `https://solom-kseb-relay.vercel.app/api/k` (`KSEB_RELAY` in `wrangler.jsonc`).
    - It only fetches `kseb.in/knowyourbill`, the captcha image and `knowyourbilldetail`, only for a caller sending the shared key, and logs nothing. The consumer and mobile numbers pass through it to KSEB.
    - The key is a Worker secret, `KSEB_RELAY_KEY`, and the Vercel environment variable `RELAY_KEY` (Production). To change it, put the same new value in both, then redeploy the relay.
    - To update the relay: `cd relay && npx vercel@latest deploy --prod`. Always use `--prod`: preview URLs sit behind Vercel's login.
    - If the relay is down, the app says "KSEB blocks the cloud server. Use PDF instead." within 15 seconds, and the PDF button still works.
  - **PDF.** If KSEB's site is down, download the bill yourself and pick it with the PDF button. The phone reads it and shows the numbers it found: from grid, to grid, solar meter, bank before and after, and the amount. Correct anything that looks wrong, then tap Save.

  What is stored:
  - **Bill numbers:** kept for up to 60 bills, for the savings maths. They are only numbers and dates; no name, address, consumer, bill or meter numbers.
  - **The PDFs themselves:** kept for the newest 6 months only, and opened from the bill rows. These do contain the name and address printed on the bill. They sit behind the same passcode lock as everything else.
  - **What the app works out from them:** what the bill would have been without solar, the real saving, the bank balance and its value, the next bill, and what a kWh of your solar is actually worth. Every other ₹ figure in the app then uses that value instead of the flat rate under Settings.
  - **Tariff:** KSEB LT-1 domestic, in force from 1 April 2025 (`TARIFF` in `public/bill.js`). If KSERC revises it, update that table.
  - **Year-end payout:** KSEB pays for the units still in the bank on 31 March, before 30 April (KSERC Renewable Energy Regulations 2025, 28.4 (viii)). The app projects it from the last bill's bank balance: each day adds what the panels make minus what the home uses (home use from the last bill). Past days use the inverter's totals; days to come use that month's average, or the last 30 days' pace. It shows as **Payout** on Today, in Insights, and under System › Electricity bill. It doesn't model the 2% monthly banking charge or the time-of-day factors in the regulations, because KSEB hasn't applied them on the bills so far.
  - **Payout rate:** System › Settings. It defaults to ₹2.79, the regulation's rate (28.6) for solar connected under the 2025 rules; older connections get ₹3.08.
  - **Generation per bill** comes from the inverter when it covers the bill's days. KSEB's generation meter agrees with it over months, but one reading can split units wrongly between two bills (November 2026: meter 331, inverter 580). The next-bill estimate still uses KSEB's own numbers, since those decide KSEB's charges.
- **Output health.** The first Highlights card on Today, the Output row under System › Health and Insights › This month show how much of each day's sunlight the panels turned into power: the day's kWh ÷ (panel kW × that day's sunshine from Open-Meteo). It uses the median of the last week's sunny days (the last month's if the week was cloudy) and skips cloudy days, where the forecast sunshine is least reliable. **Excellent** is 80% or more, **Healthy** 70–80%, **Slightly low** 60–70%, **Low** under 60% (Low moves to Needs attention). It assumes 5 kW of panels; set the real figure (label watts × number of panels) under System › Settings › Panels.
- **Weather.** It comes from [Open-Meteo](https://open-meteo.com), which is free for personal use and needs no account or key. Only the village centre of Thodannur (`WX_LAT` / `WX_LON` in `wrangler.jsonc`) is sent, at most every 15 minutes. It drives the clouds, rain and lightning on the 3D roof, the weather chip on Today, "Rain likely from …", and "Tomorrow ~N kWh". That last estimate is learned from your own last month: kWh per unit of sunshine, times tomorrow's forecast sunshine.

## Local preview

```bash
npx wrangler dev
```

`.dev.vars` contains `MOCK=1`, so local preview serves a real snapshot of your data from `dev/fixtures.json` and never contacts SOLARMAN. That file is not uploaded as a secret and is ignored in production, but its data is bundled into the Worker. Delete the `MOCK=1` line to preview against live SOLARMAN. That also needs the token, set in `.dev.vars` as `SOLARMAN_REFRESH_TOKEN=…`.

## What's where

| Path | What |
|---|---|
| `src/index.js` | The Worker: token refresh and rotation, allowlisted SOLARMAN reads, edge caching, the 6-hour cron |
| `public/index.html`, `app.css`, `app.js` | The app: Today, History, Insights and System tabs (plain HTML, CSS and JS, no build step) |
| `public/scene.js`, `vendor/three.module.min.js` | The live 3D rooftop on Today (Three.js r170, served locally) |
| `public/bill.js`, `vendor/pdf*.min.mjs` | Reads KSEB bill PDFs on the phone (pdf.js 4.10 legacy build, loaded only when adding a bill), the KSEB tariff, and the savings maths |
| `public/fonts/` | Roboto (SIL Open Font Licence, `roboto-OFL.txt`), trimmed to the characters the app uses and served locally |
| Icons (in `public/index.html`) | [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) by Microsoft, 24 px regular, filled on the selected tab (MIT, licence in `public/vendor/fluent-LICENSE.txt`), inlined as an SVG sprite |
| `public/sw.js`, `manifest.webmanifest`, `icon-*.png`, `icon.svg` | Home-screen app shell; the app works offline from its last-good data. The icon is the Solom mark (sun over an S-shaped panel) in dark green on the lime gradient |
| `wrangler.jsonc` | Station and device IDs, the region server, the cron, the KSEB relay address |
| `relay/` | The KSEB relay on Vercel (Mumbai): one function, `api/k.mjs`, deployed separately |
| `PRODUCT.md` | What the app is for and the design rules it follows |

## Not done yet (your call)

- **Live consumption and export.** The inverter and logger only report generation. Home use and export come from the monthly KSEB bills, not live. A small energy meter on the main line would make them live.
- **Battery.** There isn't one.
- **Alerts** such as a push notification when the inverter stops at midday. This can be added with the cron and a notification service.

The settings under System › Settings (₹ per kWh, banked unit, grid CO₂ factor and panel size) are saved on each device. Once a bill is added, the Electricity row shows the value learned from your bills.
