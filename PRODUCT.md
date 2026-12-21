# Product

<!-- impeccable:product-schema 1 -->

> Inferred from the owner's chat brief on 2026-11-21 while they were away; not yet confirmed in an interview. Items marked (inferred) need confirmation.

## Platform

web

## Stack

Delegated: static HTML/CSS/JS served as Cloudflare Workers static assets, with a Worker API (`src/index.js`) proxying a fixed set of read-only SOLARMAN Smart portal endpoints. Chosen because the owner asked for Cloudflare hosting and remote access without a home server.

## Users

One household: the owner of a 5 kW rooftop solar system in Kerala, India, checking it from their iPhone, mostly while away from home (remote monitoring is the stated core purpose). Family members may glance at it too (inferred).

## Product Purpose

Replace the vendor app (SOLARMAN Smart), which the owner finds basic and poorly displayed, with a personal dashboard that shows what the system is doing right now, how today compares with normal, and whether anything needs attention. Success: the owner opens it from anywhere, understands the system's state in seconds, and learns something from the data (patterns, records, problems) without digging.

## Positioning

A single-household instrument built around one specific roof's real history, not a fleet portal: it can say "today is your 3rd best November day" or "the inverter dropped out for 20 minutes at 11:50", which a generic vendor dashboard does not.

## Operating Context

- Opened on an iPhone, often outdoors or on the move, added to the home screen as a web app. Also opened on a Mac browser (inferred).
- Data refreshes about every 5 minutes (the logger's upload cadence to Solarman's cloud).
- The session with Solarman lasts until a fixed expiry (currently 20 May 2027); the owner must log in again on indiahome.solarmanpv.com and update the token before then.

## Capabilities and Constraints

- System: single-phase on-grid string inverter (Deye-protocol, rated 5000 W, 1 MPPT, one PV string in use), Solarman Wi-Fi logger. No battery, no consumption meter, no export meter: only generation data exists. Do not show consumption, battery, or grid import/export as if measured.
- Data available: live AC power, today/month/year/lifetime kWh, 5-minute day curve, daily totals since commissioning (18 Apr 2026), monthly totals, inverter detail (PV voltage/current/power, grid voltage/current/frequency, radiator temperature, state).
- Read-only. The app never changes inverter settings.
- Money and CO₂ figures are estimates from a tariff/emission factor the owner can adjust; label them as estimates.
- Weather forecasts are not wired (would need sending location to a third-party service; awaiting owner decision).

## Evidence on Hand

- Real data snapshot for local preview: `dev/fixtures.json` (days, months, year, lifetime, device readings as of 21 Nov 2026).
- Name: **Solom** (solar + home). Logo: the owner's mark, a sun with rays over an S-shaped solar panel, traced to vector and shown in dark green on the lime gradient (`public/icon.svg`, `icon-*.png`).

## Product Principles

1. State first: the first glance answers "is it working, and how well right now?"
2. Compare against this roof's own history, not abstract benchmarks.
3. Never present an estimate or a missing measurement as a fact.
4. Calm when normal, unmistakable when something is wrong.
5. Works one-handed on a phone, offline-tolerant when the network is poor.

## Accessibility & Inclusion

Readable outdoors in bright sun on a phone (contrast, size). Respect reduced-motion preferences.

## Design direction (owner's decisions, 21 and 23 Nov 2026)

- iOS app structure with current components: a floating capsule tab bar (Today, History, Insights, System), sheets, pill segmented controls, rounded cards.
- Very little text. Short labels, one-line insight details, no instructional notes or explanatory subtitles.
- Roboto (self-hosted variable font, OFL), at the standard iOS text sizes (17 body, 15 secondary). Light and regular weights; medium (500) at most, for titles only. Never bold.
- Accent: lime to green gradient (#e4fbae → #a3e635 → #22c55e) for the active tab and buttons; solid lime for text and charts. No yellow or orange accents; orange only marks warnings.
- Today opens on a live 3D rooftop (Three.js): the sun follows the real time of day, light streams into the panels in proportion to live output, and energy pulses run to the inverter. Night shows the moon and stars. No flow is drawn when the inverter is not reporting production.
- The scene shows the real panel layout: 2 rows of 5 on a steel frame over the flat roof, inverter at the right end.
- Money is honest: once a KSEB bill is added, every ₹ figure uses what a kWh of this roof actually saved on those bills (tariff slabs, net metering, banked units at the settlement rate), not a flat rate. For this home that is about ₹3.5/kWh, because most solar is exported and banked.
- The sky is live: real sunrise and sunset, and Open-Meteo weather for Thodannur (clouds, rain, lightning, mist). The light flow still follows only the inverter's measured output.
- iOS system colours, light and dark. Orange is the one accent; green and red only for status.
- English only. No themes, languages or decoration the owner did not ask for.
- Phone first: one-handed, readable at a glance.
