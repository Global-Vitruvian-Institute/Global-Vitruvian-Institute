import test from 'node:test';
import assert from 'node:assert/strict';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
import { buildCurriculum } from '../reader/src/curriculum.js';
import { createRenderer } from '../reader/src/render.js';

await loadFrontmatterParser();
test('Finding support is the second public lesson, with private offline practice rather than a collected activity', async () => {
  const vault = await loadVault('vault');
  const note = vault.notes.get('Finding support');
  assert.ok(note);
  assert.notEqual(note.frontmatter.activity, true);
  assert.equal(buildCurriculum(vault).chapters.flatMap(chapter => chapter.notes)[1].id, note.id);
  const html = createRenderer(vault)(note);
  assert.match(html, /Optional private activity/);
  assert.match(html, /No response is collected/);
  assert.match(html, /Do not enter names, contact details, or relationship histories here/);
  assert.match(html, /not monitored for emergencies and is not a crisis service/);
  assert.match(html, /visit counts and timestamps/);
  assert.match(html, /accessible to authorised reviewers or administrators/);
  assert.match(html, /These records do not show whether you did the activity/);
  assert.match(html, /not a validated intervention or clinically reviewed advice/);
  assert.doesNotMatch(html, /class="inline-activity|data-activity-|<form\b|<textarea\b|<button\b/);
  for (const href of [
    'https://childhelplineinternational.org/helplines/',
    'https://learning.nspcc.org.uk/news/why-language-matters/safe-adults',
    'https://www.unicef.org/documents/i-support-my-friends',
    'https://www.unicef.org/youthledaction/mental-wellness-young-changemaker',
  ]) assert.ok(html.includes(`href="${href}"`), href);
  assert.match(createRenderer(vault)(vault.notes.get('Orientation')), /data-activity-id="what-brought-you-here"/,
    'the generic collected activity remains available elsewhere');
});
