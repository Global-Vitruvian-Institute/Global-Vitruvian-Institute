# Vitruvian Institute

A public-first learning platform built from Markdown, with independent learning,
collaborative activity instances, and an organizer workspace. A static build runs
on GitHub Pages; Supabase provides account persistence and private evidence.

**Learn, the activity catalog, and every published preview are readable without
logging in.** Independent activities can also be saved in this browser as a
guest. An account adds cross-device persistence, organized participation, roles,
and file uploads; it does not unlock the teaching material.

## Areas

- **Learn:** Course is an ordered book-like path. Explore opens the same notes
  through links, search, backlinks, and hover previews. Neither path is a set of
  enforced prerequisites. The reading position survives detours into other areas.
- **Activities:** search/filter the catalog, read full previews, see requirements
  when proceeding, plan or start an undertaking, resume working notes, and record
  completion. **My activities** tracks plans, ongoing work, and completed work.
- **Organize:** users with a self-selected educator/organizer type or learning
  role create dated instances, copy invitations, manage participants, and verify
  submitted participation. The organizer retains the complete learner experience.
- **Me:** completion credentials (self-reported vs verified), qualifications,
  badge state, activity summary, account roles, and existing reading/portfolio
  records. Settings and issued-staff Admin remain separate account views.

The catalog includes six available activities and two read-only templates showing
workshop/field-visit formats. The templates are not actual events, funded trips,
or vetted educational offers. There is no messaging or social-network layer.

[Architecture, the 28-item checklist, and deferred decisions](docs/learning-platform.md)

## Status and deployment

- **Published site:** https://global-vitruvian-institute.github.io/Global-Vitruvian-Institute/
- **Repository:** https://github.com/Global-Vitruvian-Institute/Global-Vitruvian-Institute
- **Supabase project:** https://supabase.com/dashboard/project/qplbfsnhrrsmudpnppoy

The learning-platform changes are implemented and tested locally. **This work has
not applied database changes or deployed the site.** Production account saves
need migration `20261201000006_learning_platform.sql` and the generated catalog
projection. Existing reading, authentication, reflection/evidence, portfolio and
statistics data are preserved; no production reset is required or performed.

See [Supabase setup](docs/supabase-setup.md#learning-platform-release) before
releasing. An unapplied learning schema is reported honestly in the account
workspace; public content and browser-local guest work remain available.

## Local development

Requires Node.js 22+. Install dependencies and build:

```sh
npm ci
npm test
npm run build
```

For an **isolated, synthetic browser-local demo** (no production backend):

```sh
node scripts/preview.mjs
# http://127.0.0.1:4187/
# PREVIEW_PORT=4190 node scripts/preview.mjs  # if the default is occupied
```

The preview serves `dist/` and overrides account configuration to `mode: local`.
It also serves under `/vitruvian/` to check project-subpath hosting. Rebuild after
source changes. It never attaches to an existing browser or uses production data.

The local demo is **not secure authentication**. IndexedDB holds accounts,
submissions, uploaded bytes, learning instances and reading statistics; guest
work uses localStorage. Anyone with this browser profile can inspect or change
that data. It does not sync and can be lost when storage is cleared. Sign in
with any synthetic email and the displayed code **482913**. The issued-staff
fixture `admin@vitruvian.demo` has the separate demo Admin capability.

A plain static server instead uses the built site's actual configuration:

```sh
python3 -m http.server 4182 --bind 127.0.0.1 --directory dist
```

Do not use that production-configured preview for synthetic write tests.

## Content model and authoring

| Object | Source |
| --- | --- |
| Curriculum content | `vault/*.md` |
| Activity definition | `activities/*.md` → `bootstrap.activities` |
| Activity instance | Guest storage / account store / `learning_instances` |
| Participation record | Guest storage / account store / `learning_participations` |

Edit a lesson once in the vault. `vault/Course.md` orders links to those same
lessons under chapter headings. Concept notes can remain Explore-only; optional
`parents` frontmatter adds breadcrumbs. No lesson copies or additional taxonomy
are needed for the two reading presentations.

Activity Markdown contains the public preview and normalized independent
metadata. The build validates references, enums, requirements, and safe links
before replacing its output. There is no fallback hardcoded catalog.
`dist/learning-catalog.sql` is generated from the exact same definitions for
server enforcement; it is owner-applied, not run by the browser.

See [writing.md](docs/writing.md) for the minimal curriculum proposal, activity
schema, wikilinks, optional inline reflections, and chart syntax. Markdown HTML
is disabled. Notes tagged private are excluded from the build, **but committed
files in this public repository are still public**. Do not commit private notes,
secret credentials, or participant data.

## Participation and permissions

- Independent plans and completions work signed out, with storage disclosed
  before saving. New guest learning stays separate until **Me → Import browser
  activities**; failed imports retain the originals and retries do not duplicate
  work. Older inline reader reflections retain their existing sign-in merge path.
- A participation belongs to a joined learner on a specific instance. A
  self-report is completed; evidence and organizer-method work await verification.
  Changes requested include feedback and can be resubmitted. Self-verification
  and duplicate completion records are refused.
- Organized session state is controlled by its organizer and does not award
  credentials. Each participant encounters the same instance through Activities.
- Working notes, rosters, and submitted work are private. Linked organizers and
  issued reviewers may inspect submitted evidence; fellow participants cannot.
- Evidence: at most 3 files, 2 MB each, 4 MB total. New activity-workspace evidence
  downloads as inert bytes, including HTML/SVG/PDF; object URLs are released on
  navigation. Artifact links must be http(s).
- Learner / Educator-Organizer and learning roles are self-selected for now.
  Issued `admin`/`reviewer` privileges are separate. Qualifications are distinct
  metadata, not self-issued credentials or formal gates. Vetting, safeguarding,
  qualification pathways, broader sharing, and restricted-access admission still
  need policy decisions.

Existing inline reflections, evidence, pinned portfolio, activity collection and
reading estimates remain in Me; they are not silently promoted to new verified
credentials. Finding support remains an optional private/offline exercise with
no response collection: see [support-activity.md](docs/support-activity.md).

## URLs and reader preferences

All routes are ordinary query parameters, including under a GitHub project path:

```text
?course=guide&note=Orientation              Course
?note=Attention                             Explore
?view=activities                            public catalog
?view=activities&activity=Breath             public preview
?view=activities&section=my-activities       participant tracker
?view=activities&instance=<id>               undertaking or invitation
?view=organize&instance=<id>                 organizer workspace
?view=account                               Me
?view=settings                              settings
```

Reading parameters and fragments survive page changes and browser Back/Forward.
Explore defaults to one note per page; stacked notes remain an advanced Reading
setting. Random note is opt-in. Appearance settings offer local light/dark
palettes and an editorial reading face; no login is needed. Adapted palette
licenses are cited under `reader/public/themes/`.

## Tests

```sh
npm test                 # content/build, domain, store, SQL authorization, routing, UI logic
npm run test:browser     # isolated browser workflows + existing reader regressions
```

The browser suite builds and serves the site on a separate test port with
browser-local synthetic fixtures, including a `/vitruvian/` prefix. Each test
uses a fresh context. It covers public browsing before account startup, failed
storage, plan/resume/completion/import, invitation/join, evidence/review/
resubmission, private records, mobile layout, and reader/history preservation.

Playwright is resolved from `PLAYWRIGHT_MODULE`, this repository, or a sibling's
installation. By default the suite launches headless Chrome, never a user's
profile (`DEMO_CHANNEL=bundled` selects Playwright Chromium). It reports a skip
if Playwright is unavailable. SQL tests start a disposable local PostgreSQL
cluster when server binaries exist; otherwise that test reports a skip. No test
connects to the deployment database.

## Publish

GitHub Pages builds `dist/` using `.github/workflows/pages.yml` on a push to
`main`. Review and apply the database migration and generated catalog before
releasing account-backed learning features. Never ship an owner/service-role key;
the public runtime configuration contains only the project URL and publishable
key. [Production plan](docs/production-plan.md) and
[Supabase setup](docs/supabase-setup.md) retain the backend operational details.
