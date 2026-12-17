# Mobile shared foundation

The files every mobile app needs the same way (the request helper, sign-in storage, the API address, the query
client, session events, fonts, page rights, live rights, the app version) live once, in `src/`.

Each app keeps a copy at the same path under its own `src/`, so its imports, Metro, TypeScript and EAS builds stay
as they are. Never edit an app's copy; edit the file here, then:

```
node mobile/shared/sync.mjs
```

CI runs `node mobile/shared/sync.mjs --check` and fails when an app's copy differs.

`apps.json` lists the apps; a file listed under `only` goes to those apps alone.
