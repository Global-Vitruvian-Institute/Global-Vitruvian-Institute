# Writing for the guide

Audience: high-school readers. These are introductory, AI-written drafts, not a finished curriculum or clinical advice. Each new or edited teaching note retains its *AI-written draft.* attribution.

Keep the amount of text small, but use natural, complete sentences. A request for concise development updates is not a request to speak to students in slogans.

- Explain a concrete example before naming an abstraction.
- Ask questions that invite observation, not a correct emotional response.
- Respect uncertainty; do not promise that an exercise will improve someone's mental health.
- Avoid clipped imperatives, product vocabulary, fake reassurance, and motivational coaching.
- Keep an activity beside the idea that introduces it. A generic “Reflection” page adds an unnecessary detour.
- Never demand personal disclosure. Explain where saved writing goes and who can read it before submission.
- Markdown remains the source. Use `> [!activity] A specific question` for an embedded prompt; the reader supplies the response field.
- Use `> [!chart] A specific title` with a caption and an Our World in Data grapher link for a chart:

  ```md
  > [!chart] How long people live, on average
  > Period life expectancy is the number of years someone born in a given year would live if death rates stayed as they were then.
  > https://ourworldindata.org/grapher/life-expectancy
  ```

  The first line is the title, the link is the embed, and the other lines are the caption. Only `ourworldindata.org` and `archive.ourworldindata.org` grapher links are accepted; anything else shows a note with the offending link as plain text instead of a frame. Describe what the chart shows or what to look at, and never invent a number: the chart states its own data, and its title, subtitle and source are visible on Our World in Data.
- The reader mounts each chart when the note is shown in a pane or included in the continuous course, and the frame defers its own request until it is near the view. Opening the note or scrolling through the course can therefore contact ourworldindata.org. Both World data and the course introduction disclose those requests. A hover preview renders the card and mounts nothing.
- Linking notes supports exploration; the course order is curated, not a prerequisite graph. Keep each note readable on its own, with an explanation before any transition to another subject. Link the first significant occurrence of an idea in a local passage, using natural aliases that preserve the sentence rather than repeatedly linking the same word. Prefer contextual connections across subjects to appended lists of related notes.
- Short concept notes explain recurring ideas through a concrete example and two or three natural paragraphs (roughly 70–140 words). Give them `kind: concept` and relevant stable hub IDs in `parents`; retain the draft attribution. Connect each from an existing main note and give it useful outgoing links. These are Explore exits through ordinary wikilinks, not extra lessons: do not add them to Course's curated lesson list. Aim for meaningful density, roughly 6–10 distinct contextual destinations per 200 words in hubs and 3–5 links per 100 words in concepts, without treating these as quotas. Sensitive concepts explain plain meanings and refer to Finding support's existing guidance; they do not introduce exercises, screening, or treatment claims.
- Subject hubs should offer a useful example and questions to reason through now, rather than promise what they “will explore.” Aim for about 150–250 words, not a slogan or a long survey.
- Do not invent effort scores, activity classifications, health promises, diagnoses, or statistics. An observation does not have to show improvement.
- Emotionally sensitive activities need published expert guidance before drafting and qualified youth mental-health/safeguarding review before facilitated classroom use. See [support-activity.md](support-activity.md) for sources, privacy choices, and outstanding review requirements for Finding support. Do not turn that private exercise into a response form or collect students' support networks.

## Minimal curriculum proposal

Use one Markdown file per lesson or concept, with a title and ordinary links.
Course orders references to those files rather than duplicating their prose.
`kind: concept` and `parents` are optional navigation hints, not prerequisites or
an exhaustive classification system. This is the current minimal working
proposal; the long-term value of keeping both presentations is still open.

## Editing the course outline

`vault/Course.md` is the human-editable source of the course manifest and is also an ordinary readable note in Explore. Its structure is:

```md
# Course title

An optional introduction in Markdown.

## First chapter

- [[Orientation]]
- [[Intillectual|An optional course label]]

## Another chapter

- [[Physical wellness]]
```

Use one H1 title, optional introductory paragraphs before the first H2, and H2 chapter headings with flat bullets containing exactly one whole-note wikilink each. Do not use heading fragments, nested lists, or ordered lists for lessons. Use plain-text titles and aliases. Keep the AI-written draft attribution at the end of the outline, outside the introduction. Other prose after the first chapter remains readable in Explore but is not copied into the manifest.

The build exports `bootstrap.curriculum` as `{ title, introduction?, introductionHtml?, chapters: [{ id, title, notes: [{ id, title }] }] }`. `introduction` is Markdown; the build adds `introductionHtml` using the same safe Markdown renderer with a separate cache, so the excerpt cannot replace the complete Course note. Note titles come from the vault's resolved metadata (frontmatter title, first H1, then filename), unless the outline supplies an explicit alias. Note IDs remain the vault-relative paths, not labels or generated slugs. Do not rename existing activity files or the embedded **What brought you here?** prompt to change their display in the course: saved work depends on those identities.

Chapter IDs use `github-slugger` in heading order, including the H1, matching anchors in the readable outline. Repeated chapter headings receive numeric suffixes; changing a heading can change its ID. Moving an unchanged, uniquely named chapter leaves its ID unchanged. Keep headings descriptive and unique when possible.

Only public resolved notes enter the manifest. Missing/private references, references to Base Note or Course, and duplicate resolved note IDs are omitted with build warnings; the first occurrence wins, even if a later alias differs. An invalid outline structure fails the build before the output directory is replaced. A missing or private Course produces `curriculum: null`; an empty course with an H1 is valid and has an empty chapters array. An empty chapter has an empty notes array.

Keep every main lesson in the vault outline exactly once, including standalone activities and the Activities reference, but not Base Note or Course itself. Add a new main lesson through its wikilink in the outline. Short references marked `kind: concept` can stay outside the course as Explore-only notes; they do not need a chapter or lesson entry. A reference to an activity elsewhere in the prose is still just a link, not a second course section or response form. Course and Explore use the same rendered note HTML; no lesson text is copied into the manifest.

## Standalone activity definitions

There are three Markdown forms, and they do different jobs. `vault/Course.md` is the curated course outline. Ordinary vault notes are interconnected teaching notes for Explore. Files under `activities/` are standalone activity definitions: public previews of one activity, outside the vault, that the build normalizes into `bootstrap.activities`.

- A definition is a closed YAML header plus a rich Markdown preview. The build validates the header and renders the body through the same safe renderer as a note, so raw frontmatter is never published. A definition never edits, replaces or shadows a vault note; the same curriculum notes still serve Course and Explore.
- Keep definition IDs stable, because saved work and URLs depend on them. The opening prompt is defined by the stable ID `Orientation#what-brought-you-here`: the definition refers to it and does not copy the question or the response field, so the prompt has one home in [[Orientation]].
- Link the curriculum notes a definition belongs to with ordinary wikilinks; the build resolves them against the vault and refuses an unavailable note or heading. Link to an activity view with a plain relative URL, `./?view=activities&activity=<id>`, and never invent a second ID for the same activity.
- Every preview states its purpose, objectives, what to expect, materials, instructions and completion, and keeps the *AI-written draft.* attribution. Do not promise health or other outcomes, do not invent ages or qualifications, and mark example organized experiences clearly as templates rather than scheduled or funded events.

### Activity metadata and behavior

Use [Breath.md](../activities/Breath.md) as a complete authoring example. The
closed header is explicit so omitted requirements or access fields cannot be
mistaken for a policy decision. These are independent fields, not rigid types:

| Group | Fields |
| --- | --- |
| Identity / connections | `id`, `title`, `summary`, `curriculumIds` |
| Discovery | `subjectId` (nullable), `formatId`, `participation`, `setting`, `facilitation`, `support` |
| Descriptive readiness | `suitability`, `qualificationIds` (empty until a registry is defined) |
| Organization / availability | `coordination`, `access`, `lifecycle`, `availability`, `duration` |
| Doing / completing | `materials`, `completionMethods`, `requirements`, `restrictions` |

`requirements` entries have `kind: recommendation | warning | requirement`,
plain `text`, and preferably a stable `key`. Only a `requirement` needs an
acknowledgement; advice and warnings are never silently promoted into gates.
`restrictions.start` is `public`, `account`, or `organizer`. Keep `access: public`
as the norm. Restricted-admission policy is not defined and fails closed;
qualification references currently describe rather than enforce eligibility.

Completion methods are `self-report`, `evidence` (a file or http(s) artifact
link), and `organizer`. The latter two await verification. Mark hypothetical
workshops/trips `availability: example`; an example remains fully readable but
cannot be started or organized as a real offer. Do not invent age limits,
qualification pathways, institutional approvals, funding, or event dates.

Run `npm test` and `npm run build`. The build also generates
`dist/learning-catalog.sql`, the owner-applied server projection of this exact
catalog. Publish that projection with catalog releases—never maintain a second
handwritten list of definitions in JavaScript or SQL.

## Link destinations

- Ordinary wikilinks connect notes. In the course, a link to a listed lesson stays in the book; a link to a concept or another unlisted note carries a small **Explore** label and leaves the course. The Course header returns to the reader's remembered place after a side trip. A `[[Course|course outline]]` link opens the outline as an Explore note, not a different destination hidden behind the same href.
- HTTPS/HTTP source links carry **↗** and screen-reader text identifying an external site and a new tab. The static renderer supplies these markers even in previews; the runtime decorator also covers dynamically created links without duplicating markers. Email links announce the email app, not a new website/tab.
- Preserve useful link labels and authored titles. Do not add manual arrows or “Explore” badges in Markdown: the reader supplies them. Use a complete, trustworthy source URL rather than a lookalike domain. Readers should know when they are leaving the book or the site before following a link.
- Renderer-owned link attributes are declared with `data-link-owned`. The runtime adopts that ownership before decorating, so changing or removing a destination removes generated labels/targets without deleting authored attributes. Explicit runtime targets remain intact; destination announcements follow the effective target.

## Sources read for this pass

These inform general teaching techniques, not imitation of a creator's distinctive voice.

- [3Blue1Brown: The Essence of Calculus](https://www.3blue1brown.com/lessons/essence-of-calculus/) — an understandable concrete question leads to an explanation, with room to reason along.
- [Khan Academy: learning strategies transcript](https://www.khanacademy.org/transcript/xb259310239550296) — a specific experience explains a difficulty without talking down to the reader.
- [Khan Academy: What is stress? transcript](https://www.khanacademy.org/v/what-is-stress) — ordinary examples establish what a term means before introducing terminology. Read through a text proxy because direct extraction failed.
- [Andy Matuschak: Evergreen notes](https://notes.andymatuschak.org/Evergreen_notes) — connected, concept-oriented notes that can develop over time; not a mandate for abrupt prose.
