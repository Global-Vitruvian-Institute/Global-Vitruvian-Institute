import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarizeParticipations, identityFacts, createMeUi } from '../reader/public/me-ui.js';

const definitions = [
  { id: 'Breath', title: 'Breath' },
  { id: 'Movement', title: 'Movement' },
];

test('only completed and verified participations produce credentials', () => {
  const records = [
    { id: 'p1', instanceId: 'i1', definitionId: 'Breath', status: 'completed', method: 'self-report', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'p2', instanceId: 'i2', definitionId: 'Movement', status: 'verified', method: 'evidence', createdAt: '2026-01-02T00:00:00.000Z' },
    { id: 'p3', instanceId: 'i3', definitionId: 'Breath', status: 'pending', method: 'evidence', createdAt: '2026-01-03T00:00:00.000Z' },
    { id: 'p4', instanceId: 'i4', definitionId: 'Movement', status: 'changes_requested', method: 'evidence', createdAt: '2026-01-04T00:00:00.000Z' },
  ];
  const summary = summarizeParticipations(records, definitions);
  assert.deepEqual(summary.credentials.map((credential) => credential.participationId), ['p1', 'p2']);
  assert.deepEqual(summary.credentials.map((credential) => credential.status), ['completed', 'verified']);
  assert.equal(summary.completed, 1);
  assert.equal(summary.verified, 1);
  assert.equal(summary.pending, 1);
  assert.equal(summary.changes_requested, 1);
  assert.equal(summary.total, 4);
});

test('a credential title comes from the definition and falls back to its id', () => {
  const summary = summarizeParticipations([
    { id: 'p1', instanceId: 'i1', definitionId: 'Breath', status: 'completed', method: 'self-report', createdAt: null },
    { id: 'p2', definitionId: 'not-published', status: 'verified', method: 'organizer', createdAt: null },
  ], definitions);
  assert.equal(summary.credentials[0].title, 'Breath');
  assert.equal(summary.credentials[1].title, 'not-published');
  assert.equal(summary.credentials[0].method, 'self-report');
  assert.equal(summary.credentials[1].instanceId, undefined);
});

test('empty input yields zero counts and no credentials', () => {
  const summary = summarizeParticipations();
  assert.deepEqual(summary.credentials, []);
  assert.equal(summary.total, 0);
  assert.equal(summary.completed, 0);
});

test('identityFacts labels account types and fills empty lists', () => {
  assert.deepEqual(identityFacts({ accountType: 'learner', roles: [], qualifications: [] }), [
    ['Account type', 'Learner'],
    ['Roles', 'None yet'],
    ['Qualifications', 'None yet'],
  ]);
  const organizer = identityFacts({
    accountType: 'educator-organizer',
    roles: ['organizer', 'facilitator'],
    qualifications: ['site-access'],
  });
  assert.equal(organizer[0][1], 'Educator / organizer');
  assert.equal(organizer[1][1], 'Organizer, Facilitator');
  assert.equal(organizer[2][1], 'site-access');
});

test('identityFacts tolerates qualification objects and a missing profile', () => {
  const rows = identityFacts({
    accountType: 'learner',
    roles: ['educator'],
    qualifications: [{ id: 'site-access', label: 'Site access' }, 'issued-certificate'],
  });
  assert.equal(rows[2][1], 'Site access, issued-certificate');
  assert.deepEqual(identityFacts(null)[1], ['Roles', 'None yet']);
});

test('the module imports without a DOM and exposes the Me API', () => {
  assert.equal(typeof createMeUi, 'function');
  const ui = createMeUi({ learning: {}, definitions });
  assert.equal(typeof ui.mount, 'function');
  assert.equal(typeof ui.refresh, 'function');
  assert.equal(typeof ui.destroy, 'function');
});

test('the source carries the credentials hook and no inline style element', () => {
  const source = readFileSync(new URL('../reader/public/me-ui.js', import.meta.url), 'utf8');
  assert.ok(source.includes('me-credentials'));
  assert.ok(!source.includes('<style'));
});
