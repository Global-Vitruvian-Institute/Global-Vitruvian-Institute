/**
 * Domain tests for the learning platform model. No storage, no network: just
 * the rules that both the store and the database are expected to agree on.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_TYPES,
  LEARNING_DEFINITIONS as DEFAULT_DEFINITIONS,
  LearningError,
  SELF_SELECTABLE_ROLES,
  assertStateTransition,
  canOrganize,
  checkInstanceStart,
  completionStatusFor,
  createDefinitionIndex,
  defaultLearningProfile,
  deriveCredentials,
  normalizeArtifactUrl,
  normalizeProfileInput,
  qualificationIdsOf,
  requiredAcknowledgements,
  validateDefinition,
} from '../reader/public/learning-model.js';

import { loadActivities } from '../reader/src/activities.js';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
await loadFrontmatterParser();
const LEARNING_DEFINITIONS = await loadActivities('activities', await loadVault('vault'));
const LEARNING_DEFINITION_BY_ID = Object.fromEntries(LEARNING_DEFINITIONS.map(d => [d.id, d]));

const AVAILABLE_IDS = [
  'Breath',
  'Movement',
  'Money check-in',
  'Orientation#what-brought-you-here',
  'listening-exchange',
  'community-observation-project',
];
const EXAMPLE_IDS = ['community-workshop', 'vitruvian-field-visit'];

test('the catalog publishes six available and two example definitions', () => {
  const available = LEARNING_DEFINITIONS.filter((definition) => definition.availability === 'available');
  const examples = LEARNING_DEFINITIONS.filter((definition) => definition.availability === 'example');
  assert.deepEqual(available.map((definition) => definition.id).sort(), [...AVAILABLE_IDS].sort());
  assert.deepEqual(examples.map((definition) => definition.id).sort(), [...EXAMPLE_IDS].sort());
  assert.deepEqual(DEFAULT_DEFINITIONS, []);
  for (const definition of LEARNING_DEFINITIONS) {
    assert.deepEqual(validateDefinition(definition), [], `${definition.id} should be well formed`);
  }
});

test('a definition index looks up by id and ignores blanks', () => {
  const index = createDefinitionIndex([...LEARNING_DEFINITIONS, { id: '' }, null]);
  assert.equal(index.get('Breath').title, 'Breath');
  assert.equal(index.get('nope'), null);
  assert.equal(index.has('community-workshop'), true);
  assert.equal(index.list().length, LEARNING_DEFINITIONS.length);
  assert.equal(createDefinitionIndex().get('Breath'), null);
});

test('only http(s) artifact links are accepted', () => {
  assert.equal(normalizeArtifactUrl(''), null);
  assert.equal(normalizeArtifactUrl(undefined), null);
  assert.equal(normalizeArtifactUrl('https://example.com/x'), 'https://example.com/x');
  assert.throws(() => normalizeArtifactUrl('javascript:alert(1)'), LearningError);
  assert.throws(() => normalizeArtifactUrl('not a url'), LearningError);
});

/* ------------------------------------------------------------- profiles --- */

test('a profile defaults to a learner with no roles or qualifications', () => {
  assert.deepEqual(defaultLearningProfile('a1'), {
    accountId: 'a1', accountType: 'learner', roles: [], qualifications: [],
  });
  assert.equal(canOrganize(defaultLearningProfile('a1')), false);
  assert.equal(canOrganize({ accountType: 'educator-organizer' }), true);
});

test('roles are self-selectable but admin and reviewer are reserved', () => {
  const next = normalizeProfileInput(
    { accountType: 'educator-organizer', roles: ['organizer', 'educator', 'organizer'] },
    defaultLearningProfile('a1'),
  );
  assert.deepEqual(next.roles, ['organizer', 'educator']);
  assert.equal(next.accountType, 'educator-organizer');
  assert.deepEqual([...SELF_SELECTABLE_ROLES], ['organizer', 'educator', 'facilitator']);

  for (const role of ['admin', 'reviewer']) {
    assert.throws(
      () => normalizeProfileInput({ roles: [role] }, defaultLearningProfile('a1')),
      (error) => error instanceof LearningError && error.code === 'FORBIDDEN',
    );
  }
  assert.throws(() => normalizeProfileInput({ roles: ['wizard'] }, defaultLearningProfile('a1')), LearningError);
  assert.throws(() => normalizeProfileInput({ accountType: 'admin' }, defaultLearningProfile('a1')), LearningError);
});

test('qualifications are issued, never self-granted', () => {
  const held = { ...defaultLearningProfile('a1'), qualifications: ['site-access'] };
  const kept = normalizeProfileInput({ qualifications: ['site-access'] }, held);
  assert.deepEqual(kept.qualifications, ['site-access']);
  assert.throws(
    () => normalizeProfileInput({ qualifications: ['site-access', 'forged'] }, held),
    (error) => error.code === 'FORBIDDEN',
  );
  assert.deepEqual([...qualificationIdsOf({ qualifications: ['a', { id: 'b' }] })].sort(), ['a', 'b']);
});

/* ---------------------------------------------------------------- start --- */

test('an example definition can never be started', () => {
  for (const id of EXAMPLE_IDS) {
    assert.throws(
      () => checkInstanceStart(LEARNING_DEFINITION_BY_ID[id], { accountId: 'a1' }),
      (error) => error.code === 'FORBIDDEN',
    );
  }
});

test('start restrictions are enforced, not merely hidden', () => {
  const accountOnly = {
    ...LEARNING_DEFINITION_BY_ID.Breath,
    id: 'account-only',
    restrictions: { start: 'account', qualificationIds: [] },
  };
  assert.throws(() => checkInstanceStart(accountOnly, {}), (error) => error.code === 'FORBIDDEN');
  assert.equal(checkInstanceStart(accountOnly, { accountId: 'a1' }), true);

  const organized = {
    ...LEARNING_DEFINITION_BY_ID.Breath,
    id: 'organized',
    restrictions: { start: 'organizer', qualificationIds: [] },
  };
  assert.throws(
    () => checkInstanceStart(organized, { accountId: 'a1' }),
    (error) => error.code === 'FORBIDDEN',
  );
  assert.throws(
    () => checkInstanceStart(organized, { accountId: 'a1', organizerId: 'a1', profile: defaultLearningProfile('a1') }),
    (error) => error.code === 'FORBIDDEN',
  );
  assert.equal(
    checkInstanceStart(organized, {
      accountId: 'a1',
      organizerId: 'a1',
      profile: { accountType: 'educator-organizer' },
    }),
    true,
  );
});

test('coordination is independent of start restrictions; restricted admission fails closed', () => {
  const definition = { ...LEARNING_DEFINITION_BY_ID.Breath, coordination: 'organized' };
  assert.equal(checkInstanceStart(definition), true, 'public start also works for guests');
  assert.equal(checkInstanceStart(definition, { accountId: 'a1' }), true);
  assert.throws(() => checkInstanceStart(definition, { accountId: 'a1', organizerId: 'a1', profile: defaultLearningProfile('a1') }), e => e.code === 'FORBIDDEN');
  for (const accountId of [null, 'a1']) {
    assert.throws(() => checkInstanceStart({ ...definition, access: 'restricted' }, { accountId }), e => e.code === 'FORBIDDEN');
  }
});

test('qualification metadata does not gate a start while formal gating is deferred', () => {
  const gated = {
    ...LEARNING_DEFINITION_BY_ID.Breath,
    id: 'gated',
    restrictions: { start: 'public', qualificationIds: ['site-access'] },
  };
  assert.equal(checkInstanceStart(gated, { accountId: 'a1', profile: defaultLearningProfile('a1') }), true);
  assert.equal(
    checkInstanceStart(gated, {
      accountId: 'a1',
      profile: { accountType: 'learner', roles: [], qualifications: ['site-access'] },
    }),
    true,
  );
});

test('required acknowledgements must be collected before starting', () => {
  const gated = {
    ...LEARNING_DEFINITION_BY_ID.Breath,
    id: 'ack',
    requirements: [{ kind: 'requirement', text: 'Agree to the terms.', key: 'agree' }],
  };
  assert.deepEqual(requiredAcknowledgements(gated), ['agree']);
  assert.throws(
    () => checkInstanceStart(gated, { accountId: 'a1' }),
    (error) => error.code === 'ACKNOWLEDGEMENT_REQUIRED',
  );
  assert.equal(checkInstanceStart(gated, { accountId: 'a1', acknowledgedRequirements: ['agree'] }), true);
});

/* ----------------------------------------------------------- transitions --- */

test('instance transitions allow only the documented moves', () => {
  assert.equal(assertStateTransition('planned', 'active'), 'active');
  assert.equal(assertStateTransition('active', 'completed'), 'completed');
  assert.equal(assertStateTransition('active', 'cancelled'), 'cancelled');
  assert.equal(assertStateTransition('planned', 'planned'), 'planned');
  for (const [from, to] of [['planned', 'completed'], ['completed', 'active'], ['cancelled', 'planned']]) {
    assert.throws(
      () => assertStateTransition(from, to),
      (error) => error.code === 'INVALID_TRANSITION',
    );
  }
  assert.throws(() => assertStateTransition('active', 'nonsense'), LearningError);
});

test('the completion method decides the first participation status', () => {
  assert.equal(completionStatusFor('self-report'), 'completed');
  assert.equal(completionStatusFor('organizer'), 'pending');
  assert.equal(completionStatusFor('evidence'), 'pending');
  assert.throws(() => completionStatusFor('guess'), LearningError);
});

/* ---------------------------------------------------------- credentials --- */

test('credentials derive from completed or verified work only', () => {
  const records = [
    { id: 'p1', instanceId: 'i1', definitionId: 'Breath', status: 'completed', method: 'self-report', createdAt: 't1' },
    { id: 'p2', instanceId: 'i2', definitionId: 'Movement', status: 'verified', method: 'evidence', createdAt: 't2' },
    { id: 'p3', instanceId: 'i3', definitionId: 'Breath', status: 'pending', method: 'evidence', createdAt: 't3' },
    { id: 'p4', instanceId: 'i4', definitionId: 'Breath', status: 'changes_requested', method: 'evidence', createdAt: 't4' },
  ];
  const credentials = deriveCredentials(records);
  assert.deepEqual(credentials.map((credential) => credential.participationId), ['p1', 'p2']);
  assert.equal(credentials[0].status, 'completed');
  assert.deepEqual(deriveCredentials([]), []);
});

test('the account types are learner and educator-organizer', () => {
  assert.deepEqual([...ACCOUNT_TYPES], ['learner', 'educator-organizer']);
});
