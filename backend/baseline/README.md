# Baseline snapshot — new environments only

A new, empty database is built from `snapshot/` in one step, instead of replaying every migration. The early
migrations assume tables that existed before migrations did, so they cannot build an empty database anyway.

**Existing databases never use this.** They keep running `node migrate.js up` as before; nothing here changes
how they migrate.

## Build a new database

1. Create an empty database and point `backend/.env` (`DB_NAME` …) at it.
2. From `backend/`:

   ```bash
   INIT_ADMIN_PASSWORD='<choose one>' npm run migrate:init -- --admin-email you@example.com --admin-name "Your Name"
   ```

   This:
   - refuses to run on a database that has tables or migration history;
   - sets the database collation to the snapshot's;
   - creates the tables, views, functions and procedures;
   - loads the reference data (pages, rights, roles, document types, lookups, system ledger heads);
   - adds the foreign keys and triggers;
   - records the migrations the snapshot contains as applied;
   - creates the first `super_admin` login (only with `--admin-email`);
   - then runs every migration newer than the snapshot, as `up` would.

If it stops part-way, drop the database, create it again, and rerun `init`.

Plain `npm run migrate` on an empty database does the same build (without creating a login), so running the usual
command on a new database no longer fails at migration 001.

## Renumbering a migration

When two branches pick the same number, renumber the later file by changing only its number
(`752-flexible-week-off.sql` -> `753-flexible-week-off.sql`). `migrate.js` sees a logged name whose file is gone and
one unrun file with the same name after the number, and moves the history row to the new name, so databases that
already ran it do not run it again. Any other rename still needs a pair in `RENAMED_MIGRATIONS` in `migrate.js`.

## Refresh the snapshot

Every migration also runs on top of the snapshot through `init`, so the snapshot only needs refreshing when the
list of migrations it leaves to `init` gets long.

1. Use a database with every migration applied and only real setup data. Production, or a fresh copy of it, is
   best: a developer database also carries test roles and test masters into the snapshot.
2. From `backend/`, with `.env` pointing at that database:

   ```bash
   npm run baseline:snapshot
   ```

   This only reads from the database. It rewrites `snapshot/`.
3. Commit `snapshot/` together with any change to `reference-data.json`.

`reference-data.json` lists the tables whose rows go into the snapshot. Each entry can have an optional `where`
filter. Users, business data and per-company rows stay out.

Some reference rows point at rows that are left out, for example `CreatedBy` pointing at a user. Those pointers
are set to NULL. Where the column cannot be NULL and points at a user, the row is given to a placeholder "System"
user (id 1). That user is discontinued and cannot sign in. Any other such pointer stops the snapshot and names
the table to add or filter.

## Files

| File | Contents |
| --- | --- |
| `snapshot/1-schema.sql` | Schemas, tables (columns, defaults, keys, checks, indexes), views, functions, procedures |
| `snapshot/2-data.sql` | Rows of the tables in `reference-data.json` |
| `snapshot/3-foreign-keys.sql` | Foreign keys, added after the data |
| `snapshot/4-triggers.sql` | Triggers, added last, so loading the data does not fire them |
| `snapshot/migrations.json` | Collation, counts, and the migrations the snapshot contains |

Do not edit `snapshot/` by hand; regenerate it instead. Its files are stored byte for byte (`-text` in
`.gitattributes`), so view and trigger text matches what SQL Server holds.
