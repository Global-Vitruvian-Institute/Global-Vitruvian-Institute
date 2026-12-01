import test from 'node:test';
import assert from 'node:assert/strict';
import { externalLinkKind, externalLinkSuffix } from '../reader/public/link-treatment.js';
import { createRenderer } from '../reader/src/render.js';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
import { buildCurriculum } from '../reader/src/curriculum.js';

export const conceptIds = ['Asking for help', 'Attention', 'Averages', 'Boundaries', 'Evidence', 'Habits', 'Listening', 'Observation and interpretation', 'Privacy and sharing', 'Questions', 'Rest', 'Spending choices', 'Uncertainty'];

test('destination classifier is pure, scheme-aware, and not a URL validator', () => {
  for (const href of ['https://example.test', 'http://example.test/a', '//example.test/a', ' HTTPS://example.test ']) assert.equal(externalLinkKind(href), 'external', href);
  for (const href of ['mailto:a@example.test', ' MAILTO:a@example.test ']) assert.equal(externalLinkKind(href), 'email', href);
  for (const href of [null, undefined, 4, '', '/Note', './?note=Note', '#part', 'blob:https://example.test/id', 'tel:123', 'javascript:alert(1)']) assert.equal(externalLinkKind(href), null, String(href));
  assert.equal(externalLinkSuffix(null), '');
  assert.equal(externalLinkSuffix('untrusted <script>'), '');
  assert.match(externalLinkSuffix('external'), /aria-hidden="true" data-link-marker="external">↗<\/span>/);
  assert.match(externalLinkSuffix('external'), /class="visually-hidden" data-link-marker="external"> \(external site, opens in a new tab\)<\/span>/);
  assert.match(externalLinkSuffix('email'), /opens your email app/);
  assert.doesNotMatch(externalLinkSuffix('email'), /↗|new tab/);
});

const render = createRenderer({ resolveNote: name => name === 'Local' ? { id: 'Local', title: 'Local' } : null, resolveAsset: () => null });
test('renderer preserves titled nested Markdown labels, escapes attributes, and decorates only actual external destinations', () => {
  const html = render({ id: 'Here', body: '[A **bold** & label](https://example.test/?a=1&b=2 "Author & title")\n\n[Email](mailto:a@example.test "Email title")\n\n[[Local|Inside]] [Jump](#part)\n\n<script>alert(1)</script> [bad](javascript:alert(1))' });
  assert.match(html, /href="https:\/\/example.test\/\?a=1&amp;b=2" title="Author &amp; title"/);
  assert.ok(html.includes('A <strong>bold</strong> &amp; label' + externalLinkSuffix('external')));
  assert.match(html, /data-link-destination="external"/);
  assert.match(html, /rel="noreferrer noopener" target="_blank"/);
  const email = html.match(/<a [^>]*href="mailto:[\s\S]*?<\/a>/)?.[0];
  assert.ok(email);
  assert.match(email, /title="Email title"/);
  assert.match(email, /data-link-destination="email"/);
  assert.doesNotMatch(email, /target=|new tab|↗/);
  assert.match(html, /href="\/Local" data-note-id="Local">Inside<\/a>/);
  const fragment = html.match(/<a [^>]*href="#part"[^>]*>Jump<\/a>/)?.[0];
  assert.ok(fragment);
  assert.doesNotMatch(fragment, /data-note-id|data-link-destination|undefined/);
  assert.doesNotMatch(html, /<script|href="javascript:/);
});

test('chart captions, sources and remote-image references carry inert accessible external suffixes', () => {
  const html = render({ id: 'Chart', body: '> [!chart] Chart\n> See [caption](https://example.test/caption).\n> https://ourworldindata.org/grapher/life-expectancy\n\n![Remote](https://example.test/image.png)' });
  assert.equal((html.match(/data-link-destination="external"/g) || []).length, 3);
  assert.equal(html.split(externalLinkSuffix('external')).length - 1, 3);
  assert.doesNotMatch(html, /<iframe|<img|<form|<textarea|<script/);
});

test('concept graph is substantive, resolved and connected without changing the curated core', async () => {
  await loadFrontmatterParser();
  const vault = await loadVault('vault');
  const course = buildCurriculum(vault);
  const core = course.chapters.flatMap(chapter => chapter.notes.map(note => note.id));
  assert.equal(vault.notes.size, 27);
  assert.deepEqual(vault.warnings, []);
  assert.deepEqual([...vault.notes.values()].filter(note => note.frontmatter.kind === 'concept').map(note => note.id).sort(), [...conceptIds].sort());
  assert.equal(core.length, 12);
  assert.equal(course.chapters.length, 8);
  let total = 0;
  for (const note of vault.notes.values()) {
    const links = note.links.filter(link => link.kind === 'note');
    total += links.length;
    for (const link of links) assert.ok(vault.notes.has(link.id), `${note.id} -> ${link.id}`);
    assert.match(note.body, /\*AI-written draft\.\*/);
    assert.ok(note.backlinks.some(link => link.id !== note.id), `${note.id} must not be orphaned`);
    assert.ok(new Set(links.filter(link => link.id !== note.id).map(link => link.id)).size >= 2, `${note.id} needs meaningful distinct graph connections`);
    if (!conceptIds.includes(note.id)) continue;
    assert.ok(!core.includes(note.id), `${note.id} is Explore-only`);
    const prose = note.body.replace(/^#.*$/gm, '').replace(/\*AI-written draft\.\*/, '').trim();
    assert.ok(prose.split(/\s+/).length >= 70, `${note.id} has meaningful prose`);
    assert.ok(new Set(links.filter(link => link.id !== note.id).map(link => link.id)).size >= 2, `${note.id} needs distinct outgoing connections`);
    assert.ok(note.backlinks.some(link => !conceptIds.includes(link.id) && link.id !== 'Course'), `${note.id} needs existing-note inbound discovery`);
    assert.doesNotMatch(note.body, /\bTODO\b|coming soon|placeholder/i);
  }
  assert.ok(total >= 100, `dense graph, not an exact editorial link count: ${total}`);
});
