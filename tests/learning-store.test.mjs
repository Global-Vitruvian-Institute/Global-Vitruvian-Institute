/**
 * Persistence and permission tests for the learning store.
 *
 * `fake-indexeddb` gives the local demo a real IndexedDB in Node, and a memory
 * storage stands in for localStorage. A stubbed remote client checks that the
 * Supabase path calls the documented RPCs and surfaces a missing migration
 * instead of pretending to save.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { LearningError } from '../reader/public/learning-model.js';
import { loadActivities } from '../reader/src/activities.js';
import { loadVault, loadFrontmatterParser } from '../reader/src/vault.js';
await loadFrontmatterParser();
const LEARNING_DEFINITIONS = await loadActivities('activities', await loadVault('vault'));
const LEARNING_DEFINITION_BY_ID = Object.fromEntries(LEARNING_DEFINITIONS.map(d => [d.id, d]));
import { createDemoStore, DEMO_DB_NAME } from '../reader/public/demo-store.js';
import { createLearningStore, GUEST_STORAGE_KEY } from '../reader/public/learning-store.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

async function signedInLocal(store = null) {
  const demo = store ?? createDemoStore({ factory: new IDBFactory() });
  const learning = createLearningStore({ store: demo, definitions: LEARNING_DEFINITIONS });
  const { account } = await demo.signIn('ada@example.com', '482913');
  return { demo, learning, account };
}

async function newAccount(demo, email) {
  const { account } = await demo.signIn(email, '482913');
  return account;
}

test('guest catalog/account reads do not require or create writable storage', async () => {
  let writes = 0;
  const learning = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage: {
    getItem: () => null,
    setItem: () => { writes++; throw new Error('Storage disabled'); },
  } });
  assert.deepEqual(await learning.listInstances(), []);
  assert.deepEqual(await learning.listParticipations(), []);
  assert.equal(await learning.getInstance('not-a-saved-instance'), null);
  assert.equal((await learning.getProfile(null)).accountType, 'learner');
  assert.equal(writes, 0);
  await assert.rejects(learning.createInstance({ definitionId: 'Breath' }), /could not be saved/);
});

test('issued reviewers can find independent evidence; self-selected organizers cannot take that queue', async () => {
  const { demo, learning, account } = await signedInLocal();
  const instance = await learning.createInstance({ definitionId: 'community-observation-project', accountId: account.id, state: 'active' });
  const record = await learning.completeInstance(instance.id, { accountId: account.id, method: 'evidence', artifactUrl: 'https://example.test/synthetic-work' });
  const organizer = await newAccount(demo, 'organizer-queue@example.test');
  await learning.saveProfile(organizer.id, { accountType: 'educator-organizer' });
  await assert.rejects(learning.listReviewQueue({ accountId: organizer.id }), /issued reviewer/);
  const reviewer = await newAccount(demo, 'admin@vitruvian.demo');
  assert.deepEqual((await learning.listReviewQueue({ accountId: reviewer.id })).map(r => r.id), [record.id]);
  await learning.verifyParticipation(record.id, { accountId: reviewer.id, status: 'verified' });
  assert.deepEqual(await learning.listReviewQueue({ accountId: reviewer.id }), []);
  assert.equal((await learning.credentialsFor(account.id))[0].status, 'verified');
});

/* ------------------------------------------------------------- lifecycle --- */

test('a signed-in learner plans, starts, completes and is credited', async () => {
  const { demo, learning, account } = await signedInLocal();
  await learning.saveProfile(account.id, { accountType: 'educator-organizer', roles: ['organizer'] });

  const profile = await learning.getProfile(account.id);
  assert.equal(profile.accountType, 'educator-organizer');
  assert.deepEqual(profile.roles, ['organizer']);

  const instance = await learning.createInstance({
    definitionId: 'listening-exchange',
    accountId: account.id,
    organizerId: account.id,
    notes: 'First exchange',
  });
  assert.equal(instance.state, 'planned');
  assert.equal(instance.ownerId, account.id);
  assert.equal(instance.organizerId, account.id);
  assert.deepEqual(instance.participantIds, [account.id]);

  const active = await learning.updateInstance(instance.id, { state: 'active' }, { accountId: account.id });
  assert.equal(active.state, 'active');

  const participation = await learning.completeInstance(instance.id, {
    accountId: account.id,
    method: 'self-report',
    reflection: '  We listened.  ',
  });
  assert.equal(participation.status, 'completed');
  assert.equal(participation.reflection, 'We listened.');
  assert.equal(participation.definitionId, 'listening-exchange');

  const credentials = await learning.credentialsFor(account.id);
  assert.equal(credentials.length, 1);
  assert.equal(credentials[0].participationId, participation.id);

  const listed = await learning.listParticipations({ accountId: account.id });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, participation.id);
});

test('an evidence completion waits for review, then a decision is recorded', async () => {
  const { demo, learning, account: organizer } = await signedInLocal();
  await learning.saveProfile(organizer.id, { accountType: 'educator-organizer', roles: ['educator'] });
  const instance = await learning.createInstance({
    definitionId: 'community-observation-project',
    accountId: organizer.id,
    organizerId: organizer.id,
    state: 'active',
  });
  const account = await newAccount(demo, 'participant@example.com');
  await learning.joinInstance(instance.id, { accountId: account.id });

  const pending = await learning.completeInstance(instance.id, {
    accountId: account.id,
    method: 'evidence',
    artifactUrl: 'https://example.com/notes',
    reflection: 'Notes attached.',
  });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.artifactUrl, 'https://example.com/notes');
  assert.equal((await learning.credentialsFor(account.id)).length, 0);

  await assert.rejects(() => learning.verifyParticipation(pending.id, { accountId: account.id, status: 'verified' }), e => e.code === 'FORBIDDEN');
  const changes = pending;
  await assert.rejects(
    () => learning.verifyParticipation(changes.id, { accountId: organizer.id, status: 'changes_requested' }),
    (error) => error.code === 'VALIDATION',
  );
  const decided = await learning.verifyParticipation(changes.id, {
    accountId: organizer.id,
    status: 'changes_requested',
    feedback: 'Add a date.',
  });
  assert.equal(decided.status, 'changes_requested');
  assert.equal(decided.feedback, 'Add a date.');
  await assert.rejects(
    () => learning.verifyParticipation(decided.id, { accountId: organizer.id, status: 'verified' }),
    (error) => error.code === 'INVALID_TRANSITION',
  );
  const resubmitted = await learning.completeInstance(instance.id, { accountId: account.id, method: 'evidence', artifactUrl: 'https://example.com/revised' });
  assert.equal(resubmitted.id, pending.id);
  assert.equal(resubmitted.status, 'pending');
  const verified = await learning.verifyParticipation(pending.id, { accountId: organizer.id, status: 'verified' });
  assert.equal(verified.status, 'verified');
  assert.equal((await learning.credentialsFor(account.id)).length, 1);
});

test('an evidence upload writes a submission and links it, or leaves nothing behind', async () => {
  const { demo, learning, account } = await signedInLocal();
  await learning.saveProfile(account.id, { accountType: 'educator-organizer', roles: ['educator'] });
  const instance = await learning.createInstance({
    definitionId: 'community-observation-project',
    accountId: account.id,
    organizerId: account.id,
    state: 'active',
  });

  const file = { name: 'notes.txt', type: 'text/plain', size: 3, bytes: new Uint8Array([1, 2, 3]).buffer };
  const participation = await learning.completeInstance(instance.id, {
    accountId: account.id,
    method: 'evidence',
    evidence: [file],
  });
  assert.equal(participation.status, 'pending');
  assert.ok(participation.submissionId, 'the submission should be linked');
  const stored = await demo.getSubmission(participation.submissionId);
  assert.ok(stored, 'the submission should exist in the demo store');

  // Now make the submission fail and confirm the participation is rolled back.
  const failing = { ...demo, createSubmission: async () => { throw new Error('disk full'); } };
  const fragile = createLearningStore({ store: failing, definitions: LEARNING_DEFINITIONS });
  const before = (await fragile.listParticipations({ accountId: account.id })).length;
  const another = await fragile.createInstance({ definitionId: 'community-observation-project', accountId: account.id });
  await assert.rejects(
    () => fragile.completeInstance(another.id, { accountId: account.id, method: 'evidence', evidence: [file] }),
    /disk full/,
  );
  const after = await fragile.listParticipations({ accountId: account.id });
  assert.equal(after.length, before, 'a failed upload must not leave a participation');
});

test('a participant completing does not complete the instance for everyone', async () => {
  const { demo, learning, account: organizer } = await signedInLocal();
  await learning.saveProfile(organizer.id, { accountType: 'educator-organizer', roles: ['organizer'] });
  const participantA = await newAccount(demo, 'a@example.com');
  const participantB = await newAccount(demo, 'b@example.com');

  const instance = await learning.createInstance({
    definitionId: 'Breath',
    accountId: organizer.id,
    organizerId: organizer.id,
    state: 'active',
  });
  await learning.joinInstance(instance.id, { accountId: participantA.id });
  await learning.joinInstance(instance.id, { accountId: participantB.id });

  await learning.completeInstance(instance.id, { accountId: participantA.id, method: 'self-report' });

  const fresh = await learning.getInstance(instance.id, { accountId: organizer.id });
  assert.equal(fresh.state, 'active', 'the instance is still active');
  assert.equal((await learning.listParticipations({ accountId: participantA.id })).length, 1);
  assert.equal((await learning.listParticipations({ accountId: participantB.id })).length, 0);
  await learning.updateInstance(instance.id, { state: 'completed' }, { accountId: organizer.id });
  await learning.completeInstance(instance.id, { accountId: participantB.id, method: 'self-report' });
  assert.equal((await learning.getInstance(instance.id, { accountId: organizer.id })).state, 'completed');

  // The organizer sees both participants; a stranger sees nothing.
  const stranger = await newAccount(demo, 'c@example.com');
  assert.equal(await learning.getInstance(instance.id, { accountId: stranger.id }), null);
  const forOrganizer = await learning.listParticipations({ accountId: organizer.id, instanceId: instance.id });
  assert.equal(forOrganizer.length, 2);
});

test('permissions: only the owner or organizer may change or verify', async () => {
  const { demo, learning, account: organizer } = await signedInLocal();
  await learning.saveProfile(organizer.id, { accountType: 'educator-organizer', roles: ['organizer'] });
  const other = await newAccount(demo, 'other@example.com');

  const instance = await learning.createInstance({
    definitionId: 'Breath',
    accountId: organizer.id,
    organizerId: organizer.id,
    state: 'active',
  });
  await assert.rejects(
    () => learning.updateInstance(instance.id, { notes: 'hijack' }, { accountId: other.id }),
    (error) => error.code === 'FORBIDDEN',
  );
  await learning.joinInstance(instance.id, { accountId: other.id });
  const participation = await learning.completeInstance(instance.id, { accountId: other.id, method: 'self-report' });
  await assert.rejects(
    () => learning.verifyParticipation(participation.id, { accountId: other.id, status: 'verified' }),
    (error) => error.code === 'FORBIDDEN',
  );
});

test('invalid transitions and example definitions are refused', async () => {
  const { learning, account } = await signedInLocal();
  const instance = await learning.createInstance({ definitionId: 'Breath', accountId: account.id });
  await assert.rejects(
    () => learning.updateInstance(instance.id, { state: 'completed' }, { accountId: account.id }),
    (error) => error.code === 'INVALID_TRANSITION',
  );
  const cancelled = await learning.updateInstance(instance.id, { state: 'cancelled' }, { accountId: account.id });
  assert.equal(cancelled.state, 'cancelled');
  await assert.rejects(
    () => learning.completeInstance(instance.id, { accountId: account.id, method: 'self-report' }),
    (error) => error.code === 'INVALID_TRANSITION',
  );
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'community-workshop', accountId: account.id }),
    (error) => error.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'vitruvian-field-visit', accountId: account.id }),
    (error) => error.code === 'FORBIDDEN',
  );
});

test('organizing needs an educator-organizer; admin and reviewer cannot be self-granted', async () => {
  const { demo, learning, account } = await signedInLocal();
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'Breath', accountId: account.id, organizerId: account.id }),
    (error) => error.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => learning.saveProfile(account.id, { roles: ['admin'] }),
    (error) => error.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => learning.saveProfile(account.id, { roles: ['reviewer'] }),
    (error) => error.code === 'FORBIDDEN',
  );
  const organizer = await newAccount(demo, 'org@example.com');
  await learning.saveProfile(organizer.id, { accountType: 'educator-organizer', roles: ['facilitator'] });
  const organized = await learning.createInstance({
    definitionId: 'listening-exchange',
    accountId: organizer.id,
    organizerId: organizer.id,
  });
  assert.equal(organized.organizerId, organizer.id);
  const organizing = await learning.listInstances({ accountId: organizer.id, organizing: true });
  assert.equal(organizing.length, 1);
});

test('required acknowledgements are enforced by the store', async () => {
  const gated = {
    ...LEARNING_DEFINITION_BY_ID.Breath,
    id: 'gated-ack',
    requirements: [{ kind: 'requirement', text: 'Agree first.', key: 'agree' }],
  };
  const demo = createDemoStore({ factory: new IDBFactory() });
  const learning = createLearningStore({ store: demo, definitions: [gated] });
  const { account } = await demo.signIn('gated@example.com', '482913');

  await assert.rejects(
    () => learning.createInstance({ definitionId: 'gated-ack', accountId: account.id }),
    (error) => error.code === 'ACKNOWLEDGEMENT_REQUIRED',
  );
  const instance = await learning.createInstance({
    definitionId: 'gated-ack',
    accountId: account.id,
    acknowledgedRequirements: ['agree'],
  });
  assert.ok(instance.id);
});

/* -------------------------------------------------------- guest behavior --- */

test('joining collects enforced requirements without treating recommendations as gates', async () => {
  const { demo, account: organizer } = await signedInLocal();
  const definition = { ...LEARNING_DEFINITION_BY_ID.Breath, requirements: [{ kind: 'requirement', key: 'agree', text: 'Agree.' }, { kind: 'recommendation', key: 'optional', text: 'Optional.' }] };
  const learning = createLearningStore({ store: demo, definitions: [definition] });
  await learning.saveProfile(organizer.id, { roles: ['organizer'] });
  const instance = await learning.createInstance({ definitionId: definition.id, accountId: organizer.id, organizerId: organizer.id, acknowledgedRequirements: ['agree'] });
  const participant = await newAccount(demo, 'ack-join@example.com');
  await assert.rejects(() => learning.joinInstance(instance.id, { accountId: participant.id }), e => e.code === 'ACKNOWLEDGEMENT_REQUIRED');
  await learning.joinInstance(instance.id, { accountId: participant.id, acknowledgedRequirements: ['agree'] });
});

test('guest learning is stored locally, disclosed, and cannot upload evidence', async () => {
  const storage = memoryStorage();
  const learning = createLearningStore({ store: null, definitions: LEARNING_DEFINITIONS, storage });
  assert.match(learning.guestDisclosure, /local storage/i);

  const instance = await learning.createInstance({ definitionId: 'Breath' });
  assert.equal(instance.state, 'planned');
  assert.match(instance.ownerId, /^learning-guest/);
  assert.equal((await learning.listInstances({})).length, 1);

  const done = await learning.completeInstance(instance.id, { method: 'self-report', reflection: 'x' });
  assert.equal(done.status, 'completed');
  assert.equal((await learning.listParticipations({})).length, 1);

  const project = await learning.createInstance({ definitionId: 'community-observation-project' });
  await assert.rejects(
    () => learning.completeInstance(project.id, { method: 'evidence', submissionId: 's1' }),
    (error) => error.code === 'FORBIDDEN',
  );
  assert.ok(storage.getItem(GUEST_STORAGE_KEY));
});

test('importing guest records into an account is explicit and idempotent', async () => {
  const storage = memoryStorage();
  const guest = createLearningStore({ store: null, definitions: LEARNING_DEFINITIONS, storage });
  const instance = await guest.createInstance({ definitionId: 'Breath' });
  await guest.completeInstance(instance.id, { method: 'self-report', reflection: 'guest work' });

  const demo = createDemoStore({ factory: new IDBFactory() });
  const learning = createLearningStore({ store: demo, definitions: LEARNING_DEFINITIONS, storage });
  const { account } = await demo.signIn('ada@example.com', '482913');

  const counts = await learning.importGuest(account.id);
  assert.deepEqual(counts, { instances: 1, participants: 1, participations: 1 });
  const imported = await learning.listInstances({ accountId: account.id });
  assert.equal(imported.length, 1);
  assert.equal(imported[0].ownerId, account.id);
  assert.equal((await learning.listParticipations({ accountId: account.id })).length, 1);
  assert.equal((await learning.listInstances({})).length, 0, 'guest records are gone');

  const again = await learning.importGuest(account.id);
  assert.deepEqual(again, { instances: 0, participants: 0, participations: 0 });

  // A second account on the same browser sees none of the first account's work.
  const other = await newAccount(demo, 'other@example.com');
  assert.equal((await learning.listInstances({ accountId: other.id })).length, 0);
});

/* --------------------------------------------------------------- upgrade --- */

test('the demo reset clears learning records along with the rest', async () => {
  const { demo, learning, account } = await signedInLocal();
  await learning.createInstance({ definitionId: 'Breath', accountId: account.id });
  assert.equal((await learning.listInstances({ accountId: account.id })).length, 1);
  await demo.resetAll();
  assert.equal((await learning.listInstances({ accountId: account.id })).length, 0);
});

test('an older database upgrades in place and gains the learning stores', async () => {
  const factory = new IDBFactory();
  await new Promise((resolve, reject) => {
    const request = factory.open(DEMO_DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('accounts', { keyPath: 'id' }).createIndex('email', 'email', { unique: true });
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  });

  const demo = createDemoStore({ factory });
  const learning = createLearningStore({ store: demo, definitions: LEARNING_DEFINITIONS });
  const { account } = await demo.signIn('ada@example.com', '482913');
  const instance = await learning.createInstance({ definitionId: 'Breath', accountId: account.id });
  assert.ok(instance.id);
  assert.equal((await learning.listInstances({ accountId: account.id })).length, 1);
});

/* ---------------------------------------------------------------- remote --- */

function stubRemote() {
  const calls = [];
  const client = {
    async rpc(fn, args) {
      calls.push({ fn, args });
      if (fn === 'learning_create_instance') {
        return [{
          id: 'remote-1',
          definition_id: args.p_definition_id,
          title: args.p_title,
          state: args.p_state,
          owner: 'acct-1',
          organizer: args.p_organizer,
          participant_ids: ['acct-1'],
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        }];
      }
      if (fn === 'learning_get_instance') {
        return [{
          id: args.p_instance_id,
          definition_id: 'Breath',
          title: 'Breath',
          state: 'planned',
          owner: 'acct-1',
          organizer: null,
          participant_ids: ['acct-1'],
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        }];
      }
      if (fn === 'learning_complete_instance') {
        return [{
          id: 'part-1',
          instance_id: args.p_instance_id,
          definition_id: 'Breath',
          account_id: 'acct-1',
          method: args.p_method,
          status: args.p_method === 'evidence' ? 'pending' : 'completed',
          reflection: args.p_reflection,
          submission_id: args.p_submission_id,
          created_at: '2026-12-01T00:00:00.000Z',
        }];
      }
      return [];
    },
    async select() { return []; },
  };
  return { client, calls };
}

test('evidence API delegates only after remote authorization; link plus files still uploads', async () => {
  const { client, calls } = stubRemote();
  const originalRpc = client.rpc;
  let allowed = true;
  let reference = 'uploaded';
  client.rpc = async (fn, args) => {
    if (fn === 'learning_get_evidence_reference') {
      calls.push({ fn, args });
      if (!allowed) throw new LearningError('Forbidden', 'FORBIDDEN');
      return { submission_id: reference };
    }
    return originalRpc(fn, args);
  };
  const files = [{ name: 'notes.txt', type: 'text/plain', size: 3, bytes: new Uint8Array([1, 2, 3]).buffer }];
  let uploads = 0;
  let reads = 0;
  const learning = createLearningStore({ definitions: LEARNING_DEFINITIONS.map(d => d.id === 'Breath' ? { ...d, completionMethods: ['self-report', 'evidence'] } : d), store: {
    remote: true, client,
    async createSubmission(input) { uploads++; assert.deepEqual(input.evidence, files); return { id: 'uploaded' }; },
    async listEvidence(id) { reads++; assert.equal(id, 'uploaded'); return files; },
  } });
  const completed = await learning.completeInstance('remote-1', { accountId: 'acct-1', method: 'evidence', artifactUrl: 'https://example.test/link', evidence: files });
  assert.equal(uploads, 1);
  assert.equal(completed.submissionId, 'uploaded');
  assert.equal(calls.find(c => c.fn === 'learning_complete_instance').args.p_artifact_url, 'https://example.test/link');
  assert.equal(reads, 0, 'completion never downloads files');
  assert.deepEqual(await learning.listEvidenceForParticipation('part-1', { accountId: 'acct-1' }), files);
  assert.deepEqual(calls.at(-1), { fn: 'learning_get_evidence_reference', args: { p_participation_id: 'part-1' } });
  reference = null;
  assert.deepEqual(await learning.listEvidenceForParticipation('part-1', { accountId: 'acct-1' }), []);
  allowed = false;
  await assert.rejects(() => learning.listEvidenceForParticipation('part-1', { accountId: 'forged' }), e => e.code === 'FORBIDDEN');
  await assert.rejects(() => learning.listEvidenceForParticipation('part-1'), e => e.code === 'FORBIDDEN');
  assert.equal(reads, 1);
});

test('local evidence reads admit only owner, linked organizer or reviewer, never unrelated legacy files', async () => {
  const { demo, learning, account: organizer } = await signedInLocal();
  await learning.saveProfile(organizer.id, { roles: ['organizer'] });
  const instance = await learning.createInstance({ definitionId: 'community-observation-project', accountId: organizer.id, organizerId: organizer.id });
  const participant = await newAccount(demo, 'evidence-owner@example.test');
  await learning.joinInstance(instance.id, { accountId: participant.id });
  const file = { name: 'notes.txt', type: 'text/plain', size: 3, bytes: new Uint8Array([1, 2, 3]).buffer };
  const legacy = await demo.createSubmission({ accountId: participant.id, noteId: instance.definitionId, noteTitle: instance.title, evidence: [{ ...file, name: 'legacy.txt' }] });
  const completion = await learning.completeInstance(instance.id, { accountId: participant.id, method: 'evidence', artifactUrl: 'https://example.test/link', evidence: [file] });
  assert.ok(completion.submissionId);
  assert.notEqual(completion.submissionId, legacy.submission?.id ?? legacy.id);
  for (const accountId of [participant.id, organizer.id]) {
    const records = await learning.listEvidenceForParticipation(completion.id, { accountId });
    assert.deepEqual(records.map(r => r.name), ['notes.txt']);
    assert.deepEqual(new Uint8Array(records[0].bytes), new Uint8Array([1, 2, 3]));
  }
  const outsider = await newAccount(demo, 'unrelated@example.test');
  await learning.joinInstance(instance.id, { accountId: outsider.id });
  await assert.rejects(() => learning.listEvidenceForParticipation(completion.id, { accountId: outsider.id }), e => e.code === 'FORBIDDEN');
  await learning.saveProfile(outsider.id, { roles: ['organizer'] });
  await learning.createInstance({ definitionId: instance.definitionId, accountId: outsider.id, organizerId: outsider.id });
  await assert.rejects(() => learning.listEvidenceForParticipation(completion.id, { accountId: outsider.id }), e => e.code === 'FORBIDDEN');
  await assert.rejects(() => learning.listEvidenceForParticipation(legacy.submission?.id ?? legacy.id, { accountId: organizer.id }), e => e.code === 'FORBIDDEN');
  const reviewerStore = { ...demo, listAccounts: async () => [{ id: 'reviewer', role: 'reviewer' }] };
  const reviewed = createLearningStore({ store: reviewerStore, definitions: LEARNING_DEFINITIONS });
  assert.equal((await reviewed.listEvidenceForParticipation(completion.id, { accountId: 'reviewer' })).length, 1);
  await assert.rejects(() => learning.listEvidenceForParticipation(completion.id), e => e.code === 'FORBIDDEN');

  // Existing submission size validation still runs with a URL present.
  for (const invalid of [{ ...file, size: 0 }, { ...file, size: 26214401 }]) {
    const next = await learning.createInstance({ definitionId: instance.definitionId, accountId: participant.id });
    await assert.rejects(() => learning.completeInstance(next.id, { accountId: participant.id, method: 'evidence', artifactUrl: 'https://example.test/link', evidence: [invalid] }));
    assert.deepEqual(await learning.listParticipations({ accountId: participant.id, instanceId: next.id }), []);
  }
});

test('guests cannot save organizing roles; coordination does not imply an organizer gate', async () => {
  const storage = memoryStorage();
  const definition = { ...LEARNING_DEFINITION_BY_ID.Breath, coordination: 'organized' };
  const learning = createLearningStore({ storage, definitions: [definition] });
  for (const role of ['organizer', 'educator', 'facilitator']) {
    await assert.rejects(() => learning.saveProfile(null, { roles: [role] }), e => e.code === 'FORBIDDEN');
  }
  assert.deepEqual((await learning.getProfile()).roles, []);
  assert.equal((await learning.createInstance({ definitionId: definition.id })).organizerId, null);
  const restricted = createLearningStore({ storage, definitions: [{ ...definition, access: 'restricted' }] });
  await assert.rejects(() => restricted.createInstance({ definitionId: definition.id }), e => e.code === 'FORBIDDEN');
});

test('the remote path calls the documented RPCs', async () => {
  const { client, calls } = stubRemote();
  const learning = createLearningStore({
    store: { mode: 'supabase', remote: true, client },
    definitions: LEARNING_DEFINITIONS,
  });
  const instance = await learning.createInstance({ definitionId: 'Breath', accountId: 'acct-1' });
  assert.equal(instance.id, 'remote-1');
  assert.equal(instance.ownerId, 'acct-1');
  assert.deepEqual(instance.participantIds, ['acct-1']);
  assert.equal(calls[0].fn, 'learning_create_instance');
  assert.deepEqual(calls[0].args.p_acknowledged_requirements, []);

  const participation = await learning.completeInstance(instance.id, {
    accountId: 'acct-1',
    method: 'self-report',
    reflection: 'remote work',
  });
  assert.equal(participation.id, 'part-1');
  assert.equal(participation.status, 'completed');
  const completeCall = calls.find((call) => call.fn === 'learning_complete_instance');
  assert.equal(completeCall.args.p_reflection, 'remote work');
  assert.equal(completeCall.args.p_submission_id, null);
});

test('a missing learning migration is surfaced, never faked', async () => {
  const missing = {
    mode: 'supabase',
    remote: true,
    client: {
      async rpc() {
        const error = new Error('Could not find the function public.learning_create_instance');
        error.status = 404;
        throw error;
      },
      async select() { return []; },
    },
  };
  const learning = createLearningStore({ store: missing, definitions: LEARNING_DEFINITIONS });
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'Breath', accountId: 'acct-1' }),
    (error) => error instanceof LearningError && error.code === 'MIGRATION_MISSING',
  );
});

test('invitation previews reveal no private notes or roster; participants see only their own work', async () => {
  const { demo, learning, account: organizer } = await signedInLocal();
  await learning.saveProfile(organizer.id, { roles: ['facilitator'] });
  const instance = await learning.createInstance({ definitionId: 'listening-exchange', accountId: organizer.id, organizerId: organizer.id, notes: 'private' });
  const a = await newAccount(demo, 'preview-a@example.com');
  const b = await newAccount(demo, 'preview-b@example.com');
  assert.equal(await learning.getInstance(instance.id, { accountId: a.id }), null);
  const preview = await learning.getJoinPreview(instance.id, { accountId: a.id });
  assert.deepEqual(Object.keys(preview).sort(), ['definitionId', 'id', 'plannedAt', 'state', 'title']);
  await assert.rejects(() => learning.completeInstance(instance.id, { accountId: a.id, method: 'self-report' }), e => e.code === 'FORBIDDEN');
  await learning.joinInstance(instance.id, { accountId: a.id });
  await learning.joinInstance(instance.id, { accountId: b.id });
  await learning.completeInstance(instance.id, { accountId: a.id, method: 'self-report', reflection: 'a private reflection' });
  assert.deepEqual(await learning.listParticipations({ accountId: b.id, instanceId: instance.id }), []);
  assert.deepEqual((await learning.getInstance(instance.id, { accountId: b.id })).participantIds, [b.id]);
  await assert.rejects(() => learning.updateInstance(instance.id, { state: 'active' }, { accountId: b.id }), e => e.code === 'FORBIDDEN');
});

test('duplicate concurrent completions are rejected and guest artifact links need no upload', async () => {
  const storage = memoryStorage();
  const learning = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage });
  const instance = await learning.createInstance({ definitionId: 'listening-exchange' });
  const results = await Promise.allSettled([1, 2].map(() => learning.completeInstance(instance.id, { method: 'evidence', artifactUrl: 'https://example.com/evidence' })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'fulfilled').value.status, 'pending');
  assert.equal((await learning.listParticipations()).length, 1);
});

test('organizer completion is pending and cannot be self-verified', async () => {
  const { demo, account } = await signedInLocal();
  const definition = { ...LEARNING_DEFINITION_BY_ID.Breath, completionMethods: ['organizer'] };
  const learning = createLearningStore({ store: demo, definitions: [definition] });
  const instance = await learning.createInstance({ definitionId: definition.id, accountId: account.id });
  const participation = await learning.completeInstance(instance.id, { accountId: account.id, method: 'organizer' });
  assert.equal(participation.status, 'pending');
  assert.deepEqual(await learning.credentialsFor(account.id), []);
  await assert.rejects(() => learning.verifyParticipation(participation.id, { accountId: account.id, status: 'verified' }), e => e.code === 'FORBIDDEN');
});

test('guest import strips forged verification, refuses organizer authority and preserves retry identity', async () => {
  const storage = memoryStorage();
  const guest = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage });
  const instance = await guest.createInstance({ definitionId: 'listening-exchange' });
  const participation = await guest.completeInstance(instance.id, { method: 'evidence', artifactUrl: 'https://example.com/evidence' });
  const blob = JSON.parse(storage.getItem(GUEST_STORAGE_KEY));
  blob.participations[participation.id].status = 'verified';
  blob.participations[participation.id].verifiedBy = 'forged-reviewer';
  storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(blob));
  assert.deepEqual(await guest.credentialsFor(null), []);
  const { demo, account } = await signedInLocal();
  const learning = createLearningStore({ store: demo, definitions: LEARNING_DEFINITIONS, storage });
  await learning.importGuest(account.id);
  let imported = await learning.listParticipations({ accountId: account.id });
  assert.equal(imported[0].status, 'pending');
  // Simulate success followed by failure to clear browser storage.
  storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(blob));
  await learning.importGuest(account.id);
  imported = await learning.listParticipations({ accountId: account.id });
  assert.equal(imported.length, 1);
  assert.equal((await learning.listInstances({ accountId: account.id })).length, 1);
  blob.instances[instance.id].organizerId = account.id;
  storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(blob));
  await assert.rejects(() => learning.importGuest(account.id), e => e.code === 'FORBIDDEN');
  assert.ok(JSON.parse(storage.getItem(GUEST_STORAGE_KEY)).instances[instance.id]);
});

test('remote guest timeout leaves stable source IDs and sanitized payload for retry', async () => {
  const storage = memoryStorage();
  const guest = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage });
  const instance = await guest.createInstance({ definitionId: 'Breath' });
  await guest.completeInstance(instance.id, { method: 'self-report' });
  const payloads = [];
  const client = { async rpc(fn, args) { payloads.push(args.p_payload); if (payloads.length === 1) throw new Error('timeout after commit'); return { instances: 1, participants: 1, participations: 1 }; } };
  const learning = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage, store: { remote: true, client } });
  await assert.rejects(() => learning.importGuest('account'), /timeout/);
  await learning.importGuest('account');
  assert.deepEqual(payloads[0], payloads[1]);
  assert.equal(payloads[0].instances[0].id, instance.id);
  assert.equal((await learning.listInstances()).length, 0);
});

test('all seven remote mutation boundaries explicitly carry the initiating account', async () => {
  const storage = memoryStorage();
  const { client } = stubRemote();
  const readRpc = client.rpc;
  const seen = [];
  const mutations = new Set(['learning_save_profile', 'learning_create_instance', 'learning_update_instance',
    'learning_join_instance', 'learning_complete_instance', 'learning_verify_participation', 'learning_import_guest']);
  client.rpc = async (fn, args) => {
    if (!mutations.has(fn)) return readRpc(fn, args);
    assert.equal(args.p_expected_account_id, 'acct-1');
    seen.push(fn);
    throw new LearningError('Boundary rejected', '42501');
  };
  const learning = createLearningStore({ store: { client }, definitions: LEARNING_DEFINITIONS, storage });
  await learning.createInstance({ definitionId: 'Breath' });
  const attempts = [
    () => learning.saveProfile('acct-1'),
    () => learning.createInstance({ definitionId: 'Breath', accountId: 'acct-1' }),
    () => learning.updateInstance('remote-1', { notes: 'A notes' }, { accountId: 'acct-1' }),
    () => learning.joinInstance('remote-1', { accountId: 'acct-1' }),
    () => learning.completeInstance('remote-1', { accountId: 'acct-1', method: 'self-report' }),
    () => learning.verifyParticipation('part-1', { accountId: 'acct-1', status: 'verified' }),
    () => learning.importGuest('acct-1'),
  ];
  for (const attempt of attempts) await assert.rejects(attempt, e => e.code === '42501');
  assert.deepEqual(new Set(seen), mutations);
});

test('cooperating imports into different accounts serialize and re-read guest storage', async () => {
  const storage = memoryStorage();
  const guest = createLearningStore({ storage, definitions: LEARNING_DEFINITIONS });
  await guest.createInstance({ definitionId: 'Breath' });
  const entered = deferred(), release = deferred();
  const accounts = [];
  const client = { async rpc(fn, args) {
    accounts.push(args.p_expected_account_id); entered.resolve(); await release.promise;
    return { instances: 1, participants: 1, participations: 0 };
  } };
  const a = createLearningStore({ store: { client }, storage, definitions: LEARNING_DEFINITIONS });
  const b = createLearningStore({ store: { client }, storage, definitions: LEARNING_DEFINITIONS });
  const first = a.importGuest('A');
  await entered.promise;
  const second = b.importGuest('B');
  await Promise.resolve();
  assert.deepEqual(accounts, ['A']);
  release.resolve();
  await first;
  assert.deepEqual(await second, { instances: 0, participants: 0, participations: 0 });
  assert.deepEqual(accounts, ['A']);
});

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

for (const change of ['new-instance', 'new-completion', 'edited-notes', 'edited-reflection']) {
  test(`paused guest import preserves orphan-free concurrent ${change}`, async () => {
    const storage = memoryStorage();
    const guest = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage });
    const instance = await guest.createInstance({ definitionId: 'Breath' });
    await guest.saveProfile(null, { accountType: 'learner' });
    if (change === 'edited-reflection') await guest.completeInstance(instance.id, { method: 'self-report', reflection: 'original' });
    const { demo, account } = await signedInLocal();
    const entered = deferred(), release = deferred();
    const learning = createLearningStore({ definitions: LEARNING_DEFINITIONS, storage, store: { learning: {
      ...demo.learning,
      async writeAll(entries) { await demo.learning.writeAll(entries); entered.resolve(); await release.promise; },
    } } });
    const pending = learning.importGuest(account.id);
    await entered.promise;
    let added;
    if (change === 'new-instance') added = await guest.createInstance({ definitionId: 'Breath', notes: 'new tab' });
    if (change === 'new-completion') await guest.completeInstance(instance.id, { method: 'self-report', reflection: 'new completion' });
    if (change === 'edited-notes') await guest.updateInstance(instance.id, { notes: 'new notes' });
    if (change === 'edited-reflection') {
      const blob = JSON.parse(storage.getItem(GUEST_STORAGE_KEY));
      Object.values(blob.participations)[0].reflection = 'new reflection';
      storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(blob));
    }
    release.resolve();
    await pending;
    const blob = JSON.parse(storage.getItem(GUEST_STORAGE_KEY));
    const retained = added ?? instance;
    assert.ok(blob.instances[retained.id]);
    assert.ok(blob.participants[`${retained.id}:${blob.guestId}`]);
    assert.ok(blob.profiles[blob.guestId]);
    for (const row of Object.values(blob.participations)) assert.ok(blob.instances[row.instanceId]);
    if (change.startsWith('edited-')) {
      await assert.rejects(learning.importGuest(account.id), e => e.code === 'IMPORT_CONFLICT');
      assert.deepEqual(JSON.parse(storage.getItem(GUEST_STORAGE_KEY)), blob);
    } else {
      await learning.importGuest(account.id);
      assert.equal((await guest.listInstances()).length, 0);
      const records = await learning.listParticipations({ accountId: account.id });
      assert.equal(records.length, change === 'new-completion' ? 1 : 0);
    }
  });
}

test('guest cleanup retry refuses changed account work without deleting guest originals', async () => {
  const storage = memoryStorage();
  const { demo, account } = await signedInLocal();
  const learning = createLearningStore({ store: demo, definitions: LEARNING_DEFINITIONS, storage });
  await learning.createInstance({ definitionId: 'Breath', notes: 'original' });
  const snapshot = storage.getItem(GUEST_STORAGE_KEY);
  await learning.importGuest(account.id);
  storage.setItem(GUEST_STORAGE_KEY, snapshot);
  const [imported] = await learning.listInstances({ accountId: account.id });
  await learning.updateInstance(imported.id, { notes: 'account edit' }, { accountId: account.id });
  await assert.rejects(learning.importGuest(account.id), e => e.code === 'IMPORT_CONFLICT');
  assert.equal(storage.getItem(GUEST_STORAGE_KEY), snapshot);
  assert.equal((await learning.getInstance(imported.id, { accountId: account.id })).notes, 'account edit');
});

test('historical instances and credentials survive removed/withdrawn definitions and methods', async () => {
  const { demo, learning, account } = await signedInLocal();
  const first = await learning.createInstance({ definitionId: 'Breath', accountId: account.id, title: 'Stored title' });
  await learning.completeInstance(first.id, { accountId: account.id, method: 'self-report' });
  await learning.createInstance({ definitionId: 'listening-exchange', accountId: account.id });
  const credentials = await learning.credentialsFor(account.id);
  for (const definitions of [[], LEARNING_DEFINITIONS.map(d => ({ ...d, availability: 'example', completionMethods: ['organizer'] }))]) {
    const history = createLearningStore({ store: demo, definitions });
    assert.equal((await history.listInstances({ accountId: account.id })).length, 2);
    assert.equal((await history.getInstance(first.id, { accountId: account.id })).title, 'Stored title');
    assert.deepEqual(await history.credentialsFor(account.id), credentials);
    await assert.rejects(history.createInstance({ definitionId: 'Breath', accountId: account.id }));
    await assert.rejects(history.completeInstance(first.id, { accountId: account.id, method: 'self-report' }));
  }
});

test('an unavailable store refuses account work instead of pretending', async () => {
  const unavailable = { mode: 'unavailable', remote: true };
  const learning = createLearningStore({ store: unavailable, definitions: LEARNING_DEFINITIONS });
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'Breath', accountId: 'acct-1' }),
    (error) => error.code === 'UNAVAILABLE',
  );
});
