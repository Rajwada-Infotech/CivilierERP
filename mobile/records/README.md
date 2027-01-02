# Civilier Records

React Native (Expo SDK 58, TypeScript) app for CivilierERP records. It talks to the same backend as the web app.
Scaffolded from `mobile/finance-material`: sign-in, the drawing-sheet theme, profile,
push notifications and in-app / OTA updates are in place; the record screens are still to be built.

## Getting started

```bash
cd mobile/records
cp .env.example .env   # set EXPO_PUBLIC_API_URL to your backend
npm install
npm start
```

## Before the first build

- `eas init` to create the Expo project (writes `extra.eas.projectId` into app.json), then `eas update:configure`
  for OTA updates (writes `updates.url`). The finance-material project's ids were left out on purpose.
- Add `"records"` to `APP_CATALOG` in `backend/routes/appReleases.js` (and a line in `src/pages/DownloadAndroidApp.tsx`)
  so in-app updates and push for this app work. Until then the update check gets "Unknown app." and stays quiet.

## Adding a screen

1. API client in `src/api/` using `fetchWithAuth`.
2. Screen in `src/screens/records/`, built from `src/components/sheet` (SheetFrame, TitleBlock, Detail, Register).
3. Register it in `src/navigation/MainStack.tsx`. The app opens on Records; there is no Modules menu.

App: `com.rajwadainfotech.civilierrecords` · scheme `civilierrecords` · push/update key `records` · X-Client `mobile-records`.
