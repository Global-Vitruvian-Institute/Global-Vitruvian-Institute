# Supabase setup

Project: `Vitruvian` (`https://qplbfsnhrrsmudpnppoy.supabase.co`, `us-east-1`).

Do not reset an existing project or re-run initial migrations over live data.
Use a staging project or disposable local database for synthetic write tests.
The learning-platform release below is additive; no production database changes
have been applied as part of its implementation.

## 1. Run the schema

Open **SQL Editor → New query** and run the migrations **in order**:

1. [`supabase/migrations/20261122000001_initial.sql`](../supabase/migrations/20261122000001_initial.sql)
2. [`supabase/migrations/20261122000002_reading_stats.sql`](../supabase/migrations/20261122000002_reading_stats.sql)
3. [`supabase/migrations/20261122000003_review_hardening.sql`](../supabase/migrations/20261122000003_review_hardening.sql)
4. [`supabase/migrations/20261122000004_repair_functions.sql`](../supabase/migrations/20261122000004_repair_functions.sql)
5. [`supabase/migrations/20261122000005_open_signup.sql`](../supabase/migrations/20261122000005_open_signup.sql)
6. [`supabase/migrations/20261201000006_learning_platform.sql`](../supabase/migrations/20261201000006_learning_platform.sql) — then publish the generated catalog below.

Migration 0001 creates profiles, invitations, submissions, evidence, reviews,
reading statistics, row-level security, and the private `evidence` bucket
policies. Migration 0002 adds `account_stats` and the two activity RPCs
(`record_note_view`, `add_active_time`). Migration 0003 adds transactional
reviews, review history, and the pin RPC, and closes direct edits to reviewed
work. Migration 0004 repairs those functions if an earlier run partially
failed. Migration 0005 opens participant sign-up while keeping staff roles
invite-only. A project that applied earlier files manually must be baselined
before enabling the GitHub integration; see [Automatic migrations](#automatic-migrations).

## Automatic migrations

The files use Supabase's timestamped names and `supabase/config.toml` is present, so
the GitHub integration can apply future migrations on a push to `main`.

Baseline the migrations already applied by hand **once**, in the SQL editor:

The history table does not exist until the CLI or integration first runs. Create it,
then record the manual migrations:

```sql
create schema if not exists supabase_migrations;

create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[] not null default '{}',
  name text,
  created_by text,
  idempotency_key text
);

insert into supabase_migrations.schema_migrations (version, name) values
  ('20261122000001', 'initial'),
  ('20261122000002', 'reading_stats'),
  ('20261122000003', 'review_hardening'),
  ('20261122000004', 'repair_functions'),
  ('20261122000005', 'open_signup')
on conflict (version) do nothing;
```

Then enable **Deploy to production** in the Supabase GitHub integration. Until that
baseline exists, the integration would try to re-run `initial` against existing
tables and fail. There is no staging database on the free plan; migrations go
straight to production.

New migrations must use `supabase migration new <name>` or a 14-digit timestamp
prefix, and should be reviewed before merging to `main`.

## 2. Create the first admin

Reading is public and sign-up is open: a new account becomes a `participant` by
default. Staff roles require an invite. In the SQL editor:

```sql
insert into public.invites (email, role)
values ('you@example.com', 'admin');
```

Use the address that will own the account. The first sign-in consumes the invite
and creates the profile with that role. Never set roles from the browser.

## 3. Configure email sign-in

**Authentication → Sign In / Providers → Email**:

- Enable email sign-in.
- Enable one-time codes (OTP), not only magic links.
- Edit both the **Magic Link** and **Confirm signup** email templates so they
  include `{{ .Token }}`; the reader asks for a six-digit code. A first-time
  invitee receives the confirmation template, not the magic-link one.

**Authentication → URL Configuration**:

- Site URL: the staging or production site URL.
- Redirect URLs: localhost preview, staging, production.

The project must be able to send email. Supabase's default sender is rate
limited and only suitable for first tests; add a custom SMTP sender before real
participants.

## 4. Verify the database

After migrations 0001–0005, **Table Editor** should show:

`invites`, `profiles`, `submissions`, `evidence`, `reviews`, `reading_stats`,
`account_stats`.

Storage should show a private `evidence` bucket.

Quick checks in the SQL editor:

```sql
select tablename, rowsecurity from pg_tables where schemaname = 'public';
select id, public from storage.buckets where id = 'evidence';
select proname from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('record_note_view', 'add_active_time', 'review_submission', 'set_submission_pin', 'review_history');
```

Every listed table should have `rowsecurity = true`; the bucket should be
private; all five RPCs should be present.

## 5. Client configuration

`reader/public/supabase-client.js` implements email OTP, session refresh, REST
reads/writes, private evidence upload, and signed downloads without adding a
framework or bundler. `reader/public/supabase-store.js` adapts it to the same
operations as `demo-store.js`, and `reader/public/store-config.js` picks the
store at boot from a small public config file:

```json
{ "mode": "local" }
```

```json
{ "mode": "supabase", "url": "https://<project>.supabase.co", "publishableKey": "sb_publishable_…" }
```

The file is `reader/public/supabase-config.json`; the build copies it to `dist/`
unchanged, so the deployed site is configured without rebuilding.

- `mode: "local"`, a missing file or an unreadable file keeps the browser-only
demo. The notes always load.
- `mode: "supabase"` with both fields selects Supabase. If Supabase cannot be
reached, the notes still load and the account region explains the failure; a
rejected refresh token returns the reader to the signed-out state instead of
stranding them.
- `mode: "supabase"` with a missing `url` or `publishableKey` is treated as an
incomplete configuration: the notes load, and the account region says account
features are unavailable. It does **not** silently fall back to local storage.

The browser only ever receives:

- Project URL.
- Publishable key (`sb_publishable_…`).

Never ship the secret / `service_role` key.

## 6. Verify with two participants and one reviewer

Before any real account exists:

1. Participant signs in with an invited email.
2. Participant logs a reflection and a file; both appear after reload.
3. A second participant cannot read the first participant's rows or files.
4. Reviewer sees both, verifies one, requests changes on the other, and the
decision appears in the participant's review history with the reviewer's
address.
5. Participant sees the decision but cannot change status directly.
6. Participant pins and unpins the reviewed submission from User info.
7. Participant cannot delete or replace the verified submission or its file.

## Learning platform release

Migration `20261201000006_learning_platform.sql` adds the learning profile,
qualification metadata, reusable-definition enforcement registry, activity
instances, participant membership, and participation records. It does not
rewrite the existing profiles/submissions or grant self-selected roles staff
privileges. Private instance/evidence authorization is enforced by RLS and narrow
RPCs. The restricted-admission policy is intentionally undefined and fails closed.

**This migration has not been applied to the live project by the coding agent.**
Review and test it in staging first, then apply it using the project's existing
migration process. Do not mark `0006` baselined unless it has actually run.

### Publish the catalog with the same release

The migration intentionally contains no hardcoded activity seed. Generate its
validated enforcement projection from the same Markdown used by the browser:

```sh
npm run build
# Review dist/learning-catalog.sql
```

Apply **`dist/learning-catalog.sql` after migration 0006**, using an owner/service
role in the SQL editor or a protected deployment process. Never put that
credential in the site. Re-apply the generated projection when activity metadata
changes. It upserts published definitions and withdraws removed offers without
deleting historical instances. An empty registry fails closed for account starts;
public reading and browser-local guest activities still work.

For a fresh development/staging database with an explicitly chosen direct URL:

```sh
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261201000006_learning_platform.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f dist/learning-catalog.sql
```

These commands are **not** an instruction to run against production or an already
migrated database. Ensure prerequisites 0001–0005 are present.

### Acceptance checks with synthetic staging accounts

1. Signed out: Course, Explore, catalog, all previews, and template resources
   remain readable. Guest plans/completions survive reload; storage errors retain
   the form. Public previews do not wait for the account service.
2. Sign in: use Me's explicit import to move guest activities once. Retry an
   interrupted import and confirm no duplication or asserted verification.
3. Self-select a learning role/account type; create an organized instance and
   copy its invitation. An unrelated learner sees only safe join metadata before
   joining, never notes, roster, or submissions.
4. Join as a different learner, acknowledge requirements, and submit a reflection
   plus evidence file/artifact. Confirm only that learner, the linked organizer,
   and issued staff can read the files. Another organizer/participant cannot.
5. Organizer requests changes with feedback; participant resubmits the same
   participation; organizer verifies. No self-verification or duplicate record.
6. Confirm session state is independent of participation outcome, verified work
   appears in Me, and the organizer can still use Learn/Activities personally.
7. Direct browser table writes, forged staff roles/qualification claims, wrong
   submission ownership/activity links, bypassed requirements, example starts,
   and undefined restricted admission are refused.

`npm test` includes these SQL authorization/uniqueness invariants in a disposable
local PostgreSQL cluster where server binaries are available; the browser suite
uses only the isolated local demo. Neither is proof that the live release has
been applied or accepted.
