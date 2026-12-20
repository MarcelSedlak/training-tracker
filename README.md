# Training Tracker

A personal ride-analysis app on GitHub Pages. It pulls Zwift and Wahoo rides from
[intervals.icu](https://intervals.icu), works out the analysis in your browser and saves
each ride to the **Cycling Training** folder in Google Drive.

App: https://marcelsedlak.github.io/training-tracker/

## What it shows

- **Dashboard:** FTP, race power trend, fitness (CTL), totals, coach notes, this week,
  weekly volume by intensity, fitness and fatigue, race power, endurance efficiency
  (NP per heartbeat), best power over the last 90 days, time split, interval sessions.
- **Ride detail:** NP, IF, TSS, variability, heart-rate drift, power and HR trace,
  time in power zones, power curve against your 90-day best, race comparison,
  rides done on the same day.

- **Food:** daily log by meal (breakfast, lunch, dinner, snacks, on the bike) against the
  day's targets from your weekly `<week>-nutrition.md` plan in Drive (or an estimate from your
  rides), with kcal, carbs, protein, fat, sugars, fibre and salt. Search Open Food Facts
  (packaged products) and USDA FoodData Central (basic foods), scan barcodes, scan a nutrition
  table with your camera to create foods, and save recipes with ingredients and servings. Fast logging: quick add (kcal and macros only),
  natural units ("1 slice"), remembered amounts, usual foods per meal with one-tap +, saved meals,
  and the plan's per-meal guidance shown on each meal.

Everything runs in the browser. Your keys are stored only in this browser's local
storage, never in this repository.

## One-time setup

### 1. Turn on GitHub Pages
Repository **Settings › Pages** › Source: *Deploy from a branch* › Branch `main`, folder `/ (root)` › Save.

### 2. intervals.icu
1. In intervals.icu **Settings**, connect **Zwift** and **Wahoo** directly (not via Strava:
   rides that arrive through Strava cannot be read through the API).
2. In **Settings › Developer Settings**, copy your **API key** (and athlete ID).
3. In the app, open **Settings**, paste the key and tap **Save and test**.

### 3. Google Drive (so Claude can read your rides)
1. Go to https://console.cloud.google.com and create a project, e.g. *Training Tracker*.
2. **APIs & Services › Library**: enable **Google Drive API**.
3. **Google Auth Platform › Branding**: app name *Training Tracker*, your email.
   **Audience**: *External*, keep it in **Testing**, and add your own Gmail as a test user.
   **Data access**: add the scope `.../auth/drive`.
4. **Clients › Create client** › *Web application* › Authorized JavaScript origins:
   `https://marcelsedlak.github.io` (no redirect URIs needed).
5. Copy the **client ID** into the app's Settings and tap **Sign in with Google**.
   Google warns that the app isn't verified: it's your own app, so choose *Continue*.

## Where files go in Drive

```
Cycling Training/
  weeks/
    2026-W51_2026-12-14/
      ride-2026-12-19-1011-race-stage-2-zracing-halo-series.json   ← analysis
      ride-2026-12-19-1011-race-stage-2-zracing-halo-series.fit    ← original file
```

Food logs are saved as `food-log-YYYY-MM-DD.json` in the same week folders, and your own
foods and recipes are backed up to `Cycling Training/nutrition/food-library.json`.

Week folders use the existing `<ISO week>_<Monday>` names and are created when missing.
The app only adds `ride-*` files. It never changes plans, `progress.md` or anything else.

Each JSON file holds: name, start, type, duration, distance, avg/NP/max power, IF, TSS,
VI, EF, heart-rate drift, HR, cadence, kJ, category (race, hard, easy), FTP used,
seconds in each power zone (Z1–Z7), the power curve (1 s to 60 min) and
300-point power and heart-rate series.

## Files

- `index.html`, `styles.css`: page and look
- `js/app.js`: views, sync, Drive saving
- `js/api.js`: intervals.icu and Google Drive clients
- `js/metrics.js`: NP, TSS, zones, power curve, drift, ISO weeks
- `js/charts.js`: SVG charts
