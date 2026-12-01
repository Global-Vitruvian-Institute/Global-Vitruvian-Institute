import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LEARNING_DEFINITIONS } from '../reader/public/learning-model.js';
import { organizableDefinitions, summarizeOrganizing } from '../reader/public/organize-ui.js';

const SOURCE = fileURLToPath(new URL('../reader/public/organize-ui.js', import.meta.url));

test('summarizeOrganizing counts states, verification, participants and instances', () => {
  const instances = [
    { id: 'i1', state: 'planned', organizerId: 'a' },
    { id: 'i2', state: 'active', organizerId: 'a' },
    { id: 'i3', state: 'completed', organizerId: 'a' },
    { id: 'i4', state: 'cancelled', organizerId: 'a' },
    { id: 'i5', state: 'planned', organizerId: 'a' },
  ];
  const participations = [
    { id: 'p1', instanceId: 'i1', accountId: 'x', status: 'pending' },
    { id: 'p2', instanceId: 'i1', accountId: 'y', status: 'pending' },
    { id: 'p3', instanceId: 'i2', accountId: 'x', status: 'verified' },
    { id: 'p4', instanceId: 'i3', accountId: 'z', status: 'completed' },
  ];

  const summary = summarizeOrganizing(instances, participations);
  assert.deepEqual(summary.byState, { planned: 2, active: 1, completed: 1, cancelled: 1 });
  assert.equal(summary.pendingVerification, 2);
  assert.equal(summary.participants, 3);
  assert.equal(summary.organizedCount, 5);
});

test('summarizeOrganizing is stable on empty and malformed input', () => {
  assert.deepEqual(summarizeOrganizing(), {
    byState: { planned: 0, active: 0, completed: 0, cancelled: 0 },
    pendingVerification: 0,
    participants: 0,
    organizedCount: 0,
  });
  assert.deepEqual(summarizeOrganizing([null, 'x', { state: 'draft' }], [null]).byState, {
    planned: 0, active: 0, completed: 0, cancelled: 0,
  });
});

test('summarizeOrganizing does not mutate its inputs', () => {
  const instances = [{ id: 'i1', state: 'planned', organizerId: 'a' }];
  const participations = [{ id: 'p1', accountId: 'x', status: 'pending' }];
  summarizeOrganizing(instances, participations);
  assert.deepEqual(instances, [{ id: 'i1', state: 'planned', organizerId: 'a' }]);
  assert.deepEqual(participations, [{ id: 'p1', accountId: 'x', status: 'pending' }]);
});

test('organizableDefinitions keeps available organized/event/session definitions, sorted', () => {
  const definitions = [
    { id: 'z-event', title: 'Zeta', availability: 'available', coordination: 'independent', lifecycle: 'event' },
    { id: 'a-session', title: 'Alpha', availability: 'available', coordination: 'independent', lifecycle: 'session' },
    { id: 'm-organized', title: 'Middle', availability: 'available', coordination: 'organized', lifecycle: 'habit' },
    { id: 'example', title: 'Example', availability: 'example', coordination: 'organized', lifecycle: 'event' },
    { id: 'habit', title: 'Habit', availability: 'available', coordination: 'independent', lifecycle: 'habit' },
    { id: 'project', title: 'Project', availability: 'available', coordination: 'independent', lifecycle: 'project' },
  ];

  const result = organizableDefinitions(definitions);
  assert.deepEqual(result.map((definition) => definition.id), ['a-session', 'm-organized', 'z-event']);
  assert.equal(result.length, 3);
});

test('organizableDefinitions excludes examples and does not mutate its input', () => {
  const definitions = [
    { id: 'kept', title: 'Kept', availability: 'available', coordination: 'organized', lifecycle: 'event' },
    { id: 'dropped', title: 'Dropped', availability: 'example', coordination: 'organized', lifecycle: 'event' },
  ];
  const before = definitions.map((definition) => definition.id);
  const result = organizableDefinitions(definitions);
  assert.deepEqual(result.map((definition) => definition.id), ['kept']);
  assert.deepEqual(definitions.map((definition) => definition.id), before);
  assert.notEqual(result, definitions);
});

test('organizableDefinitions over the published catalog keeps only listening-exchange', () => {
  const ids = organizableDefinitions(LEARNING_DEFINITIONS).map((definition) => definition.id);
  assert.deepEqual(ids, ['listening-exchange']);
  assert.ok(!ids.includes('community-workshop'));
  assert.ok(!ids.includes('vitruvian-field-visit'));
});

test('the module imports in Node without a DOM', async () => {
  assert.equal(typeof document, 'undefined');
  const module = await import('../reader/public/organize-ui.js');
  assert.equal(typeof module.createOrganizeUi, 'function');
  assert.equal(typeof module.summarizeOrganizing, 'function');
  assert.equal(typeof module.organizableDefinitions, 'function');
});

test('the source uses the organize panel class and no inline style block', async () => {
  const source = await readFile(SOURCE, 'utf8');
  assert.match(source, /organize-panel/);
  assert.doesNotMatch(source, /<style/);
  assert.doesNotMatch(source, /innerHTML/);
});
