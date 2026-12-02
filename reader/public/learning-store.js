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
  COMPLETION_METHODS,
  LEARNING_DEFINITIONS,
  assertStateTransition,
  checkInstanceStart,
  completionStatusFor,
  createDefinitionIndex,
  defaultLearningProfile,
  deriveCredentials,
  normalizeArtifactUrl,
  normalizeProfileInput,
  isInstanceState,
  isParticipationStatus,
  requiredAcknowledgements,
  requireLearning,
} from './learning-model.js';

export { LearningError } from './learning-model.js';

export const GUEST_STORAGE_KEY = 'vitruvian.learning.guest';

export const GUEST_LEARNING_DISCLOSURE =
  'Guest learning is saved only in this browser’s local storage. No files are uploaded. '
  + 'It stays separate from every account until you sign in and import it.';

const GUEST_VERSION = 1;
const guestImportLocks = new WeakMap();
function encode(value) {
  return encodeURIComponent(String(value));
}

function pick(source, keys) {
  const out = {};
  for (const key of keys) if (source?.[key] !== undefined) out[key] = source[key];
  return out;
}

function sameFields(a, b, keys) {
  return keys.every(key => JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null));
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
    acknowledgedRequirements: row.acknowledgedRequirements ?? row.acknowledged_requirements ?? [],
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
    verifiedBy: row.verifiedBy ?? row.verified_by ?? null,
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

  function validateInstance(record) {
    requireLearning(typeof record.definitionId === 'string' && record.definitionId.length > 0, 'Invalid persisted activity.');
    requireLearning(typeof record.id === 'string' && typeof record.ownerId === 'string'
      && typeof record.title === 'string' && typeof record.notes === 'string' && isInstanceState(record.state)
      && (!record.organizerId || record.organizerId === record.ownerId), 'Invalid persisted instance.');
    return record;
  }

  function validateParticipation(record) {
    requireLearning(typeof record.definitionId === 'string' && record.definitionId.length > 0, 'Invalid persisted activity.');
    requireLearning(typeof record.id === 'string' && typeof record.instanceId === 'string' && typeof record.accountId === 'string'
      && COMPLETION_METHODS.includes(record.method) && isParticipationStatus(record.status)
      && (record.status !== 'completed' || record.method === 'self-report')
      && (!['verified', 'changes_requested'].includes(record.status) || (record.verifiedBy && record.verifiedBy !== record.accountId)), 'Invalid persisted participation.');
    normalizeArtifactUrl(record.artifactUrl);
    requireLearning(record.method !== 'evidence' || record.artifactUrl || record.submissionId, 'Persisted evidence is missing.');
    return record;
  }

  async function validateLocalParticipation(row) {
    const record = validateParticipation(participationFromRow(row));
    const instance = await getInstanceUnscoped(record.instanceId);
    requireLearning(instance && instance.definitionId === record.definitionId && instance.participantIds.includes(record.accountId), 'Persisted participation has no matching membership/activity.');
    return record;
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
    if (guest && guest.ownerId === readGuestBlob().guestId) return validateInstance({ ...guest, participantIds: guestParticipantIds(id) });
    if (remote) {
      const payload = await callRpc('learning_get_instance', { p_instance_id: id });
      const row = single(payload);
      return row?.id ? validateInstance(instanceFromRow(row)) : null;
    }
    if (!local) return null;
    const row = await local.readOne('learningInstances', id);
    if (!row) return null;
    const instance = validateInstance(instanceFromRow(row));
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
      const qualifications = await callSelect('learning_qualifications', `select=qualification_id&account_id=eq.${encode(accountId)}`);
      return { ...(row ? profileFromRow(row) : defaultLearningProfile(accountId)), qualifications: (qualifications ?? []).map(q => q.qualification_id) };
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
      requireLearning(next.accountType === 'learner' && next.roles.length === 0, 'Sign in to organize or facilitate.', 'FORBIDDEN');
      blob.profiles[guestId] = next;
      writeGuestBlob(blob);
      return next;
    }
    requireAccountPersistence();
    const current = await getProfile(accountId);
    const next = normalizeProfileInput(input, current);

    if (remote) {
      const payload = await callRpc('learning_save_profile', {
        p_expected_account_id: accountId,
        p_account_type: next.accountType,
        p_roles: next.roles,
      });
      const row = single(payload);
      requireLearning(row?.account_id || row?.accountId, 'The profile was not saved.', 'STORAGE_ERROR');
      return { ...profileFromRow(row), qualifications: next.qualifications };
    }
    const record = { ...next, updatedAt: nowIso() };
    await local.write('learningProfiles', record);
    return next;
  }

  /* ----------------------------------------------------------- instances --- */

  async function listInstances({ accountId = null, organizing = false } = {}) {
    if (!accountId && !readGuestBlob().guestId) return [];
    const scope = scopeFor(accountId);
    if (scope.guest) {
      const blob = readGuestBlob();
      return Object.values(blob.instances)
        .filter((instance) => instance.ownerId === scope.id)
        .map((instance) => validateInstance({ ...instance, participantIds: guestParticipantIds(instance.id) }));
    }
    requireAccountPersistence();
    if (remote) {
      const payload = await callRpc('learning_list_instances', { p_organizing: Boolean(organizing) });
      return (payload ?? []).map(row => validateInstance(instanceFromRow(row)));
    }
    const rows = await local.readAll('learningInstances');
    const instances = await Promise.all(rows.map(async (row) => {
      const instance = validateInstance(instanceFromRow(row));
      instance.participantIds = await participantIdsFor(instance.id);
      return instance;
    }));
    return instances.filter((instance) => {
      if (organizing) return instance.organizerId === scope.id;
      return instance.ownerId === scope.id
        || instance.organizerId === scope.id
        || instance.participantIds.includes(scope.id);
    }).map(instance => instance.ownerId === scope.id || instance.organizerId === scope.id ? instance
      : { ...instance, participantIds: instance.participantIds.filter(id => id === scope.id) });
  }

  async function getInstance(id, { accountId = null } = {}) {
    if (!accountId && !readGuestBlob().guestId) return null;
    const scope = scopeFor(accountId);
    if (!scope.guest) requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    if (!instance) return null;
    if (scope.guest) return instance.ownerId === scope.id ? instance : null;
    if (instance.ownerId !== scope.id && instance.organizerId !== scope.id && !(await isStaff(scope.id))) {
      instance.participantIds = instance.participantIds.filter(id => id === scope.id);
    }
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
    requireLearning((title === undefined || typeof title === 'string') && typeof notes === 'string', 'Title and notes must be text.');
    requireLearning(plannedAt === null || (typeof plannedAt === 'string' && Number.isFinite(Date.parse(plannedAt))), 'Invalid planned date.');

    const timestamp = nowIso();
    const instance = {
      id: createId('learning-instance'),
      definitionId: definition.id,
      title: title ?? definition.title,
      state,
      ownerId: scope.id,
      organizerId: organizerId ?? null,
      acknowledgedRequirements: [...acknowledgedRequirements],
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
        p_expected_account_id: scope.id,
        p_definition_id: definition.id,
        p_title: instance.title,
        p_state: state,
        p_planned_at: plannedAt,
        p_notes: notes,
        p_organizer: instance.organizerId,
        p_acknowledged_requirements: acknowledgedRequirements,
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
      (instance.organizerId ?? instance.ownerId) === scope.id,
      'Only the session organizer (or independent owner) may change this instance.',
      'FORBIDDEN',
    );
    if (patch.definitionId !== undefined) {
      requireLearning(patch.definitionId === instance.definitionId, 'An instance cannot change its activity.', 'FORBIDDEN');
    }
    if (patch.state !== undefined) assertStateTransition(instance.state, patch.state);

    requireLearning(!Object.keys(patch).some(key => !['title', 'state', 'plannedAt', 'notes', 'definitionId'].includes(key)), 'Unknown instance patch field.');
    for (const key of ['title', 'notes']) requireLearning(patch[key] === undefined || typeof patch[key] === 'string', `${key} must be text.`);
    requireLearning(patch.plannedAt === undefined || patch.plannedAt === null || (typeof patch.plannedAt === 'string' && Number.isFinite(Date.parse(patch.plannedAt))), 'Invalid planned date.');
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
      const payload = await callRpc('learning_update_instance', { p_instance_id: id, p_patch, p_expected_account_id: scope.id });
      const row = single(payload);
      requireLearning(row?.id, 'The instance update was not saved.', 'STORAGE_ERROR');
      return instanceFromRow(row);
    }
    await local.write('learningInstances', instanceToRecord(next));
    return next;
  }

  async function joinInstance(id, { accountId = null, acknowledgedRequirements = [] } = {}) {
    requireLearning(accountId, 'Sign in to join an activity.', 'FORBIDDEN');
    requireAccountPersistence();
    if (remote) {
      const row = single(await callRpc('learning_join_instance', { p_instance_id: id, p_acknowledged_requirements: acknowledgedRequirements, p_expected_account_id: accountId }));
      requireLearning(row?.id, 'Joining failed.', 'STORAGE_ERROR');
      return instanceFromRow(row);
    }
    const instance = await getInstanceUnscoped(id);
    requireLearning(instance && await getJoinPreview(id, { accountId }), 'That invitation is unavailable.', 'NOT_FOUND');
    requireLearning(Array.isArray(acknowledgedRequirements), 'Acknowledgements must be a list.');
    for (const key of requiredAcknowledgements(definitionFor(instance.definitionId))) {
      requireLearning(acknowledgedRequirements.includes(key), `Acknowledge before joining: ${key}`, 'ACKNOWLEDGEMENT_REQUIRED');
    }
    requireLearning(
      instance.state === 'planned' || instance.state === 'active',
      'This instance is closed to new participants.',
      'INVALID_TRANSITION',
    );
    await addParticipant({ guest: false, id: accountId }, id);
    return { ...instance, participantIds: [...new Set([...instance.participantIds, accountId])] };
  }

  /* ------------------------------------------------------- participations --- */

  async function listParticipations({ accountId = null, instanceId = null } = {}) {
    if (!accountId && !readGuestBlob().guestId) return [];
    const scope = scopeFor(accountId);
    if (scope.guest) {
      const blob = readGuestBlob();
      return Object.values(blob.participations).filter(record => record.accountId === scope.id
        && blob.instances[record.instanceId]?.ownerId === scope.id && (!instanceId || record.instanceId === instanceId))
        .map(record => {
          requireLearning(record.definitionId === blob.instances[record.instanceId].definitionId, 'Invalid guest participation activity.');
          return validateParticipation({ ...record, status: completionStatusFor(record.method), verifiedBy: null, feedback: null, submissionId: null });
        });
    }
    requireAccountPersistence();
    if (remote) {
      const payload = await callRpc('learning_list_participations', { p_instance_id: instanceId ?? null });
      return (payload ?? []).map(row => validateParticipation(participationFromRow(row)));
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
      const staff = await isStaff(scope.id);
      return Promise.all(rows.filter(row => row.accountId === scope.id || instance.organizerId === scope.id || staff)
        .map(validateLocalParticipation));
    }
    const rows = await local.readAll('learningParticipations', { index: 'accountId', query: scope.id });
    return Promise.all(rows.map(validateLocalParticipation));
  }

  // A local demo accepts explicit account ids (not an authentication boundary).
  // Remote RPCs always authorize auth.uid(), never these caller-supplied ids.
  async function getJoinPreview(id, { accountId = null } = {}) {
    requireLearning(accountId, 'Sign in to view an invitation.', 'FORBIDDEN');
    requireAccountPersistence();
    if (remote) return single(await callRpc('learning_get_join_preview', { p_instance_id: id })) ?? null;
    const instance = await getInstanceUnscoped(id);
    const definition = instance && index.get(instance.definitionId);
    if (!definition || definition.availability !== 'available' || definition.access !== 'public'
      || !['planned', 'active'].includes(instance.state) || !instance.organizerId) return null;
    return { id: instance.id, definitionId: instance.definitionId, title: instance.title, state: instance.state, plannedAt: instance.plannedAt };
  }

  /** Explicit, on-demand evidence read. Remote authorization uses auth.uid(). */
  async function listEvidenceForParticipation(participationId, { accountId = null } = {}) {
    requireLearning(accountId, 'Sign in to view evidence.', 'FORBIDDEN');
    requireAccountPersistence();
    let submissionId;
    if (remote) {
      const reference = single(await callRpc('learning_get_evidence_reference', { p_participation_id: participationId }));
      requireLearning(reference, 'Evidence access forbidden.', 'FORBIDDEN');
      submissionId = reference.submission_id;
    } else {
      const row = await local.readOne('learningParticipations', participationId);
      requireLearning(row, 'Evidence access forbidden.', 'FORBIDDEN');
      const record = await validateLocalParticipation(row);
      const instance = await getInstanceUnscoped(record.instanceId);
      requireLearning(record.accountId === accountId || instance.organizerId === accountId || await isStaff(accountId),
        'Evidence access forbidden.', 'FORBIDDEN');
      submissionId = record.submissionId;
      if (submissionId) {
        const submission = await store?.getSubmission?.(submissionId);
        requireLearning(submission && (submission.ownerId ?? submission.owner ?? submission.accountId) === record.accountId
          && (submission.noteId ?? submission.note_id) === record.definitionId, 'Invalid linked submission.', 'FORBIDDEN');
      }
    }
    if (!submissionId) return [];
    requireLearning(typeof store?.listEvidence === 'function', 'Evidence cannot be read here.', 'UNAVAILABLE');
    return store.listEvidence(submissionId);
  }

  const completionLocks = new Map();
  async function completeInstance(id, params = {}) {
    const key = `${id}:${params.accountId ?? 'guest'}`;
    const previous = completionLocks.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => completeUnlocked(id, params));
    completionLocks.set(key, task);
    try { return await task; } finally { if (completionLocks.get(key) === task) completionLocks.delete(key); }
  }

  async function completeUnlocked(id, params = {}) {
    const scope = scopeFor(params.accountId);
    if (!scope.guest) requireAccountPersistence();
    const instance = await getInstanceUnscoped(id);
    requireLearning(instance, 'That instance no longer exists.', 'NOT_FOUND');
    requireLearning(
      instance.state !== 'cancelled',
      'This instance was cancelled.',
      'INVALID_TRANSITION',
    );
    const definition = definitionFor(instance.definitionId);
    requireLearning(definition.availability === 'available', 'Activity unavailable.', 'FORBIDDEN');
    const method = params.method;
    requireLearning(
      (definition.completionMethods ?? []).includes(method),
      'That completion method is not offered for this activity.',
      'VALIDATION',
    );
    requireLearning(instance.participantIds.includes(scope.id), 'Join this instance before completing it.', 'FORBIDDEN');
    const artifactUrl = normalizeArtifactUrl(params.artifactUrl);
    if (scope.guest) requireLearning(!params.submissionId && !(params.evidence?.length), 'Sign in to upload files or link submissions.', 'FORBIDDEN');
    const existing = (await listParticipations({ accountId: params.accountId, instanceId: id })).find(r => r.accountId === scope.id);
    requireLearning(!existing || existing.status === 'changes_requested', 'This participant already has a completion.', 'ALREADY_COMPLETED');

    // A guest's completion never touches the account backend, even when this
    // deployment has one: it belongs to the browser-local guest record and is
    // imported explicitly on sign-in.
    if (remote && !scope.guest) {
      let submissionId = params.submissionId ?? null;
      if (method === 'evidence' && (params.evidence?.length || (!submissionId && !artifactUrl))) {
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
        p_expected_account_id: scope.id,
        p_method: method,
        p_reflection: String(params.reflection ?? '').trim(),
        p_artifact_url: normalizeArtifactUrl(params.artifactUrl),
        p_submission_id: submissionId,
      });
      const row = single(payload);
      requireLearning(row?.id, 'The completion was not saved.', 'STORAGE_ERROR');
      return participationFromRow(row);
    }

    const timestamp = nowIso();
    const record = {
      id: existing?.id ?? `learning-participation:${id}:${scope.id}`,
      instanceId: id,
      definitionId: instance.definitionId,
      accountId: scope.id,
      method,
      status: completionStatusFor(method),
      reflection: String(params.reflection ?? '').trim(),
      artifactUrl: normalizeArtifactUrl(params.artifactUrl),
      submissionId: null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
      feedback: null,
      verifiedBy: null,
    };

    if (method === 'evidence') {
      let submissionId = params.submissionId ?? null;
      if (params.evidence?.length || (!submissionId && !artifactUrl)) {
        requireLearning(Array.isArray(params.evidence) && params.evidence.length > 0, 'Attach evidence or link an existing submission.', 'VALIDATION');
        requireLearning(typeof store?.createSubmission === 'function', 'Evidence cannot be uploaded here.', 'UNAVAILABLE');
        // Upload before replacing the participation, so a failed resubmission
        // preserves the existing changes-requested record.
        const result = await store.createSubmission({
          accountId: scope.id,
          noteId: instance.definitionId,
          noteTitle: instance.title,
          reflection: record.reflection,
          evidence: params.evidence,
        });
        submissionId = result?.submission?.id ?? result?.id ?? null;
        requireLearning(Boolean(submissionId), 'The evidence submission was not saved.', 'STORAGE_ERROR');
      }
      if (submissionId) {
        const submission = await store?.getSubmission?.(submissionId);
        requireLearning(submission && (submission.ownerId ?? submission.owner ?? submission.accountId) === scope.id
          && (submission.noteId ?? submission.note_id) === instance.definitionId, 'Submission must belong to this participant and activity.', 'FORBIDDEN');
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
        p_expected_account_id: accountId,
        p_status: status,
        p_feedback: String(feedback ?? '').trim(),
      });
      const row = single(payload);
      requireLearning(row?.id, 'The verification was not saved.', 'STORAGE_ERROR');
      return participationFromRow(row);
    }

    const scope = scopeFor(accountId);
    const record = await local.readOne('learningParticipations', id);
    requireLearning(record, 'That completion no longer exists.', 'NOT_FOUND');
    const instance = await getInstanceUnscoped(record.instanceId);
    requireLearning(instance && instance.definitionId === record.definitionId && instance.participantIds.includes(record.accountId), 'Invalid persisted participation.');
    const isOrganizer = instance?.organizerId === scope.id;
    requireLearning(record.accountId !== scope.id, 'A participant cannot verify their own completion.', 'FORBIDDEN');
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
    await local.write('learningParticipations', next);
    return next;
  }

  /* ------------------------------------------------------ guest migration --- */

  /**
   * Move this browser's guest records into an account, once. The guest copy is
   * removed only after the account write succeeds, so a failure leaves the
   * originals in place to retry. Running it again after success is a no-op.
   */
  async function importGuest(accountId) {
    // Web Locks coordinate cooperating tabs, including different destination accounts.
    const locks = globalThis.navigator?.locks;
    if (locks?.request) return locks.request(GUEST_STORAGE_KEY, () => importGuestUnlocked(accountId));
    // Also serialize store instances sharing storage in non-Web-Locks hosts.
    if (!storage || typeof storage !== 'object') return importGuestUnlocked(accountId);
    const previous = guestImportLocks.get(storage) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => importGuestUnlocked(accountId));
    guestImportLocks.set(storage, task);
    try { return await task; } finally {
      if (guestImportLocks.get(storage) === task) guestImportLocks.delete(storage);
    }
  }

  async function importGuestUnlocked(accountId) {
    requireLearning(accountId, 'Sign in before importing guest activity.', 'FORBIDDEN');
    requireAccountPersistence();
    const blob = readGuestBlob();
    const guestId = blob.guestId;
    const empty = { instances: 0, participants: 0, participations: 0 };
    if (!guestId) return empty;

    const instances = Object.values(blob.instances).filter(instance => instance.ownerId === guestId).map(instance => {
      const definition = definitionFor(instance.definitionId);
      requireLearning(!instance.organizerId && definition.access === 'public' && definition.restrictions?.start === 'public', 'Guest import cannot grant organizer authority or restricted access.', 'FORBIDDEN');
      checkInstanceStart(definition, { acknowledgedRequirements: instance.acknowledgedRequirements ?? [] });
      validateInstance(instance);
      requireLearning(instance.plannedAt == null || (typeof instance.plannedAt === 'string' && Number.isFinite(Date.parse(instance.plannedAt))), 'Invalid imported planned date.');
      return { ...instance, organizerId: null };
    });
    const byId = new Map(instances.map(i => [i.id, i]));
    const participants = instances.map(instance => ({ key: `${instance.id}:${guestId}`, instanceId: instance.id, accountId: guestId, joinedAt: instance.createdAt }));
    const seen = new Set();
    const participations = Object.values(blob.participations).filter(record => record.accountId === guestId).map(record => {
      const instance = byId.get(record.instanceId);
      requireLearning(instance && instance.definitionId === record.definitionId && !seen.has(instance.id), 'Invalid or duplicate imported participation.');
      seen.add(instance.id);
      requireLearning(definitionFor(instance.definitionId).completionMethods.includes(record.method), 'Invalid imported method.');
      const artifactUrl = normalizeArtifactUrl(record.artifactUrl);
      requireLearning(record.method !== 'evidence' || artifactUrl, 'Imported evidence requires an artifact URL.');
      requireLearning(!record.submissionId, 'Guest imports cannot link account submissions.', 'FORBIDDEN');
      return { ...record, status: completionStatusFor(record.method), artifactUrl, submissionId: null, verifiedBy: null, feedback: null };
    });
    if (!instances.length && !participations.length) return empty;

    const counts = { instances: instances.length, participants: participants.length, participations: participations.length };

    if (remote) {
      const imported = single(await callRpc('learning_import_guest', {
        p_expected_account_id: accountId,
        p_payload: {
          instances: instances.map((instance) => ({ ...instance, ownerId: accountId })),
          participants: participants.map((participant) => ({ ...participant, accountId })),
          participations: participations.map((record) => ({ ...record, accountId })),
          guestId,
        },
      }));
      requireLearning(imported?.instances === counts.instances && imported?.participations === counts.participations,
        'The server did not confirm the complete import; guest records were retained.', 'STORAGE_ERROR');
    } else {
      const existingInstances = new Map((await local.readAll('learningInstances')).map(i => [i.id, i]));
      const existingParticipations = new Map((await local.readAll('learningParticipations')).map(p => [p.id, p]));
      for (const instance of instances) {
        const existing = existingInstances.get(`import:${accountId}:${instance.id}`);
        requireLearning(!existing || (existing.ownerId === accountId && sameFields(existing, instance,
          ['definitionId', 'title', 'state', 'notes', 'plannedAt', 'acknowledgedRequirements'])), 'Import conflicts with existing account work; guest work was retained.', 'IMPORT_CONFLICT');
      }
      for (const record of participations) {
        const existing = existingParticipations.get(`import:${accountId}:${record.instanceId}`);
        requireLearning(!existing || sameFields(existing, record,
          ['definitionId', 'method', 'status', 'reflection', 'artifactUrl', 'submissionId', 'feedback', 'verifiedBy']),
        'Import conflicts with existing account completion; guest work was retained.', 'IMPORT_CONFLICT');
      }
      const entries = [
        ...instances.filter(i => !existingInstances.has(`import:${accountId}:${i.id}`)).map((instance) => ({ store: 'learningInstances', record: { ...instance, id: `import:${accountId}:${instance.id}`, ownerId: accountId, updatedAt: nowIso() } })),
        ...participants.map((participant) => ({
          store: 'learningParticipants',
          record: { ...participant, instanceId: `import:${accountId}:${participant.instanceId}`, key: `import:${accountId}:${participant.instanceId}:${accountId}`, accountId },
        })),
        ...participations.filter(p => !existingParticipations.has(`import:${accountId}:${p.instanceId}`)).map((record) => ({ store: 'learningParticipations', record: { ...record, id: `import:${accountId}:${record.instanceId}`, instanceId: `import:${accountId}:${record.instanceId}`, accountId } })),
      ];
      await local.writeAll(entries);
    }

    // Re-read after awaits. An instance and all its dependent records are one
    // cleanup unit: a new completion/edit must retain its parent and membership.
    const latest = readGuestBlob();
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const instance of instances) {
      const id = instance.id;
      const related = (source, table) => Object.entries(source[table]).filter(([, r]) => r.instanceId === id);
      if (!equal(latest.instances[id], blob.instances[id])
        || !equal(related(latest, 'participations'), related(blob, 'participations'))
        || !equal(related(latest, 'participants'), related(blob, 'participants'))) continue;
      delete latest.instances[id];
      for (const [key] of related(blob, 'participations')) delete latest.participations[key];
      for (const [key] of related(blob, 'participants')) delete latest.participants[key];
    }
    if (!Object.values(latest.instances).some(i => i.ownerId === guestId)
      && equal(latest.profiles[guestId], blob.profiles[guestId])) delete latest.profiles[guestId];
    writeGuestBlob(latest);
    return counts;
  }

  /* ------------------------------------------------------ original role --- */

  async function originalRole(accountId) {
    if (!accountId) return null;
    if (remote) {
      const rows = await callSelect('profiles', `select=role&id=eq.${encode(accountId)}`);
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

  /** Issued reviewers can review independent evidence, not just session work. */
  async function listReviewQueue({ accountId = null } = {}) {
    requireLearning(accountId && await isStaff(accountId), 'An issued reviewer role is required.', 'FORBIDDEN');
    if (remote) {
      const rows = await callRpc('learning_list_review_queue', {});
      return (rows ?? []).map(row => validateParticipation(participationFromRow(row)));
    }
    const rows = await local.readAll('learningParticipations');
    return Promise.all(rows.filter(row => row.status === 'pending' && row.accountId !== accountId).map(validateLocalParticipation));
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
    getJoinPreview,
    createInstance,
    updateInstance,
    joinInstance,
    listParticipations,
    listEvidenceForParticipation,
    listReviewQueue,
    completeInstance,
    verifyParticipation,
    importGuest,
    /** Derived, never asserted: only completed or verified work counts. */
    credentialsFor: async (accountId) => deriveCredentials(await listParticipations({ accountId })),
    isStaff,
  };
}
