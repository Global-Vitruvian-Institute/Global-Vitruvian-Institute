import test from 'node:test';
import assert from 'node:assert/strict';
import { activityRegistrySql } from '../reader/src/activity-registry.js';
import { loadActivities } from '../reader/src/activities.js';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
import { publishedDefinitions } from '../reader/public/learning-context.js';

await loadFrontmatterParser();
test('no browser fallback catalog appears when a build publishes no definitions', () => {
  for (const input of [null, {}, { activities: [] }]) assert.deepEqual(publishedDefinitions(input), []);
  const catalog = [{ id: 'synthetic' }];
  assert.equal(publishedDefinitions({ activities: catalog }), catalog);
});
test('the server catalog is generated from exactly the validated Markdown definitions', async () => {
  const definitions = await loadActivities('activities', await loadVault('vault'));
  const sql = activityRegistrySql(definitions);
  for (const d of definitions) assert.ok(sql.includes(`('${d.id.replaceAll("'", "''")}',`), d.id);
  assert.equal((sql.match(/^\('/gm) ?? []).length, definitions.length);
  assert.match(sql, /^begin;/m);
  assert.match(sql, /on conflict \(id\) do update/);
  assert.match(sql, /update public.learning_definitions set availability = 'example'/);
  assert.match(sql, /commit;/);
  assert.doesNotMatch(sql, /<h[1-6]|service_role|secret|insert into public.profiles/i);
});
test('server projection escapes SQL strings and includes only enforced acknowledgements', () => {
  const sql = activityRegistrySql([{
    id: "author's-test", availability: 'available', access: 'public', coordination: 'independent',
    restrictions: { start: 'public', qualificationIds: [] }, qualificationIds: [], completionMethods: ['self-report'],
    requirements: [{ kind: 'recommendation', key: 'optional' }, { kind: 'warning', key: 'warning' }, { kind: 'requirement', text: "It's required" }],
  }]);
  assert.match(sql, /author''s-test/);
  assert.match(sql, /array\['It''s required'\]::text\[\]/);
  assert.doesNotMatch(sql, /optional|warning/);
  assert.doesNotMatch(activityRegistrySql([]), /insert into/);
});
