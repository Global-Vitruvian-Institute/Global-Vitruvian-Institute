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
import { LEARNING_DEFINITIONS, LEARNING_DEFINITION_BY_ID, LearningError } from '../reader/public/learning-model.js';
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
  const { learning, account } = await signedInLocal();
  await learning.saveProfile(account.id, { accountType: 'educator-organizer', roles: ['educator'] });
  const instance = await learning.createInstance({
    definitionId: 'community-observation-project',
    accountId: account.id,
    organizerId: account.id,
    state: 'active',
  });

  const pending = await learning.completeInstance(instance.id, {
    accountId: account.id,
    method: 'evidence',
    submissionId: 'submission-1',
    reflection: 'Notes attached.',
  });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.submissionId, 'submission-1');
  assert.equal((await learning.credentialsFor(account.id)).length, 0);

  const verified = await learning.verifyParticipation(pending.id, {
    accountId: account.id,
    status: 'verified',
  });
  assert.equal(verified.status, 'verified');
  assert.equal((await learning.credentialsFor(account.id)).length, 1);

  const changes = await learning.completeInstance(instance.id, {
    accountId: account.id,
    method: 'evidence',
    submissionId: 'submission-2',
  });
  await assert.rejects(
    () => learning.verifyParticipation(changes.id, { accountId: account.id, status: 'changes_requested' }),
    (error) => error.code === 'VALIDATION',
  );
  const decided = await learning.verifyParticipation(changes.id, {
    accountId: account.id,
    status: 'changes_requested',
    feedback: 'Add a date.',
  });
  assert.equal(decided.status, 'changes_requested');
  assert.equal(decided.feedback, 'Add a date.');
  await assert.rejects(
    () => learning.verifyParticipation(decided.id, { accountId: account.id, status: 'verified' }),
    (error) => error.code === 'INVALID_TRANSITION',
  );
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
  await assert.rejects(
    () => fragile.completeInstance(instance.id, { accountId: account.id, method: 'evidence', evidence: [file] }),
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

  // The organizer sees both participants; a stranger sees nothing.
  const stranger = await newAccount(demo, 'c@example.com');
  assert.equal(await learning.getInstance(instance.id, { accountId: stranger.id }), null);
  const forOrganizer = await learning.listParticipations({ accountId: organizer.id, instanceId: instance.id });
  assert.equal(forOrganizer.length, 1);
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

test('an unavailable store refuses account work instead of pretending', async () => {
  const unavailable = { mode: 'unavailable', remote: true };
  const learning = createLearningStore({ store: unavailable, definitions: LEARNING_DEFINITIONS });
  await assert.rejects(
    () => learning.createInstance({ definitionId: 'Breath', accountId: 'acct-1' }),
    (error) => error.code === 'UNAVAILABLE',
  );
});
