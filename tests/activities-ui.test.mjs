/**
 * activities-ui.test.mjs — the pure parts of the public Activities page.
 *
 * These tests run in Node with no DOM, which is itself the point: the filter,
 * preview and requirement helpers must not need a document, a store or a
 * browser. The class-name contract is checked lightly against the source so a
 * later edit cannot quietly drop the preview body or start inlining styles.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  filterDefinitions, previewFacts, requirementList, trackerStatus,
} from '../reader/public/activities-ui.js';

const SOURCE_PATH = fileURLToPath(new URL('../reader/public/activities-ui.js', import.meta.url));

const definitions = [
  {
    id: 'beta',
    title: 'Beta group practice',
    summary: 'A group practice in a classroom.',
    availability: 'available',
    subjectId: 'attention',
    formatId: 'practice',
    participation: 'group',
    setting: 'classroom',
    facilitation: 'educator-led',
    support: 'required',
    coordination: 'organized',
    access: 'public',
    lifecycle: 'event',
    suitability: ['anyone'],
    curriculumIds: ['community'],
  },
  {
    id: 'alpha',
    title: 'Alpha solo reflection',
    summary: 'A private solo reflection.',
    availability: 'example',
    subjectId: 'practice',
    formatId: 'reflection',
    participation: 'individual',
    setting: 'independent',
    facilitation: 'self-directed',
    support: 'optional',
    coordination: 'independent',
    access: 'public',
    lifecycle: 'one-off',
    suitability: ['adults'],
    curriculumIds: ['orientation'],
  },
  {
    id: 'gamma',
    title: 'Gamma exchange',
    summary: 'A peer-to-peer listening exchange.',
    availability: 'available',
    subjectId: 'conversation',
    formatId: 'exchange',
    participation: 'peer-to-peer',
    setting: 'community',
    facilitation: 'peer-led',
    support: 'recommended',
    coordination: 'independent',
    access: 'public',
    lifecycle: 'session',
    suitability: ['anyone'],
    curriculumIds: ['orientation', 'community'],
  },
];

const ids = (list) => list.map((definition) => definition.id);

test('the module imports in Node with no DOM and no store', () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(typeof filterDefinitions, 'function');
  assert.equal(typeof previewFacts, 'function');
  assert.equal(typeof requirementList, 'function');
});

test('query matches title, summary, taxonomy labels and curriculum ids', () => {
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'solo' })), ['alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'PEER' })), ['gamma']);
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'peer-to-peer' })), ['gamma']);
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'conversation' })), ['gamma']);
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'community' })), ['beta', 'gamma']);
  assert.deepEqual(ids(filterDefinitions(definitions, { query: 'nothing here' })), []);
});

test('each taxonomy dimension restricts the list', () => {
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { participation: ['group'] } })), ['beta']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { lifecycle: ['session'] } })), ['gamma']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { availability: ['example'] } })), ['alpha']);
  assert.deepEqual(
    ids(filterDefinitions(definitions, { filters: { participation: ['individual', 'peer-to-peer'] } })),
    ['gamma', 'alpha'],
  );
});

test('empty and absent filters do not restrict, and unknown keys are ignored', () => {
  assert.deepEqual(ids(filterDefinitions(definitions)), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: {} })), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { subjectId: [] } })), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { colour: ['red'] } })), ['beta', 'gamma', 'alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { subjectId: ['no-such-subject'] } })), []);
});

test('available definitions sort before examples, then by title', () => {
  const result = filterDefinitions(definitions);
  assert.deepEqual(ids(result), ['beta', 'gamma', 'alpha']);
  assert.equal(result[0].availability, 'available');
  assert.equal(result.at(-1).availability, 'example');
});

test('filtering returns a new array and does not mutate the input', () => {
  const before = structuredClone(definitions);
  const result = filterDefinitions(definitions, { query: 'solo' });
  assert.notEqual(result, definitions);
  assert.deepEqual(definitions, before);
  assert.deepEqual(ids(definitions), ['beta', 'alpha', 'gamma']);
});

test('array-valued suitability and qualification filters stay independent', () => {
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { suitability: ['adults'] } })), ['alpha']);
  assert.deepEqual(ids(filterDefinitions(definitions, { filters: { suitability: ['anyone'], participation: ['group'] } })), ['beta']);
});

test('tracker uses the learner completion, not an organized session state', () => {
  assert.equal(trackerStatus({ state: 'planned' }, { status: 'verified' }), 'completed');
  assert.equal(trackerStatus({ state: 'completed' }, { status: 'pending' }), 'active');
  assert.equal(trackerStatus({ state: 'completed', organizerId: 'synthetic' }), 'active');
  assert.equal(trackerStatus({ state: 'completed' }, { status: 'changes_requested' }), 'active');
  assert.equal(trackerStatus({ state: 'planned' }), 'planned');
});

test('previewFacts labels the taxonomy and humanises ids', () => {
  const rows = previewFacts(definitions[2]);
  const map = Object.fromEntries(rows);
  assert.equal(map.Subject, 'Conversation');
  assert.equal(map.Format, 'Exchange');
  assert.equal(map.Participation, 'Peer to peer');
  assert.equal(map.Facilitation, 'Peer led');
  assert.equal(map.Lifecycle, 'Session');
  assert.equal(map.Suitability, 'Anyone');
  assert.equal(map.Completion, undefined);
  assert.equal(map['Materials'], undefined);
});

test('previewFacts omits empty values', () => {
  const rows = previewFacts({ subjectId: 'attention' });
  assert.deepEqual(rows, [['Subject', 'Attention']]);
  assert.deepEqual(previewFacts({}), []);
  assert.deepEqual(previewFacts(null), []);
});

test('previewFacts joins lists and humanises completion methods', () => {
  const rows = previewFacts({
    materials: ['A timer', 'A notebook'],
    completionMethods: ['self-report', 'evidence'],
    duration: '30 minutes',
  });
  const map = Object.fromEntries(rows);
  assert.equal(map.Materials, 'A timer, A notebook');
  assert.equal(map.Completion, 'Self report, Evidence');
  assert.equal(map.Duration, '30 minutes');
});

test('requirementList maps to kind, key and text, defaulting the key to text', () => {
  const list = requirementList({
    requirements: [
      { kind: 'warning', text: 'Be careful.' },
      { kind: 'requirement', key: 'site-access', text: 'A qualification is required.' },
      null,
    ],
  });
  assert.deepEqual(list, [
    { kind: 'warning', key: 'Be careful.', text: 'Be careful.' },
    { kind: 'requirement', key: 'site-access', text: 'A qualification is required.' },
  ]);
  assert.deepEqual(requirementList({}), []);
  assert.deepEqual(requirementList(null), []);
});

test('the source keeps the class-name contract and inlines no styles', async () => {
  const source = await readFile(SOURCE_PATH, 'utf8');
  for (const name of [
    'activity-preview-body', 'activity-tracker', 'activity-filters',
    'activity-requirement-', 'activity-status-',
  ]) {
    assert.ok(source.includes(name), `source mentions ${name}`);
  }
  assert.ok(!source.includes('<style'), 'no inline style element');
  assert.ok(!source.includes('style='), 'no inline style attribute');
});
