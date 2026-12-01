import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
import { buildCurriculum } from '../reader/src/curriculum.js';
import { createRenderer } from '../reader/src/render.js';

await loadFrontmatterParser();
const run = promisify(execFile);

async function fixture(files, check) {
  const root = await mkdtemp(join(tmpdir(), 'vitruvian-course-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(root, path, '..'), { recursive: true });
      await writeFile(join(root, path), content);
    }
    return await check(await loadVault(root), root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('outline order, metadata titles, aliases and public resolved identities', async () => {
  await fixture({
    'Course.md': '# Everyday questions\n\nAn *optional* introduction.\n\n## Later first\n\n- [[Second]]\n- [[folder/First.md|A course label]]\n\n## Then this\n\n- [[Third]]',
    'Second.md': '---\ntitle: Metadata title\n---\n# Another heading',
    'folder/First.md': '# First heading',
    'Third.md': 'No heading here.',
  }, vault => {
    assert.deepEqual(buildCurriculum(vault), {
      title: 'Everyday questions', introduction: 'An *optional* introduction.',
      chapters: [
        { id: 'later-first', title: 'Later first', notes: [
          { id: 'Second', title: 'Metadata title' },
          { id: 'folder/First', title: 'A course label' },
        ] },
        { id: 'then-this', title: 'Then this', notes: [{ id: 'Third', title: 'Third' }] },
      ],
    });
    assert.deepEqual(vault.warnings, []);
  });
});

test('missing/private references and navigation notes are omitted and flagged', async () => {
  await fixture({
    'Course.md': '# Book\n\n## Chapter\n\n- [[Missing]]\n- [[Secret]]\n- [[Base Note]]\n- [[Course]]\n- [[Public]]',
    'Secret.md': '---\nprivate: true\n---\n# Hidden title',
    'Base Note.md': '# Home',
    'Public.md': '# Public title',
  }, vault => {
    const course = buildCurriculum(vault);
    assert.deepEqual(course.chapters[0].notes, [{ id: 'Public', title: 'Public title' }]);
    assert.equal(vault.warnings.filter(message => message.includes('unavailable')).length, 2);
    assert.equal(vault.warnings.filter(message => message.includes('navigation')).length, 2);
    assert.doesNotMatch(JSON.stringify(course), /Secret|Hidden title|Missing/);
  });
});

test('duplicate resolved IDs across chapters retain only their first occurrence', async () => {
  await fixture({
    'Course.md': '# Book\n\n## One\n\n- [[Activity|First label]]\n- [[ACTIVITY.md|Second label]]\n\n## Two\n\n- [[Stable title]]',
    'Activity.md': '---\nactivity: true\n---\n# Stable title',
  }, vault => {
    const course = buildCurriculum(vault);
    assert.deepEqual(course.chapters.map(chapter => chapter.notes), [
      [{ id: 'Activity', title: 'First label' }], [],
    ]);
    assert.equal(vault.warnings.length, 2);
  });
});

test('chapter IDs match rendered outline anchors, including collisions and punctuation', async () => {
  await fixture({
    'Course.md': '# Same\n\n## Same\n\n## Money & choices?\n\n## Same\n\n## Émotions',
  }, vault => {
    const course = buildCurriculum(vault);
    const ids = course.chapters.map(chapter => chapter.id);
    assert.deepEqual(ids, ['same-1', 'money--choices', 'same-2', 'émotions']);
    const html = createRenderer(vault)(vault.notes.get('Course'));
    const anchors = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(ids, anchors);
    assert.deepEqual(buildCurriculum(vault), course);
  });
  await fixture({ 'Course.md': '# Book\n\n## Two\n\n## One' }, vault => {
    assert.deepEqual(buildCurriculum(vault).chapters.map(chapter => chapter.id), ['two', 'one']);
  });
});

test('absent/private Course is null, a title-only course and empty chapters are valid', async () => {
  await fixture({}, vault => assert.equal(buildCurriculum(vault), null));
  await fixture({ 'Course.md': '---\ntags: [private]\n---\n# Book' }, vault => {
    assert.equal(buildCurriculum(vault), null);
  });
  await fixture({ 'Course.md': '# Book\n' }, vault => {
    assert.deepEqual(buildCurriculum(vault), { title: 'Book', chapters: [] });
  });
  await fixture({ 'Course.md': '# Book\n\n## Empty' }, vault => {
    assert.deepEqual(buildCurriculum(vault), {
      title: 'Book', chapters: [{ id: 'empty', title: 'Empty', notes: [] }],
    });
  });
});

test('fenced examples are not course entries and malformed structure fails validation', async () => {
  await fixture({ 'Course.md': '# Book\n\n```md\n## Not a chapter\n- [[Missing]]\n```\n\n## Real' }, vault => {
    assert.deepEqual(buildCurriculum(vault).chapters.map(chapter => chapter.title), ['Real']);
    assert.deepEqual(vault.warnings, []);
  });
  for (const body of [
    '', '## No title', '# One\n\n# Two', '# Book\n\n- [[Note]]',
    '# Book\n\n### Deep', '# Book\n\n## Chapter\n\n- [[Note#Part]]',
    '# Book\n\n## Chapter\n\n- [[Note]] extra text',
    '# Book\n\n## Chapter\n\n1. [[Note]]',
    '# Book\n\n## Chapter\n\n- [[Note]]\n  - [[Another]]',
    '# Book\n\n## Chapter\n\n- [[Note| ]]',
  ]) {
    await fixture({ 'Course.md': body }, vault => {
      assert.throws(() => buildCurriculum(vault), /Course\.md:/, body);
    });
  }
});

test('repository outline includes curated teaching notes once, excludes concepts and preserves activity/chart identities', async () => {
  const vault = await loadVault('vault');
  const course = buildCurriculum(vault);
  const ids = course.chapters.flatMap(chapter => chapter.notes.map(note => note.id));
  assert.deepEqual(ids, [
    'Orientation', 'Finding support', 'Intillectual', 'Physical wellness', 'Movement', 'Breath',
    'Mental Health', 'social skills', 'financial wellness', 'Money check-in', 'World data', 'Activities',
  ]);
  assert.equal(course.chapters.length, 8);
  assert.equal(ids.length, 12);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), [...vault.notes.values()].filter(note => !['Base Note', 'Course'].includes(note.id) && note.frontmatter.kind !== 'concept').map(note => note.id).sort());
  assert.deepEqual(vault.warnings, []);
  const render = createRenderer(vault);
  assert.match(render(vault.notes.get('Orientation')), /data-activity-title="What brought you here\?" data-activity-id="what-brought-you-here"/);
  for (const id of ['Movement', 'Breath', 'Money check-in']) {
    assert.equal(vault.notes.get(id).frontmatter.activity, true);
  }
  assert.equal((render(vault.notes.get('World data')).match(/class="chart-embed"/g) ?? []).length, 6);
  for (const id of [...ids, 'Course', 'Base Note']) {
    assert.match(vault.notes.get(id).body, /\*AI-written draft\.\*/);
  }
  assert.match(vault.notes.get('Physical wellness').body, /^# Physical wellness/m);
});

test('build publishes curriculum only on bootstrap, with unchanged public note fields', async () => {
  await fixture({
    'Base Note.md': '# Home', 'Course.md': '# Book\n\nRead [[Lesson]]. <script>alert("intro")</script>\n\n## Start\n\n- [[Lesson]]\n\n*AI-written draft.*', 'Lesson.md': '# Lesson',
  }, async (vault, root) => {
    const out = join(root, 'output');
    await run(process.execPath, ['scripts/build.mjs'], {
      env: { ...process.env, VAULT_ROOT: root, OUT_DIR: out },
    });
    const data = JSON.parse(await readFile(join(out, 'notes.json'), 'utf8'));
    const { introductionHtml, ...outline } = data.bootstrap.curriculum;
    assert.deepEqual(outline, buildCurriculum(vault));
    assert.match(introductionHtml, /href="\.\/\?note=Lesson"/);
    assert.match(introductionHtml, /&lt;script&gt;/);
    assert.doesNotMatch(introductionHtml, /<script\b/);
    assert.ok(data.notes.Course.html.includes('data-note-id="Lesson"'));
    assert.match(data.notes.Course.html, /<h1 id="book">Book<\/h1>/);
    assert.match(data.notes.Course.html, /<h2 id="start">Start<\/h2>/);
    assert.match(data.notes.Course.html, /<em>AI-written draft\.<\/em>/);
    assert.equal((data.notes.Course.html.match(/data-note-id="Lesson"/g) ?? []).length, 2,
      'the introduction excerpt must not poison the complete Course note cache');
    assert.deepEqual(Object.keys(data.notes.Lesson).sort(), [
      'id', 'title', 'source', 'html', 'text', 'obsidianUrl', 'activity', 'breadcrumbs', 'links', 'backlinks',
    ].sort());
    await rm(join(root, 'Course.md'));
    await run(process.execPath, ['scripts/build.mjs'], {
      env: { ...process.env, VAULT_ROOT: root, OUT_DIR: out },
    });
    const without = JSON.parse(await readFile(join(out, 'notes.json'), 'utf8'));
    assert.equal(without.bootstrap.curriculum, null);
  });
});
