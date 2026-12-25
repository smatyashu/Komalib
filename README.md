# KOMA 駒 · Koma Library

Track, rate and review manga, manhwa and manhua. Data and covers come from AniList; accounts and lists live in Firebase (Auth + Firestore). Plain HTML/CSS/JS, no build step, hosted on Netlify.

- `js/tracker.js` reading-tracker logic (streaks, goals, stats, calendar), unit-testable
- `js/app.js` the app (routing, pages, dialogs)
- `js/insights.js` genre stats, taste matching, recommendations
- `js/importer.js` AniList and MyAnimeList list import
- `js/db.js` Firebase access
- `netlify/functions/chapters.js` looks up the latest chapter number of ongoing series, so "chapters read" is capped at the real total

## Features

Tracker (calendar, streaks, weekly goal, back-dating, undo), list import from AniList or a MyAnimeList export, taste stats, taste match with other users, recommendations, "N new" chapter badges, tags and reread counts, CSV/JSON export, year in review, release calendar, account deletion, legal pages, people search (by username or display name, `@` for username only), installable PWA.

## Run it locally

```
python3 -m http.server 8000   # then open http://localhost:8000
```
Do not open `index.html` by double-clicking: ES modules need a server. Add `localhost` to Firebase Authentication > Authorized domains to sign in locally. `npx netlify dev` also runs the chapter-total function.

## Install it as an app

KOMA is a PWA. On a phone, open the site and choose "Add to Home Screen" (iOS Safari: Share > Add to Home Screen; Android Chrome: menu > Install app). The app shell works offline; lists and series data need a connection. After changing site files, bump `VERSION` in `sw.js` so installed copies refresh.

## Deploy

Push to GitHub; Netlify publishes the repo root. `404.html` is served automatically for unknown paths.

KOMA does not host or link to any reading sites. It is a tracker only.

## Before you go public: checklist

1. **Fill in the legal pages.** `terms.html`, `privacy.html` and `legal-notice.html` have yellow `[PLACEHOLDERS]` (your name, address, email, country, data protection authority). Replace every one. They are templates, not legal advice: have them checked for your country.
2. **Allow account deletion in Firestore.** In the Firebase console, Firestore > Rules, change the `users/{uid}` rule from `allow delete: if false;` to
   `allow delete: if request.auth != null && request.auth.uid == uid;`
   and Publish. Without this, "Delete my account" shows an error.
3. **Domain.** The SEO files use `https://komalib.netlify.app`. If you get your own domain, find-and-replace it in `index.html`, `sitemap.xml`, `robots.txt` and the four legal pages, then submit the new sitemap in Google Search Console.
4. **After changing site files**, bump `VERSION` in `sw.js`.

## Navigation

Icon-only side menu on desktop, floating tab bar on phones. The menu button (or `Ctrl/Cmd + K`) opens Browse, Top charts, Calendar and search. On your profile, `Edit` shows the pencils for choosing what each shelf displays.
