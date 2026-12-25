# KOMA 駒 · Koma Library

KOMA is a manga tracking platform for manga, manhwa, and manhua. It allows users to organize their reading lists, track progress, rate and review series, explore statistics, and discover new titles.

## Features

- **Reading Tracker:** Track reading progress, maintain daily streaks, set weekly goals, and view reading activity through a calendar.
- **Library Management:** Organize series into custom lists and shelves, add tags, track rereads, and monitor newly released chapters.
- **Import & Export:** Import reading lists from AniList and MyAnimeList, and export your library in CSV or JSON format.
- **Statistics & Insights:** View reading statistics, genre distributions, personal taste analysis, and yearly reading summaries.
- **Recommendations:** Discover new series based on reading habits and compare your taste with other users.
- **Release Calendar:** Keep track of upcoming releases and follow the latest chapters of ongoing series.
- **Social Features:** Find other users by username or display name and explore their profiles and reading preferences.

## How It Works

KOMA uses **AniList** as its primary source for manga metadata, including series information and cover artwork.

**Firebase Authentication** handles user accounts and sign-in, while **Cloud Firestore** stores personal libraries, reading progress, reviews, ratings, and other user data.

A **Netlify serverless function** retrieves the latest chapter counts of ongoing series, allowing the tracker to keep reading progress within the actual available chapter count.

The application is built using vanilla HTML, CSS, and JavaScript, without a frontend framework or build process. It is hosted on Netlify and is also available as an installable Progressive Web App (PWA).

## Navigation

KOMA features an icon-based sidebar on desktop and a floating navigation bar on mobile. Its main sections include browsing, top charts, the release calendar, and search.

User profiles provide customizable shelves, allowing users to choose how their libraries are displayed.

## Privacy & Scope

KOMA is exclusively a manga tracking and library management platform. It does not host, distribute, or link to manga reading websites or copyrighted manga content.
