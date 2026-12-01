# Learning platform architecture

*AI-written draft.*

Status: implemented as a static build plus browser-local participation. Nothing
here provisions or connects a live database; the Supabase work in
[production-plan.md](production-plan.md) remains a plan. This document describes
the shapes the build already produces and the decisions deliberately left open.

## The four objects

```
Note            vault/*.md                  teaching content, authored in Markdown
Definition      activities/*.md             a public, structured activity preview
Participation   browser/account record      one participant's run at a definition
Profile         account record              account type, self-selected roles, qualifications
```

1. **Note** — a vault Markdown file. Notes are the teaching material and the only
   source of lesson HTML. Definitions never edit, replace or shadow a note.
2. **Definition** — a Markdown file outside the vault, normalized by the build
   into `bootstrap.activities`. It is a *preview*: it states purpose, objectives,
   materials, instructions and completion, and carries a closed taxonomy. It is
   not a credential and it collects nothing.
3. **Participation** — a participant's relationship to a definition. This is
   where lifecycle and completion live: a small state machine
   (`planned → active → completed | cancelled`) plus completion methods
   (`self-report`, `evidence`, `organizer`). A participation names its
   participant, and optionally the organizer who coordinated it.
4. **Profile** — an account. It has an `accountType` (`learner` or
   `educator-organizer`), a set of self-selected roles, and qualifications.

Credentials are derived views, not a base object: a credential is produced from
participations whose status is `completed` or `verified`
(`credentialsFromParticipations`). Artifacts (evidence links) attach to a
participation and are validated as `http(s)` URLs.

`reader/public/learning-model.js` holds these rules as pure functions;
`reader/src/activities.js` produces the definitions; `scripts/build.mjs`
publishes them. The reader UI that consumes them is integrated separately.

## Public browsing is the default

Notes and definitions are readable signed out. No account is needed to browse the
course, Explore, or any activity preview. An account is only needed to save a
participation, and even that has a browser-local guest path. Every definition in
the initial catalog has `access: public`; nothing in the catalog is hidden behind
an account.

## Accounts: self-selected roles, distinct from admin

Account roles are chosen by the account holder and are *not* privileges:

- `accountType` is `learner` or `educator-organizer`.
- Roles are `organizer`, `educator`, `facilitator`, and are self-selected.
- Unknown or reserved role names are rejected, so a role cannot be self-granted
  as a privilege.
- **Qualifications are never self-asserted or inferred.** They are issued by an
  authority; a profile can only carry what was issued to it.

Admin privileges are separate and server-enforced. They are never a
self-selected role, never derived from an account type, and never decided in the
browser. The demo store models this boundary; production enforcement belongs in
SQL policies or a server function, as [production-plan.md](production-plan.md)
describes.

## Per-participant and organizer relationships

A participation has a participant and may have an organizer:

- The participant is the account whose run this is.
- The organizer is optional. When present, the organizer must be an
  `educator-organizer` acting on their own account
  (`checkStart`). Organizer-coordinated definitions (`restrictions.start:
  organizer`) require one.
- A self-directed definition needs no organizer at all.

This keeps the two relationships distinct: a participant is never silently made
an organizer, and an organizer relationship is not inferred from a definition's
`coordination` value alone.

## Lifecycle and completion

Lifecycle (`one-off`, `habit`, `project`, `session`, `event`) describes what kind
of thing a definition is. Completion is per participation, not per definition,
and is recorded through the definition's `completionMethods`. A definition's
`requirements` can include `recommendation`, `warning` or `requirement` entries;
only `requirement` entries must be acknowledged before starting. A definition is
always a preview, never a certificate.

## Independent taxonomy

The definition taxonomy is a set of independent axes:
`participation`, `setting`, `facilitation`, `support`, `coordination`, `access`,
`lifecycle`, `availability`. No axis is derived from another, and no axis
encodes an age, an effort score or a qualification.

`subjectId` and `formatId` are the only fields that reuse existing registries:
the five subjects and four formats from
[activity-collection.md](activity-collection.md). The catalog does not invent new
subjects, formats, ages or qualifications.

## Checklist of the requested work

Status is honest: **Done** in this change, **Deferred** as a policy decision, or
**Main agent** for work intentionally left to the UI integration.

- [x] **1. Markdown activity definitions outside the vault** — `activities/*.md`.
- [x] **2. Rendered safely through the existing renderer** — `createRenderer`, HTML off.
- [x] **3. Curriculum wikilinks resolved against the vault** — references checked at build.
- [x] **4. Build exports `bootstrap.activities` as normalized definitions** — `scripts/build.mjs`.
- [x] **5. Notes stay original objects; the same curriculum notes serve Course and Explore** — notes untouched.
- [x] **6. `ACTIVITIES_ROOT` with a default `activities` directory** — done.
- [x] **7. A custom `VAULT_ROOT` fixture cannot publish production definitions** — default is absent/empty.
- [x] **8. Validate schema, duplicates, refs, enums, requirements and URLs before `rm(out)`** — done.
- [x] **9. No raw frontmatter publication** — only normalized fields and rendered HTML.
- [x] **10. Full normalized contract per definition** — enforced by tests.
- [x] **11. Independent taxonomy; no invented ages or qualifications** — `qualificationIds` empty.
- [x] **12. All previews public** — every definition is `access: public`.
- [x] **13. Exact available IDs** — Breath, Movement, Money check-in, Orientation#what-brought-you-here, listening-exchange, community-observation-project.
- [x] **14. Exact example-only IDs** — community-workshop, vitruvian-field-visit.
- [x] **15. Examples are clearly templates** — no organizer, schedule, funding or verification claim.
- [x] **16. Listening exchange and observation project use ordinary subject matter** — no therapy, no sensitive disclosures.
- [x] **17. Breath/Movement/Money check-in keep draft guidance and no health promises** — preserved.
- [x] **18. Rich previews** — purpose, objectives, what to expect, materials, instructions, completion.
- [x] **19. AI-written draft attribution** — on every definition.
- [x] **20. Finding support is unchanged and not collected** — no definition references it.
- [x] **21. Minimal Markdown proposal in docs/writing.md** — outline vs notes vs definitions.
- [x] **22. Orientation prompt referenced by stable id, response not copied** — `what-brought-you-here`.
- [x] **23. Activity curriculum URLs as plain links; IDs stable** — `./?view=activities&activity=<id>`.
- [x] **24. Architecture shows the four objects and the platform properties** — this document.
- [x] **25. Deferred policy decisions are listed, not decided** — table below.
- [x] **26. Tests: safe render, validations, public catalog** — `tests/activities.test.mjs`.
- [x] **27. Tests: no duplicate curriculum ids and object contracts** — same file.
- [ ] **28. Main agent integrates the reader UI** — intentionally out of scope for this change.

## Deferred policy decisions

None of these are decided here. They need product, safeguarding or organizational
input before any implementation.

| Decision | Status | Why it is deferred |
| --- | --- | --- |
| Exact long-term dual presentation (Course and Explore) | Unspecified | Needs an evaluation of how the two presentations age together; no UI choice is made here. |
| Access and start restrictions beyond the example schema | Unspecified | `restrictions.start` exists in the schema, but no policy defines when `account` or `organizer` should be required. |
| Age, readiness and safeguarding | Expert input required | Any facilitated or group use needs qualified youth mental-health and safeguarding review before it runs. |
| Organizer vetting and qualification enforcement | Deferred | The schema can carry qualifications, but who issues or verifies them is not decided. |
| Subroles and pathways | Unspecified | The role list is intentionally small; broader subroles or learning pathways are not defined. |
| Structures (group size, chapter and session structure) | Flexible | Left to organizers and authors; no fixed structure is imposed. |
| Privacy and sharing | Deferred; private by default | Sharing rules are not decided; anything saved defaults to private. |
| Exact navigation and settings placement | Open | Where the activities view and its settings live in the reader is not decided. |

## What this does not do

- It does not connect a live database or change any deployed store.
- It does not collect anything from Finding support.
- It does not decide any row of the deferred table above.
- It does not present a definition, completion or example template as a
  credential, a funded trip or a verified event.
