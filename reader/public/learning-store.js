/**
 * learning-store.js — persistence for the learning platform.
 *
 * One store, three places to keep records, chosen without the caller having to
 * care:
 *
 * - a signed-out guest: `localStorage`, disclosed plainly, and never a place
 *   for uploaded evidence;
 * - a signed-in reader of the local demo: the same IndexedDB database the
 *   participation demo uses, through the `learning` adapter on that store;
 * - a signed-in reader of a Supabase deployment: the REST/RPC client, with RLS
 *   and the migration's functions doing the real enforcement.
 *
 * The store never invents a cloud success. If the learning migration has not
 * been applied, the remote calls surface a `MIGRATION_MISSING` error instead of
 * pretending to save. Guest records are isolated from every account until an
 * explicit, idempotent `importGuest(accountId)` moves them.
 */
import {
  LearningError,
  LEARNING_DEFINITIONS,
  assertStateTransition,
  checkInstanceStart,
  completionStatusFor,
  createDefinitionIndex,
  defaultLearningProfile,
  deriveCredentials,
  normalizeArtifactUrl,
  normalizeProfileInput,
  requireLearning,
} from './learning-model.js';

export { LearningError } from './learning-model.js';

export const GUEST_STORAGE_KEY = 'vitruvian.learning.guest';

export const GUEST_LEARNING_DISCLOSURE =
  'Guest learning is saved only in this browser’s local storage. No files are uploaded. '
  + 'It stays separate from every account until you sign in and import it.';

const GUEST_VERSION = 1;
const STORE_NAMES = Object.freeze([
  'learningProfiles', 'learningInstances', 'learningParticipants', 'learningParticipations',
]);

function encode(value) {
  return encodeURIComponent(String(value));
}

function pick(source, keys) {
  const out = {};
  for (const key of keys) if (source?.[key] !== undefined) out[key] = source[key];
  return out;
}

function safeStorage(scope) {
  try {
    return scope?.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A remote error that means the learning migration was never applied. */
function isMissingLearningSchema(error) {
  const status = error?.status;
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '');
  if (status === 404) return true;
  if (code === '42883' || code === '42P01' || code === 'PGRST202' || code === 'PGRST205') return true;
  return /could not find the function|schema cache|relation .* does not exist|function .* does not exist/i.test(message);
}

function migrationError(cause) {
  return new LearningError(
    'The learning platform is not installed on this server yet. Apply migration 20261201000006_learning_platform.sql, then try again.',
    'MIGRATION_MISSING',
    { cause },
  );
}

function instanceFromRow(row) {
  return {
    id: row.id,
    definitionId: row.definitionId ?? row.definition_id,
    title: row.title,
    state: row.state,
    ownerId: row.ownerId ?? row.owner ?? null,
    organizerId: row.organizerId ?? row.organizer ?? null,
    participantIds: [...(row.participantIds ?? row.participant_ids ?? [])],
    plannedAt: row.plannedAt ?? row.planned_at ?? null,
    notes: row.notes ?? '',
    createdAt: row.createdAt ?? row.created_at ?? null,
    updatedAt: row.updatedAt ?? row.updated_at ?? null,
  };
}

function participationFromRow(row) {
  return {
    id: row.id,
    instanceId: row.instanceId ?? row.instance_id,
    definitionId: row.definitionId ?? row.definition_id,
    accountId: row.accountId ?? row.account_id,
    method: row.method,
    status: row.status,
    reflection: row.reflection ?? '',
    artifactUrl: row.artifactUrl ?? row.artifact_url ?? null,
    submissionId: row.submissionId ?? row.submission_id ?? null,
    feedback: row.feedback ?? null,
    createdAt: row.createdAt ?? row.created_at ?? null,
    updatedAt: row.updatedAt ?? row.updated_at ?? null,
  };
}

function profileFromRow(row) {
  return {
    accountId: row.accountId ?? row.account_id ?? null,
    accountType: row.accountType ?? row.account_type ?? 'learner',
    roles: [...(row.roles ?? [])],
    qualifications: [...(row.qualifications ?? [])],
  };
}

/** Strip the derived field before it is written to a record store. */
function instanceToRecord(instance) {
  const { participantIds, ...record } = instance;
  return record;
}

export function createLearningStore({
  store = null,
  definitions = LEARNING_DEFINITIONS,
  storage = safeStorage(globalThis),
  now = () => new Date(),
  randomUUID = globalThis.crypto?.randomUUID,
} = {}) {
  const index = createDefinitionIndex(definitions);
  const local = store?.learning ?? null;
  const remote = store?.client ?? null;

  if (!local && !remote && store && store.remote !== true && store.mode !== 'unavailable') {
    throw new LearningError('The learning store needs a local or remote account store.', 'UNAVAILABLE');
  }

  function nowIso() {
    return now().toISOString();
  }

  function createId(prefix) {
    const suffix = typeof randomUUID === 'function'
      ? randomUUID.call(globalThis.crypto)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}:${suffix}`;
  }

  function definitionFor(id) {
    const definition = index.get(id);
    requireLearning(definition, 'That activity does not exist.', 'NOT_FOUND');
    return definition;
  }

  /** Account-scoped work needs a real account store; guest work does not. */
  function requireAccountPersistence() {
    if (!remote && !local) {
      throw new LearningError('The learning platform is unavailable in this deployment.', 'UNAVAILABLE');
    }
  }

  /* ---------------------------------------------------------- guest storage --- */

  function emptyGuest() {
    return { version: GUEST_VERSION, guestId: null, profiles: {}, instances: {}, participants: {}, participations: {} };
  }

  function readGuestBlob() {
    try {
      const raw = storage?.getItem?.(GUEST_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        return {
          ...emptyGuest(),
          ...parsed,
          profiles: parsed.profiles ?? {},
          instances: parsed.instances ?? {},
          participants: parsed.participants ?? {},
          participations: parsed.participations ?? {},
        };
      }
    } catch {
      /* unreadable guest data is treated as absent, not fatal */
    }
    return emptyGuest();
  }

  function writeGuestBlob(blob) {
    if (!storage || typeof storage.setItem !== 'function') {
      throw new LearningError('This browser refused local storage, so guest learning cannot be saved.', 'STORAGE_UNAVAILABLE');
    }
    try {
      storage.setItem(GUEST_STORAGE_KEY, JSON.stringify(blob));
    } catch {
      throw new LearningError('Guest learning could not be saved in this browser.', 'STORAGE_UNAVAILABLE');
    }
  }

  function ensureGuestId() {
    const blob = readGuestBlob();
    if (blob.guestId) return blob.guestId;
    const id = createId('learning-guest');
    blob.guestId = id;
    writeGuestBlob(blob);
    return id;
  }

  /** `null` account means guest; otherwise the account id is the scope. */
  function scopeFor(accountId) {
    if (accountId) return { guest: false, id: accountId };
    return { guest: true, id: ensureGuestId() };
  }

  function guestParticipantIds(instanceId) {
    const blob = readGuestBlob();
    return Object.values(blob.participants)
      .filter((participant) => participant.instanceId === instanceId)
      .map((participant) => participant.accountId);
  }

  function guestProfile() {
    const blob = readGuestBlob();
    const id = blob.guestId ?? null;
    const stored = id ? blob.profiles[id] : null;
    return { ...defaultLearningProfile(id), ...(stored ?? {}) };
  }

  /* -------------------------------------------------------- remote helpers --- */

  async function callRpc(fn, args) {
    if (!remote) throw new LearningError('This store has no remote client.', 'UNAVAILABLE');
    try {
      return await remote.rpc(fn, args);
    } catch (error) {
      if (isMissingLearningSchema(error)) throw migrationError(error);
      throw error;
    }
  }

  async function callSelect(table, query) {
    if (!remote) throw new LearningError('This store has no remote client.', 'UNAVAILABLE');
    try {
      return await remote.select(table, query);
    } catch (error) {
      if (isMissingLearningSchema(error)) throw migrationError(error);
      throw error;
    }
  }

  function single(payload) {
    return Array.isArray(payload) ? payload[0] : payload;
  }

  /* ------------------------------------------------------- record loading --- */

  async function participantIdsFor(instanceId) {
    if (remote) {
      const instance = await getInstanceUnscoped(instanceId);
      return instance?.participantIds ?? [];
    }
    if (!local) return [];
    const rows = await local.readAll('learningParticipants', { index: 'instanceId', query: instanceId });
    return rows.map((row) => row.accountId);
  }

  async function getInstanceUnscoped(id) {
    const guest = readGuestBlob().instances[id];
    if (guest) return { ...guest, participantIds: guestParticipantIds(id) };
    if (remote) {
      const payload = await callRpc('learning_get_instance', { p_instance_id: id });
      const row = single(payload);
      return row?.id ? instanceFromRow(row) : null;
    }
    if (!local) return null;
    const row = await local.readOne('learningInstances', id);
    if (!row) return null;
    const instance = instanceFromRow(row);
    instance.participantIds = await participantIdsFor(id);
    return instance;
  }

  async function persistParticipation(scope, record) {
    if (scope.guest) {
      const blob = readGuestBlob();
      blob.participations[record.id] = record;
      writeGuestBlob(blob);
      return record;
    }
    await local.write('learningParticipations', record);
    return record;
  }

  async function removeParticipation(scope, id) {
    if (scope.guest) {
      const blob = readGuestBlob();
      delete blob.participations[id];
      writeGuestBlob(blob);
      return;
    }
    await local.remove('learningParticipations', id);
  }

  async function addParticipant(scope, instanceId) {
    const record = {
      key: `${instanceId}:${scope.id}`,
      instanceId,
      accountId: scope.id,
      joinedAt: nowIso(),
    };
    if (scope.guest) {
      const blob = readGuestBlob();
      blob.participants[record.key] = record;
      writeGuestBlob(blob);
      return record;
    }
    await local.write('learningParticipants', record);
    return record;
  }

  /* ------------------------------------------------------------- profile --- */

  async function getProfile(accountId) {
    if (!accountId) return guestProfile();
    requireAccountPersistence();
    if (remote) {
      const rows = await callSelect('learning_profiles', `select=*&account_id=eq.${encode(accountId)}`);
      const row = single(rows);
      return row ? profileFromRow(row) : defaultLearningProfile(accountId);
    }
    if (!local) return defaultLearningProfile(accountId);
    const row = await local.readOne('learningProfiles', accountId);
    return row ? profileFromRow(row) : defaultLearningProfile(accountId);
  }

  async function saveProfile(accountId, input = {}) {
    if (!accountId) {
      const guestId = ensureGuestId();
      const blob = readGuestBlob();
      const current = { ...defaultLearningProfile(guestId), ...(blob.profiles[guestId] ?? {}) };
      const next = normalizeProfileInput(input, current);
      requireLearning(next.accountType === 'learner', 'Sign in to organize or facilitate.', 'FORBIDDEN');
      blob.profiles[guestId] = next;
      writeGuestBlob(blob);
      return next;
    }
    requireAccountPersistence();
    const current = await getProfile(accountId);
    const next = normalizeProfileInput(input, current);

    if (remote) {
      const payload = await callRpc('learning_save_profile', {
        p_account_type: next.accountType,
        p_roles: next.roles,
      });
      const row = single(payload);
      return row ? profileFromRow(row) : next;
    }
    const record = { ...next, updatedAt: nowIso() };
    await local.write('learningProfiles', record);
    return next;
  }

  /* ----------------------------------------------------------- instances --- */

  async function listInstances({ accountId = null, organizing = false } = {}) {
    const scope = scopeFor(accountId);
    if (scope.guest) {
      const blob = readGuestBlob();
      return Object.values(blob.instances)
        .filter((instance) => instance.ownerId === scope.id)
        .map((instance) => ({ ...instance, participantIds: guestParticipantIds(instance.id) }));
    }
    requireAccountPersistence();
    if (remote) {
      const payload = await callRpc('learning_list_instances', { p_organizing: Boolean(organizing) });
      return (payload ?? []).map(instanceFromRow);
    }
    const rows = await local.readAll('learningInstances');
    const instances = await Promise.all(rows.map(async (row) => {
      const instance = instanceFromRow(row);
      instance.participantIds = await participantIdsFor(instance.id);
      return instance;
    }));
    return instances.filter((instance) => {
      if (organizing) return instance.organizerId === scope.id;
      return instance.ownerId === scope.id
        || instance.organizerId === scope.id
        || instance.participantIds.includes(scope.id);
    });
  }

  async function getInstance(id, { accountId = null } = {}) {
    const scope = scopeFor(accountId);
    if (!scope.guest) requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    if (!instance) return null;
    if (scope.guest) return instance.ownerId === scope.id ? instance : null;
    if (instance.ownerId === scope.id || instance.organizerId === scope.id || instance.participantIds.includes(scope.id)) {
      return instance;
    }
    // A reviewer or admin may inspect any instance; that role is never
    // self-granted, it comes from the original account profile.
    return (await isStaff(scope.id)) ? instance : null;
  }

  async function createInstance({
    definitionId,
    accountId = null,
    organizerId = null,
    title,
    state = 'planned',
    plannedAt = null,
    notes = '',
    acknowledgedRequirements = [],
  } = {}) {
    const definition = definitionFor(definitionId);
    const scope = scopeFor(accountId);
    if (!scope.guest) requireAccountPersistence();
    const profile = scope.guest ? defaultLearningProfile(scope.id) : await getProfile(scope.id);

    checkInstanceStart(definition, {
      accountId: accountId ?? null,
      organizerId: organizerId ?? null,
      profile,
      acknowledgedRequirements,
    });
    requireLearning(state === 'planned' || state === 'active', 'A new instance is planned or active.', 'VALIDATION');

    const timestamp = nowIso();
    const instance = {
      id: createId('learning-instance'),
      definitionId: definition.id,
      title: title ?? definition.title,
      state,
      ownerId: scope.id,
      organizerId: organizerId ?? null,
      plannedAt,
      notes,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    if (scope.guest) {
      const blob = readGuestBlob();
      blob.instances[instance.id] = instance;
      blob.participants[`${instance.id}:${scope.id}`] = {
        key: `${instance.id}:${scope.id}`,
        instanceId: instance.id,
        accountId: scope.id,
        joinedAt: timestamp,
      };
      writeGuestBlob(blob);
      return { ...instance, participantIds: [scope.id] };
    }
    if (remote) {
      const payload = await callRpc('learning_create_instance', {
        p_definition_id: definition.id,
        p_title: instance.title,
        p_state: state,
        p_planned_at: plannedAt,
        p_notes: notes,
        p_organizer: instance.organizerId,
      });
      const row = single(payload);
      requireLearning(row?.id, 'The instance was not saved.', 'STORAGE_ERROR');
      return instanceFromRow(row);
    }
    await local.writeAll([
      { store: 'learningInstances', record: instance },
      { store: 'learningParticipants', record: { key: `${instance.id}:${scope.id}`, instanceId: instance.id, accountId: scope.id, joinedAt: timestamp } },
    ]);
    return { ...instance, participantIds: [scope.id] };
  }

  async function updateInstance(id, patch = {}, { accountId = null } = {}) {
    const scope = scopeFor(accountId);
    if (!scope.guest) requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    requireLearning(instance, 'That instance no longer exists.', 'NOT_FOUND');
    requireLearning(
      instance.ownerId === scope.id || instance.organizerId === scope.id,
      'Only the owner or organizer may change this instance.',
      'FORBIDDEN',
    );
    if (patch.definitionId !== undefined) {
      requireLearning(patch.definitionId === instance.definitionId, 'An instance cannot change its activity.', 'FORBIDDEN');
    }
    if (patch.state !== undefined) assertStateTransition(instance.state, patch.state);

    const changes = pick(patch, ['title', 'state', 'plannedAt', 'notes']);
    const next = { ...instance, ...changes, updatedAt: nowIso() };

    if (scope.guest) {
      const blob = readGuestBlob();
      blob.instances[id] = instanceToRecord(next);
      writeGuestBlob(blob);
      return next;
    }
    if (remote) {
      const p_patch = {};
      if (changes.title !== undefined) p_patch.title = changes.title;
      if (changes.state !== undefined) p_patch.state = changes.state;
      if (changes.plannedAt !== undefined) p_patch.planned_at = changes.plannedAt;
      if (changes.notes !== undefined) p_patch.notes = changes.notes;
      const payload = await callRpc('learning_update_instance', { p_instance_id: id, p_patch });
      const row = single(payload);
      return row?.id ? instanceFromRow(row) : next;
    }
    await local.write('learningInstances', instanceToRecord(next));
    return next;
  }

  async function joinInstance(id, { accountId = null } = {}) {
    requireLearning(accountId, 'Sign in to join an activity.', 'FORBIDDEN');
    requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    requireLearning(instance, 'That instance no longer exists.', 'NOT_FOUND');
    requireLearning(
      instance.state === 'planned' || instance.state === 'active',
      'This instance is closed to new participants.',
      'INVALID_TRANSITION',
    );
    if (remote) {
      const payload = await callRpc('learning_join_instance', { p_instance_id: id });
      const row = single(payload);
      return row?.id ? instanceFromRow(row) : instance;
    }
    await addParticipant({ guest: false, id: accountId }, id);
    return { ...instance, participantIds: [...new Set([...instance.participantIds, accountId])] };
  }

  /* ------------------------------------------------------- participations --- */

  async function listParticipations({ accountId = null, instanceId = null } = {}) {
    const scope = scopeFor(accountId);
    if (scope.guest) {
      const blob = readGuestBlob();
      return Object.values(blob.participations).filter((record) => (
        record.accountId === scope.id && (!instanceId || record.instanceId === instanceId)
      ));
    }
    requireAccountPersistence();
    if (remote) {
      const payload = await callRpc('learning_list_participations', { p_instance_id: instanceId ?? null });
      return (payload ?? []).map(participationFromRow);
    }
    if (instanceId) {
      const instance = await getInstanceUnscoped(instanceId);
      if (!instance) return [];
      const allowed = instance.ownerId === scope.id
        || instance.organizerId === scope.id
        || instance.participantIds.includes(scope.id)
        || await isStaff(scope.id);
      if (!allowed) return [];
      const rows = await local.readAll('learningParticipations', { index: 'instanceId', query: instanceId });
      return rows.map(participationFromRow);
    }
    const rows = await local.readAll('learningParticipations', { index: 'accountId', query: scope.id });
    return rows.map(participationFromRow);
  }

  async function completeInstance(id, params = {}) {
    const scope = scopeFor(params.accountId);
    if (!scope.guest) requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    requireLearning(instance, 'That instance no longer exists.', 'NOT_FOUND');
    requireLearning(
      instance.state === 'planned' || instance.state === 'active',
      'This instance is no longer open.',
      'INVALID_TRANSITION',
    );
    const definition = definitionFor(instance.definitionId);
    const method = params.method;
    requireLearning(
      (definition.completionMethods ?? []).includes(method),
      'That completion method is not offered for this activity.',
      'VALIDATION',
    );
    if (scope.guest) {
      requireLearning(method !== 'evidence', 'Sign in to submit evidence; guest records cannot upload files.', 'FORBIDDEN');
    }

    // A guest's completion never touches the account backend, even when this
    // deployment has one: it belongs to the browser-local guest record and is
    // imported explicitly on sign-in.
    if (remote && !scope.guest) {
      let submissionId = params.submissionId ?? null;
      if (method === 'evidence' && !submissionId) {
        requireLearning(Array.isArray(params.evidence) && params.evidence.length > 0, 'Attach evidence or link an existing submission.', 'VALIDATION');
        requireLearning(typeof store?.createSubmission === 'function', 'Evidence cannot be uploaded here.', 'UNAVAILABLE');
        const result = await store.createSubmission({
          accountId: scope.id,
          noteId: instance.definitionId,
          noteTitle: instance.title,
          reflection: String(params.reflection ?? '').trim(),
          evidence: params.evidence,
        });
        submissionId = result?.submission?.id ?? result?.id ?? null;
        requireLearning(Boolean(submissionId), 'The evidence submission was not saved.', 'STORAGE_ERROR');
      }
      const payload = await callRpc('learning_complete_instance', {
        p_instance_id: id,
        p_method: method,
        p_reflection: String(params.reflection ?? '').trim(),
        p_artifact_url: normalizeArtifactUrl(params.artifactUrl),
        p_submission_id: submissionId,
      });
      const row = single(payload);
      requireLearning(row?.id, 'The completion was not saved.', 'STORAGE_ERROR');
      return participationFromRow(row);
    }

    if (!instance.participantIds.includes(scope.id)) await addParticipant(scope, id);

    const timestamp = nowIso();
    const record = {
      id: createId('learning-participation'),
      instanceId: id,
      definitionId: instance.definitionId,
      accountId: scope.id,
      method,
      status: completionStatusFor(method),
      reflection: String(params.reflection ?? '').trim(),
      artifactUrl: normalizeArtifactUrl(params.artifactUrl),
      submissionId: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    if (method === 'evidence') {
      let submissionId = params.submissionId ?? null;
      if (!submissionId) {
        requireLearning(Array.isArray(params.evidence) && params.evidence.length > 0, 'Attach evidence or link an existing submission.', 'VALIDATION');
        requireLearning(typeof store?.createSubmission === 'function', 'Evidence cannot be uploaded here.', 'UNAVAILABLE');
        // Write the pending record first, then the submission, then link it.
        // If the upload fails the record is removed, so a half-written
        // participation never survives.
        await persistParticipation(scope, record);
        try {
          const result = await store.createSubmission({
            accountId: scope.id,
            noteId: instance.definitionId,
            noteTitle: instance.title,
            reflection: record.reflection,
            evidence: params.evidence,
          });
          submissionId = result?.submission?.id ?? result?.id ?? null;
          requireLearning(Boolean(submissionId), 'The evidence submission was not saved.', 'STORAGE_ERROR');
          record.submissionId = submissionId;
          await persistParticipation(scope, record);
        } catch (error) {
          await removeParticipation(scope, record.id).catch(() => {});
          throw error;
        }
        return record;
      }
      record.submissionId = submissionId;
    }

    await persistParticipation(scope, record);
    return record;
  }

  async function verifyParticipation(id, { accountId = null, status, feedback = '' } = {}) {
    requireLearning(accountId, 'Sign in to verify a completion.', 'FORBIDDEN');
    requireAccountPersistence();
    requireLearning(status === 'verified' || status === 'changes_requested', 'Choose verified or changes requested.', 'VALIDATION');
    requireLearning(
      status !== 'changes_requested' || String(feedback ?? '').trim().length > 0,
      'Feedback is required when requesting changes.',
      'VALIDATION',
    );

    if (remote) {
      const payload = await callRpc('learning_verify_participation', {
        p_participation_id: id,
        p_status: status,
        p_feedback: String(feedback ?? '').trim(),
      });
      const row = single(payload);
      requireLearning(row?.id, 'The verification was not saved.', 'STORAGE_ERROR');
      return participationFromRow(row);
    }

    const scope = scopeFor(accountId);
    const record = scope.guest
      ? readGuestBlob().participations[id]
      : await local.readOne('learningParticipations', id);
    requireLearning(record, 'That completion no longer exists.', 'NOT_FOUND');
    const instance = await getInstanceUnscoped(record.instanceId);
    const isOrganizer = instance?.organizerId === scope.id;
    requireLearning(
      isOrganizer || await isStaff(scope.id),
      'Only the organizer or a reviewer may verify this completion.',
      'FORBIDDEN',
    );
    requireLearning(
      record.status === 'pending' || record.status === 'completed',
      'That completion has already been decided.',
      'INVALID_TRANSITION',
    );

    const next = {
      ...record,
      status,
      feedback: String(feedback ?? '').trim() || null,
      verifiedBy: scope.id,
      updatedAt: nowIso(),
    };
    if (scope.guest) {
      const blob = readGuestBlob();
      blob.participations[id] = next;
      writeGuestBlob(blob);
    } else {
      await local.write('learningParticipations', next);
    }
    return next;
  }

  /* ------------------------------------------------------ guest migration --- */

  /**
   * Move this browser's guest records into an account, once. The guest copy is
   * removed only after the account write succeeds, so a failure leaves the
   * originals in place to retry. Running it again after success is a no-op.
   */
  async function importGuest(accountId) {
    requireLearning(accountId, 'Sign in before importing guest activity.', 'FORBIDDEN');
    requireAccountPersistence();
    const blob = readGuestBlob();
    const guestId = blob.guestId;
    const empty = { instances: 0, participants: 0, participations: 0 };
    if (!guestId) return empty;

    const instances = Object.values(blob.instances).filter((instance) => instance.ownerId === guestId);
    const participants = Object.values(blob.participants).filter((participant) => participant.accountId === guestId);
    const participations = Object.values(blob.participations).filter((record) => record.accountId === guestId);
    if (!instances.length && !participations.length) return empty;

    const counts = { instances: instances.length, participants: participants.length, participations: participations.length };

    if (remote) {
      await callRpc('learning_import_guest', {
        p_payload: {
          instances: instances.map((instance) => ({ ...instance, ownerId: accountId })),
          participants: participants.map((participant) => ({ ...participant, accountId })),
          participations: participations.map((record) => ({ ...record, accountId })),
          profile: blob.profiles[guestId] ?? null,
        },
      });
    } else {
      const entries = [
        ...instances.map((instance) => ({ store: 'learningInstances', record: { ...instance, ownerId: accountId, updatedAt: nowIso() } })),
        ...participants.map((participant) => ({
          store: 'learningParticipants',
          record: { ...participant, key: `${participant.instanceId}:${accountId}`, accountId },
        })),
        ...participations.map((record) => ({ store: 'learningParticipations', record: { ...record, accountId } })),
      ];
      await local.writeAll(entries);
    }

    // Success: drop exactly what moved, leaving anything else in the guest blob.
    const movedInstanceIds = new Set(instances.map((instance) => instance.id));
    const movedParticipationIds = new Set(participations.map((record) => record.id));
    for (const id of movedInstanceIds) delete blob.instances[id];
    for (const id of movedParticipationIds) delete blob.participations[id];
    for (const participant of participants) delete blob.participants[participant.key];
    delete blob.profiles[guestId];
    writeGuestBlob(blob);
    return counts;
  }

  /* ------------------------------------------------------ original role --- */

  async function originalRole(accountId) {
    if (!accountId) return null;
    if (remote) {      const rows = await callSelect('profiles', `select=role&id=eq.${encode(accountId)}`);
      return single(rows)?.role ?? null;
    }
    if (typeof store?.listAccounts === 'function') {
      const accounts = await store.listAccounts();
      return accounts.find((account) => account.id === accountId)?.role ?? null;
    }
    return null;
  }

  async function isStaff(accountId) {
    const role = await originalRole(accountId);
    return role === 'reviewer' || role === 'admin';
  }

  /* ------------------------------------------------------------- surface --- */

  return {
    mode: remote ? 'remote' : 'local',
    guestDisclosure: GUEST_LEARNING_DISCLOSURE,
    definitions: index.list(),
    getDefinition: (id) => index.get(id),
    getProfile,
    saveProfile,
    listInstances,
    getInstance,
    createInstance,
    updateInstance,
    joinInstance,
    listParticipations,
    completeInstance,
    verifyParticipation,
    importGuest,
    /** Derived, never asserted: only completed or verified work counts. */
    credentialsFor: async (accountId) => deriveCredentials(await listParticipations({ accountId })),
    isStaff,
  };
}
