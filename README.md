# Inkwell: a manga / manhwa / manhua tracker

Plain HTML/CSS/JS front end. Series data and covers come live from AniList (`graphql.anilist.co`, `s4.anilist.co`). Accounts, profiles and lists live in Firebase (Auth + Firestore), so nothing depends on localStorage.

## Files

- `index.html`, `css/style.css`: page shell and the liquid glass styling
- `js/app.js`: router and all views (home, browse, series page, profiles, list editor, auth)
- `js/anilist.js`: AniList GraphQL client
- `js/db.js`: Firebase Auth and Firestore layer
- `js/firebase-config.js`: **your keys go here**
- `firestore.rules`: security rules, paste into Firebase

## Setup (about 10 minutes)

1. Go to https://console.firebase.google.com and create a project (Analytics not needed).
2. **Build > Authentication > Get started.** Enable **Email/Password** and **Google**.
3. **Build > Firestore Database > Create database** (production mode, any region).
4. In Firestore, open the **Rules** tab, paste the contents of `firestore.rules`, and Publish.
5. **Project settings > Your apps > Web (</>)**. Register an app and copy the config into `js/firebase-config.js`.
6. Run it locally with any static server (ES modules don't work from `file://`):
   `python3 -m http.server 8000` then open http://localhost:8000
   Add `localhost` under Authentication > Settings > Authorized domains if it isn't there.

## Deploying

Any static host works: Firebase Hosting (`firebase deploy`), Netlify, Vercel, GitHub Pages or Cloudflare Pages. After deploying, add your domain under Authentication > Settings > Authorized domains.

## Notes

- Avatars and banners are cropped and compressed in the browser and stored in the profile document (Firebase Storage now needs a paid plan). Limits are enforced in the rules.
- Adult-flagged series are hidden from browse and search.
- Usernames are unique via a `usernames/{name}` lookup document claimed in a transaction.

## Ideas for next steps

Follows and an activity feed, comments on reviews, import from MyAnimeList/AniList exports, per-chapter progress buttons, dark/light toggle, Firebase App Check against abuse.
