/**
 * Standalone activity definitions: the loader, its validation, and the public
 * bootstrap catalog the build publishes.
 *
 * The point of these tests is the boundary. A definition is a normalized object
 * rendered through the same safe renderer as a note; raw frontmatter never
 * reaches the client; a fixture vault never inherits the repository's real
 * definitions; and the example templates never read as scheduled or funded.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
import { buildCurriculum } from '../reader/src/curriculum.js';
import {
  loadActivities, ACTIVITY_ENUMS, SUBJECT_IDS, FORMAT_IDS, COMPLETION_METHODS,
} from '../reader/src/activities.js';
import { SUBJECT_IDS as CATALOG_SUBJECT_IDS, FORMAT_IDS as CATALOG_FORMAT_IDS } from '../reader/public/activity-catalog.js';

await loadFrontmatterParser();
const run = promisify(execFile);

const CONTRACT_KEYS = [
  'id', 'title', 'summary', 'html', 'curriculumIds', 'subjectId', 'formatId', 'participation',
  'setting', 'facilitation', 'support', 'suitability', 'qualificationIds', 'coordination', 'access',
  'lifecycle', 'completionMethods', 'requirements', 'materials', 'duration', 'availability', 'restrictions',
];

const baseFields = {
  id: 'demo',
  title: 'Demo activity',
  summary: 'A demo definition used by the tests.',
  curriculumIds: ['Note'],
  subjectId: 'social',
  formatId: 'practice',
  participation: 'individual',
  setting: 'independent',
  facilitation: 'self-directed',
  support: 'optional',
  suitability: ['anyone'],
  qualificationIds: [],
  coordination: 'independent',
  access: 'public',
  lifecycle: 'one-off',
  completionMethods: ['self-report'],
  requirements: [],
  materials: ['nothing in particular'],
  duration: '5 minutes',
  availability: 'available',
  restrictions: { start: 'public', qualificationIds: [] },
};

function definition(overrides = {}, body = '## Purpose\n\nA demo.\n\n*AI-written draft.*') {
  return `---\n${stringify({ ...baseFields, ...overrides })}---\n${body}`;
}

/** A fixture vault and activity catalog on disk, both removed afterwards. */
async function fixture({ vault = {}, activities = null }, check) {
  const root = await mkdtemp(join(tmpdir(), 'vitruvian-activities-'));
  try {
    for (const [path, content] of Object.entries(vault)) {
      await mkdir(join(root, 'vault', path, '..'), { recursive: true });
      await writeFile(join(root, 'vault', path), content);
    }
    if (activities) {
      for (const [path, content] of Object.entries(activities)) {
        await mkdir(join(root, 'activities', path, '..'), { recursive: true });
        await writeFile(join(root, 'activities', path), content);
      }
    }
    const loaded = await loadVault(join(root, 'vault'));
    return await check({ root, vault: loaded, activitiesRoot: join(root, 'activities') });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const minimalVault = { 'Base Note.md': '# Home', 'Note.md': '# Note\n\nSome text.' };

/* ------------------------------------------------------------- repository --- */

test('the repository catalog publishes the exact available and example IDs, all public', async () => {
  const vault = await loadVault('vault');
  const definitions = await loadActivities('activities', vault);
  const available = definitions.filter((item) => item.availability === 'available').map((item) => item.id);
  const examples = definitions.filter((item) => item.availability === 'example').map((item) => item.id);
  assert.deepEqual(available.sort(), [
    'Breath', 'Money check-in', 'Movement', 'Orientation#what-brought-you-here',
    'community-observation-project', 'listening-exchange',
  ].sort());
  assert.deepEqual(examples.sort(), ['community-workshop', 'vitruvian-field-visit'].sort());
  assert.equal(definitions.length, 8);
  for (const item of definitions) assert.equal(item.access, 'public', `${item.id} preview is public`);
  assert.equal(new Set(definitions.map((item) => item.id)).size, definitions.length);
});

test('every published definition matches the normalized contract exactly', async () => {
  const vault = await loadVault('vault');
  const definitions = await loadActivities('activities', vault);
  for (const item of definitions) {
    assert.deepEqual(Object.keys(item).sort(), [...CONTRACT_KEYS].sort(), item.id);
    assert.equal(typeof item.id, 'string');
    assert.equal(typeof item.title, 'string');
    assert.equal(typeof item.summary, 'string');
    assert.equal(typeof item.html, 'string');
    assert.ok(item.html.length > 0 && !item.html.includes('---'), `${item.id} html has no header`);
    for (const [field, values] of Object.entries(ACTIVITY_ENUMS)) {
      assert.ok(values.includes(item[field]), `${item.id}.${field} is ${item[field]}`);
    }
    assert.ok(item.subjectId === null || CATALOG_SUBJECT_IDS.includes(item.subjectId), `${item.id} subject`);
    assert.ok(CATALOG_FORMAT_IDS.includes(item.formatId), `${item.id} format`);
    assert.equal(new Set(item.curriculumIds).size, item.curriculumIds.length, `${item.id} curriculum ids unique`);
    assert.equal(item.qualificationIds.length, 0);
    assert.equal(item.restrictions.qualificationIds.length, 0);
    assert.ok(['public', 'account', 'organizer'].includes(item.restrictions.start));
    assert.ok(item.completionMethods.length > 0);
    for (const method of item.completionMethods) assert.ok(COMPLETION_METHODS.includes(method));
    for (const requirement of item.requirements) {
      assert.ok(['recommendation', 'warning', 'requirement'].includes(requirement.kind));
      assert.equal(typeof requirement.text, 'string');
    }
  }
});

test('curriculum references are reused notes, never copies, and stay resolved', async () => {
  const vault = await loadVault('vault');
  const definitions = await loadActivities('activities', vault);
  const course = buildCurriculum(vault);
  const courseIds = course.chapters.flatMap((chapter) => chapter.notes.map((note) => note.id));
  assert.equal(new Set(courseIds).size, courseIds.length, 'curriculum has no duplicate note ids');
  for (const item of definitions) {
    for (const id of item.curriculumIds) {
      assert.ok(vault.notes.has(id), `${item.id} references a real note: ${id}`);
      assert.ok(item.html.includes('data-note-id=') || item.curriculumIds.length === 0);
    }
  }
  // The same curriculum notes are reused for Course and Explore: definitions add
  // nothing to the vault and remove nothing from the outline.
  assert.equal(vault.notes.size, 27);
  assert.equal(courseIds.length, 12);
});

test('the Orientation definition keeps the stable id without copying the response', async () => {
  const vault = await loadVault('vault');
  const orientation = (await loadActivities('activities', vault))
    .find((item) => item.id === 'Orientation#what-brought-you-here');
  assert.ok(orientation);
  assert.deepEqual(orientation.curriculumIds, ['Orientation']);
  assert.equal(orientation.subjectId, null);
  assert.equal(orientation.formatId, 'reflection');
  assert.match(orientation.html, /data-note-id="Orientation"/);
  // The prompt lives in Orientation; the definition must not restate it or the
  // response field, so the question and the form keep a single home.
  assert.doesNotMatch(orientation.html, /Write a little about what led you to open this guide/);
  assert.doesNotMatch(orientation.html, /<textarea|<input|<form/);
  assert.match(orientation.html, /what-brought-you-here/);
});

test('example organized experiences read as templates and claim nothing real', async () => {
  const vault = await loadVault('vault');
  const definitions = await loadActivities('activities', vault);
  for (const id of ['community-workshop', 'vitruvian-field-visit']) {
    const item = definitions.find((entry) => entry.id === id);
    assert.equal(item.availability, 'example');
    assert.equal(item.coordination, 'organized');
    assert.equal(item.restrictions.start, 'organizer');
    assert.match(item.html, /Template only\./);
    assert.ok(item.requirements.some((requirement) => requirement.kind === 'warning'
      && /template/i.test(requirement.text)));
    // No invented organizer, schedule, funding or credential claim.
    assert.doesNotMatch(item.html, /https?:\/\//);
    assert.doesNotMatch(item.html, /registered|accredited|certified|funded by|sponsored by|held on \d/i);
  }
});

test('listening and observation definitions keep to ordinary, low-stakes subject matter', async () => {
  const vault = await loadVault('vault');
  const definitions = await loadActivities('activities', vault);
  for (const id of ['listening-exchange', 'community-observation-project']) {
    const item = definitions.find((entry) => entry.id === id);
    assert.match(item.html, /ordinary|low-stakes|public place/i);
    assert.ok(item.requirements.some((requirement) => /therapy|sensitive|personal details/i.test(requirement.text)));
  }
  // Finding support is unchanged and is never turned into a collected activity.
  const support = await readFile('vault/Finding support.md', 'utf8');
  assert.doesNotMatch(support, /activity: true|\[!activity\]/);
  assert.ok(definitions.every((item) => !item.curriculumIds.includes('Finding support')));
  assert.ok(definitions.every((item) => !item.html.includes('Finding support')));
});

test('Breath keeps its draft guidance and makes no health promise', async () => {
  const vault = await loadVault('vault');
  const breath = (await loadActivities('activities', vault)).find((item) => item.id === 'Breath');
  assert.match(breath.html, /AI-written draft\./);
  assert.doesNotMatch(breath.html, /improve your mental|reduce stress|cure|treat your|prevent/i);
  assert.match(breath.html, /makes no health claim/);
});

/* -------------------------------------------------------------- validation --- */

test('a missing root or an absent directory is an empty catalog, never production content', async () => {
  const vault = await loadVault('vault');
  assert.deepEqual(await loadActivities(null, vault), []);
  assert.deepEqual(await loadActivities('does-not-exist-anywhere', vault), []);
  await fixture({ vault: minimalVault }, async ({ vault: loaded, activitiesRoot }) => {
    assert.deepEqual(await loadActivities(activitiesRoot, loaded), []);
  });
});

test('unsafe or unresolved destinations are rejected before anything is published', async () => {
  const unsafe = [
    '[bad](javascript:alert(1))',
    '[bad](data:text/html,<script>alert(1)</script>)',
    '[bad](file:///etc/passwd)',
    '[bad](//evil.example.test/path)',
    '[bad](java&#115;cript:alert(1))',
    '[[No Such Note]]',
    '[[Note#Missing heading]]',
  ];
  for (const body of unsafe) {
    await fixture({ vault: minimalVault, activities: { 'a.md': definition({}, `## Purpose\n\n${body}\n\n*AI-written draft.*`) } },
      async ({ vault: loaded, activitiesRoot }) => {
        await assert.rejects(() => loadActivities(activitiesRoot, loaded), /Activity:/, body);
      });
  }
});

test('schema, enums, requirements and restrictions are validated', async () => {
  const cases = [
    ['missing field', definition({ materials: undefined })],
    ['duplicate id', null],
    ['invalid setting', definition({ setting: 'somewhere' })],
    ['invalid participation', definition({ participation: 'solo' })],
    ['invalid availability', definition({ availability: 'live' })],
    ['invalid restrictions.start', definition({ restrictions: { start: 'anyone', qualificationIds: [] } })],
    ['unknown requirement kind', definition({ requirements: [{ kind: 'mandate', text: 'Do it.' }] })],
    ['duplicate requirement key', definition({ requirements: [
      { kind: 'warning', key: 'k', text: 'One.' }, { kind: 'warning', key: 'k', text: 'Two.' }] })],
    ['empty completion methods', definition({ completionMethods: [] })],
    ['unknown completion method', definition({ completionMethods: ['guess'] })],
    ['fragment in curriculumIds', definition({ curriculumIds: ['Note#heading'] })],
    ['unavailable curriculum ref', definition({ curriculumIds: ['Missing'] })],
    ['self-granted qualification', definition({ qualificationIds: ['invented'] })],
  ];
  for (const [label, text] of cases) {
    const files = label === 'duplicate id'
      ? { 'a.md': definition(), 'b.md': definition() }
      : { 'a.md': text };
    await fixture({ vault: minimalVault, activities: files }, async ({ vault: loaded, activitiesRoot }) => {
      await assert.rejects(() => loadActivities(activitiesRoot, loaded), /Activity:/, label);
    });
  }
});

test('a header is required, and the id cannot smuggle a path or a scheme', async () => {
  const cases = [
    '## Purpose\n\nNo header.\n\n*AI-written draft.*',
    definition({ id: 'https://example.test/x' }),
    definition({ id: '../escape' }),
    definition({ id: 'Bad?Id' }),
    definition({}, '   \n'),
  ];
  for (const text of cases) {
    await fixture({ vault: minimalVault, activities: { 'a.md': text } }, async ({ vault: loaded, activitiesRoot }) => {
      await assert.rejects(() => loadActivities(activitiesRoot, loaded), /Activity:/, text.slice(0, 20));
    });
  }
});

/* ------------------------------------------------------------------ build --- */

test('a fixture vault publishes an empty catalog unless ACTIVITIES_ROOT is explicit', async () => {
  await fixture({ vault: { ...minimalVault, 'Course.md': '# Book\n\n## One\n\n- [[Note]]\n\n*AI-written draft.*' } },
    async ({ root }) => {
      const out = join(root, 'out');
      const env = { ...process.env, VAULT_ROOT: join(root, 'vault'), OUT_DIR: out };
      delete env.ACTIVITIES_ROOT;
      await run(process.execPath, ['scripts/build.mjs'], { env });
      let data = JSON.parse(await readFile(join(out, 'notes.json'), 'utf8'));
      assert.deepEqual(data.bootstrap.activities, []);

      // An explicit catalog publishes normalized objects, never raw frontmatter.
      const catalog = join(root, 'catalog');
      await mkdir(catalog, { recursive: true });
      await writeFile(join(catalog, 'a.md'),
        definition({}, '## Purpose\n\nSee [[Note]].\n\n*AI-written draft.*'));
      await run(process.execPath, ['scripts/build.mjs'], { env: { ...env, ACTIVITIES_ROOT: catalog } });
      data = JSON.parse(await readFile(join(out, 'notes.json'), 'utf8'));
      assert.equal(data.bootstrap.activities.length, 1);
      const [item] = data.bootstrap.activities;
      assert.deepEqual(Object.keys(item).sort(), [...CONTRACT_KEYS].sort());
      assert.match(item.html, /href="\.\/\?note=Note"/);
      assert.doesNotMatch(item.html, /---|curriculumIds|restrictions:/);
      assert.doesNotMatch(JSON.stringify(item.html), /subjectId|availability|---/);
      // Notes are still the original objects, and the curriculum is untouched.
      assert.deepEqual(Object.keys(data.notes.Note).sort(),
        ['id', 'title', 'source', 'html', 'text', 'obsidianUrl', 'activity', 'breadcrumbs', 'links', 'backlinks'].sort());
      assert.deepEqual(data.bootstrap.curriculum.chapters[0].notes, [{ id: 'Note', title: 'Note' }]);
    });
});

test('the repository build publishes all eight definitions on bootstrap.activities', async () => {
  const out = await mkdtemp(join(tmpdir(), 'vitruvian-out-'));
  try {
    const env = { ...process.env, OUT_DIR: out };
    delete env.VAULT_ROOT;
    delete env.ACTIVITIES_ROOT;
    await run(process.execPath, ['scripts/build.mjs'], { env });
    const data = JSON.parse(await readFile(join(out, 'notes.json'), 'utf8'));
    assert.equal(data.bootstrap.activities.length, 8);
    assert.equal(new Set(data.bootstrap.activities.map((item) => item.id)).size, 8);
    for (const item of data.bootstrap.activities) assert.equal(item.access, 'public');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
