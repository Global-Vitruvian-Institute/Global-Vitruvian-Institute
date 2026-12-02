# Learning platform

**Status:** implemented and tested locally. The live Supabase project has **not**
been changed as part of this work. Account persistence requires migration `0006`
and publication of the generated activity registry; see
[supabase-setup.md](supabase-setup.md#learning-platform-release).

## Public first

Learn, the activity catalog, and every published activity preview work without
sign-in. They do not wait for authentication, account configuration, or writable
browser storage. The preview includes purpose, objectives, experience, materials,
instructions, completion, and curriculum links.

Sign-in is for account persistence, joining organized sessions, roles, and file
uploads—not for viewing teaching material. Independent activities can be planned,
started, resumed, and completed as a guest. Browser-only storage is disclosed
before saving. A failed save keeps the form and reports the failure.

Session rosters, working notes, and submitted work are private. Following an
invitation needs an account to inspect the session's limited join preview; this
does not gate the underlying public activity definition. Broad sharing and
restricted-session admission are deliberately not implemented.

## Four objects, plus the account

| Object | Source / persistence | Responsibility |
| --- | --- | --- |
| Curriculum content | `vault/*.md` | Knowledge and readings. The same note HTML is used in Course and Explore. |
| Activity definition | `activities/*.md` → `bootstrap.activities` | Public, reusable description, independent metadata, instructions, requirements, completion methods. |
| Activity instance | Guest localStorage / account IndexedDB / Supabase `learning_instances` | A particular undertaking: owner, optional organizer, participants, planned date, working notes, lifecycle state. |
| Participation record | Same persistence / `learning_participations` | One participant's completion on one instance: method, reflection, artifact or file submission, outcome, feedback, verifier. |

Definitions are not scheduled events. Starting creates an instance; joining an
organized instance does not create another definition. An organizer's session
state is separate from each learner's completion. A session can be finished while
a participant still needs to submit or revise their work.

Accounts extend the existing authentication profile with `accountType`,
self-selected learning roles, and separately recorded qualifications. An
Educator/Organizer retains all learner functionality. A learner can also enable
an organizing role. Those capabilities do not grant the issued staff roles
`admin` or `reviewer`.

### Curriculum proposal

The minimal current proposal is intentionally not a new taxonomy:

- Each concept or lesson is one Markdown file with a title and ordinary links.
- `vault/Course.md` is an ordered outline of links to those same files, grouped
  under chapter headings. It contains no lesson copies.
- Optional `kind: concept` keeps a reference note Explore-only; optional
  `parents` supplies breadcrumbs. Neither is an access gate or prerequisite.
- An activity definition references relevant notes through `curriculumIds` and
  ordinary wikilinks. It does not replace the teaching material.

The exact authoring contract is in [writing.md](writing.md). This is a minimal
working proposal, not a decision that these two presentations must last forever.

## Independent activity metadata

The published contract carries subject, format, participation, setting,
facilitation, support, suitability, qualification references, coordination, and
access, plus lifecycle and availability. No activity is assigned to a rigid
"independent / collaborative / institutional" class. Filter axes are independent;
organizers can use any available definition, including individual practice.

Suitability is descriptive, not an inferred age gate. Qualification references
are metadata, not automatically enforced gates. Recommendations, warnings, and
requirements are distinct entries. Only required acknowledgements block
initiation; the applicable entries are shown when starting, planning, organizing,
or joining. Explicit `restrictions.start` can require an account or organizer.
Undefined restricted-access admission fails closed, while the preview stays public.

The catalog currently has six available definitions and two read-only organized
experience templates. The workshop and field visit are **not** actual events,
funded opportunities, or claims of approved safeguarding/organizer arrangements.

## Participant and organizer workflows

- **Learn:** Course and Explore continue to share note identity, links, reading
  statistics, browser history, and remembered reading positions.
- **Activities → Discover:** search, primary subject/format/participation filters,
  additional independent filters, full previews, and links to curriculum.
- **Initiation:** preview first; then requirements, optional planned date, and
  storage disclosure. Creating a plan or starting opens the saved instance.
- **Activities → My activities:** planned, in-progress, completed, and cancelled
  views. Buckets use the learner's outcome rather than a group's session state.
- **Instance:** public instructions, persistent working notes and date for
  independent work, start/resume/cancel, optional reflection, artifact link,
  evidence files, and activity-specific completion methods. Habits can be
  repeated as new undertakings; no recurring scheduler is claimed.
- **Organize:** create/edit dated instances, manage lifecycle, copy invitations,
  inspect the joined roster, open requirements/resources, and review work.
  Issued reviewers additionally have a queue for independent evidence with no
  session organizer; a self-selected learning role does not grant this queue.
  Participants submit for themselves; organizers do not impersonate learners.
- **Me:** completion credentials, qualifications and badge state, activity
  summary, account type/role editor, existing reading statistics and portfolio.
  Self-reported completion is visibly different from verified participation;
  neither claims external accreditation. No badge pathway is invented.

A self-report produces a completed participation. Evidence and organizer-method
submissions are pending until reviewed. Requesting changes requires feedback;
the participant can resubmit the same record. A participant has at most one
completion per instance, and cannot verify their own work. Session state changes
do not award credentials.

Files are loaded only on request by the participant, their linked organizer, or
an issued reviewer/admin. Downloads are inert octet-stream blobs, with object
URLs revoked when the view changes. Other participants cannot see submitted work.
No messaging, feed, followers, public profiles, or social networking is added.

## Persistence and deployment

`learning-model.js` owns pure rules. `learning-store.js` exposes one interface
for browser guests, the local account demo, and Supabase. Guest reads do not
create storage records. Guest records stay separate until an explicit import in
Me. Import preserves retry identity, normalizes untrusted completion statuses,
and removes browser originals only after a successful account write. Cleanup
preserves guest work created or edited during import. A conflicting guest/account
edit is reported and retained for explicit reconciliation rather than merged or
discarded silently. Cooperating tabs serialize imports using Web Locks where
available.

The database is the production authority: narrow RPCs, RLS, participant
membership, issued staff permissions, uniqueness, and row locks protect writes.
Self-selected organizer roles do not bypass private records. Every mutating
learning RPC binds the expected initiating account to `auth.uid()`, so an account
switch during a read or upload cannot apply the mutation as the new account.
The local demo is not authentication: its account IDs and data are user-editable
browser storage.

The Markdown catalog is the **single source**. `npm run build` generates
`dist/learning-catalog.sql` as its server-enforcement projection. Apply that
projection with an owner/service-role deployment process after the migration,
and update it on catalog releases. There is no second hardcoded JavaScript or
SQL catalog. Missing server installation produces a visible error rather than
pretending that browser-local data was saved remotely.

Retired definitions do not hide saved history or credentials. Archived instances
remain readable with their stored titles, notes, evidence, and participation;
current-offer checks apply only to new work, not historical reads.

Legacy note reflections, submissions, evidence, reading statistics, and portfolio
history are preserved. They are not silently converted into verified credentials.
The inline Orientation response remains an optional lightweight reader response;
the activity workspace adds the explicit undertaking/completion lifecycle.

## Requested implementation checklist

These describe implemented local behavior, **not live deployment acceptance**.

### Curriculum
- [x] Retain linear and nonlinear curriculum views.
- [x] Minimal Markdown proposal with one content source for both.

### Accounts and permissions
- [x] Learner and Educator/Organizer account types.
- [x] Additional roles and capabilities in the shared account architecture.
- [x] Self-selection of learning roles without formal vetting.
- [x] Shared qualification records, without formal qualification gating.
- [x] Full individual learning for educators and organizers.

### Activity architecture
- [x] Separate definitions, instances, participations, and curriculum content.
- [x] Independent taxonomy dimensions.
- [x] Independent practice through organized/institutional experience templates.
- [x] Activity-specific materials, instructions, and completion methods.
- [x] Persistent plans, active undertakings, resume, and completion.
- [x] Participant/organizer coordination through instances and invitations.
- [x] Self-report, evidence/artifacts, and organizer verification.

### Access and requirements
- [x] Public curriculum and activity browsing without authentication.
- [x] Recommendations, warnings, and required acknowledgements distinguished.
- [x] Configurable start restrictions; undefined restricted admission fails closed.
- [x] Substantial previews before initiation.
- [x] Applicable requirements at initiation/joining.

### Interface and navigation
- [x] Learn remains a clear area.
- [x] Unified searchable/filterable activity catalog.
- [x] Curriculum/activity links in both directions.
- [x] Planned, ongoing, and completed participant tracker.
- [x] Organizer-capability workspace.
- [x] Same organized instance in participant and organizer contexts.
- [x] Me emphasizes credentials, qualifications, badge state, and personal statistics.
- [x] Discoverable breadth through filters, activities, and honest templates.
- [x] No social networking or messaging.

## Decisions still deferred

| Decision | Status |
| --- | --- |
| Specific Markdown schema/writing principles | Minimal working proposal above; open to refinement. |
| Long-term value of dual curriculum presentation | Retained; evaluate later. |
| Which activities need restrictions | Undefined; no new policy inferred. |
| Age, developmental readiness, safeguarding | Expert input required before real facilitated/institutional use. |
| Organizer vetting and qualification enforcement | Deferred; self-selection is not vetting. |
| Specific subroles and qualification pathways | Undefined; no invented credentials or pathway. |
| Classroom, club, community structures | Flexible instances; no fixed hierarchy. |
| Privacy and information sharing | Broader policy deferred; private records and limited organizer visibility now. |
| Exact navigation hierarchy/settings placement | Current Learn / Activities / Organize / Me can be iterated. |
