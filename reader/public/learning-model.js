/**
 * learning-model.js — the rules of the persistent learning platform.
 *
 * Pure data, validation and derivation. No DOM, no IndexedDB, no network, so
 * the rules can be read and tested on their own. `learning-store.js` persists
 * these records; the UI renders them.
 *
 * Three ideas carry the whole model:
 *
 * 1. A *definition* is a published, static preview. It is not an offer and it
 *    is not a credential. Everyone may read every definition; an "example"
 *    definition can never be started or organized for real.
 * 2. An *instance* is one real, dated happening of a definition, owned by the
 *    account that created it and (when organized) led by an educator-organizer.
 *    The instance's lifecycle is separate from any one participant's completion.
 * 3. A *participation* is one account's own record on one instance. Credentials
 *    are derived from completed or verified participations and are never
 *    inferred from a definition, a role, or a self-asserted qualification.
 *
 * Nothing here authenticates. The store and the database enforce the same rules
 * again; the model exists so both sides agree on the vocabulary.
 */

export class LearningError extends Error {
  constructor(message, code = 'VALIDATION', options = {}) {
    super(message);
    this.name = 'LearningError';
    this.code = code;
    this.cause = options.cause;
  }
}

/** Throws a LearningError unless `condition` holds. */
export function requireLearning(condition, message, code = 'VALIDATION') {
  if (!condition) throw new LearningError(message, code);
}

/* --------------------------------------------------------------- enums --- */

export const ACCOUNT_TYPES = Object.freeze(['learner', 'educator-organizer']);

/**
 * Roles an account may choose for itself. `admin` and `reviewer` are reserved:
 * they come only from the original profile role and can never be self-granted.
 */
export const SELF_SELECTABLE_ROLES = Object.freeze(['organizer', 'educator', 'facilitator']);
export const RESERVED_ROLES = Object.freeze(['admin', 'reviewer']);

export const PARTICIPATION_KINDS = Object.freeze(['individual', 'peer-to-peer', 'group']);
export const SETTINGS = Object.freeze(['independent', 'classroom', 'club', 'community']);
export const FACILITATIONS = Object.freeze(['self-directed', 'peer-led', 'educator-led', 'specialist-led']);
export const SUPPORTS = Object.freeze(['optional', 'recommended', 'required']);
export const COORDINATIONS = Object.freeze(['independent', 'organized']);
export const ACCESS_LEVELS = Object.freeze(['public', 'restricted']);
export const LIFECYCLES = Object.freeze(['one-off', 'habit', 'project', 'session', 'event']);
export const COMPLETION_METHODS = Object.freeze(['self-report', 'evidence', 'organizer']);
export const AVAILABILITIES = Object.freeze(['available', 'example']);
export const RESTRICTION_STARTS = Object.freeze(['public', 'account', 'organizer']);

export const INSTANCE_STATES = Object.freeze(['planned', 'active', 'completed', 'cancelled']);
export const PARTICIPATION_STATUSES = Object.freeze(['completed', 'pending', 'verified', 'changes_requested']);

/** Which instance states a given state may move to. Anything else is refused. */
export const INSTANCE_TRANSITIONS = Object.freeze({
  planned: Object.freeze(['active', 'cancelled']),
  active: Object.freeze(['completed', 'cancelled']),
  completed: Object.freeze([]),
  cancelled: Object.freeze([]),
});

/** Method decides the participation's first status; only evidence awaits review. */
export const METHOD_STATUS = Object.freeze({
  'self-report': 'completed',
  organizer: 'completed',
  evidence: 'pending',
});

/* ----------------------------------------------------------- the catalog --- */

/**
 * The published definitions. Six are available now; two are examples that
 * illustrate richer formats and can never be started as real offers.
 *
 * `html` is the reader-facing body; `summary` is the one-line preview. All of
 * it is public. `restrictions.start` decides who may begin an instance, and
 * `requirements` carries the acknowledgements the store must collect.
 */
export const LEARNING_DEFINITIONS = Object.freeze([
  {
    id: 'Breath',
    title: 'Breath',
    summary: 'A few minutes of deliberate breathing, alone, whenever you need it.',
    html: '<p>Return to the breath as a small, repeatable practice. No equipment, no audience.</p>',
    curriculumIds: ['orientation'],
    subjectId: 'attention',
    formatId: 'practice',
    participation: 'individual',
    setting: 'independent',
    facilitation: 'self-directed',
    support: 'optional',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'habit',
    completionMethods: ['self-report'],
    requirements: [],
    materials: [],
    duration: '3–10 minutes',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'Movement',
    title: 'Movement',
    summary: 'Move the body on your own terms and notice what changes.',
    html: '<p>Walk, stretch, or train. The point is attention to the body, not performance.</p>',
    curriculumIds: ['orientation'],
    subjectId: 'attention',
    formatId: 'practice',
    participation: 'individual',
    setting: 'independent',
    facilitation: 'self-directed',
    support: 'optional',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'habit',
    completionMethods: ['self-report'],
    requirements: [],
    materials: [],
    duration: '10–40 minutes',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'Money check-in',
    title: 'Money check-in',
    summary: 'A short, private look at your relationship with money this month.',
    html: '<p>Review what came in, what went out, and how you felt about it. Nothing is shared.</p>',
    curriculumIds: ['orientation'],
    subjectId: 'practice',
    formatId: 'reflection',
    participation: 'individual',
    setting: 'independent',
    facilitation: 'self-directed',
    support: 'recommended',
    suitability: ['adults'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'habit',
    completionMethods: ['self-report'],
    requirements: [
      { kind: 'recommendation', text: 'Set aside a quiet ten minutes.', key: 'quiet-time' },
    ],
    materials: ['A way to see your recent transactions'],
    duration: '10–20 minutes',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'Orientation#what-brought-you-here',
    title: 'Orientation — What brought you here?',
    summary: 'Name what you are looking for before you begin.',
    html: '<p>Write, in a sentence or two, what brought you to the Institute and what you hope to find.</p>',
    curriculumIds: ['orientation'],
    subjectId: 'orientation',
    formatId: 'reflection',
    participation: 'individual',
    setting: 'independent',
    facilitation: 'self-directed',
    support: 'recommended',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'one-off',
    completionMethods: ['self-report'],
    requirements: [],
    materials: [],
    duration: '5–15 minutes',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'listening-exchange',
    title: 'Listening exchange',
    summary: 'Two people take turns being heard, without advice or interruption.',
    html: '<p>Pair up. One speaks for a fixed time while the other only listens; then swap.</p>',
    curriculumIds: ['orientation', 'community'],
    subjectId: 'conversation',
    formatId: 'exchange',
    participation: 'peer-to-peer',
    setting: 'independent',
    facilitation: 'peer-led',
    support: 'recommended',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'session',
    completionMethods: ['self-report', 'evidence'],
    requirements: [
      { kind: 'recommendation', text: 'Agree on a time and a turn length first.', key: 'agree-turn' },
    ],
    materials: ['A timer'],
    duration: '30–60 minutes',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'community-observation-project',
    title: 'Community observation project',
    summary: 'Observe one place or practice over time and record what you notice.',
    html: '<p>Choose a community setting, observe it more than once, and keep notes across visits.</p>',
    curriculumIds: ['community'],
    subjectId: 'community',
    formatId: 'project',
    participation: 'individual',
    setting: 'community',
    facilitation: 'self-directed',
    support: 'recommended',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'independent',
    access: 'public',
    lifecycle: 'project',
    completionMethods: ['self-report', 'evidence'],
    requirements: [
      { kind: 'recommendation', text: 'Tell someone where you are going.', key: 'tell-someone' },
      { kind: 'warning', text: 'Respect the privacy of the people you observe.', key: 'privacy' },
    ],
    materials: ['A notebook'],
    duration: 'A few sessions over weeks',
    availability: 'available',
    restrictions: { start: 'public', qualificationIds: [] },
  },
  {
    id: 'community-workshop',
    title: 'Community workshop',
    summary: 'Example: an educator-led workshop for a group, in a classroom or club.',
    html: '<p>This is an example definition. It shows how an organized, educator-led session reads; it cannot be started as a real offer yet.</p>',
    curriculumIds: ['community'],
    subjectId: 'community',
    formatId: 'workshop',
    participation: 'group',
    setting: 'classroom',
    facilitation: 'educator-led',
    support: 'required',
    suitability: ['anyone'],
    qualificationIds: [],
    coordination: 'organized',
    access: 'public',
    lifecycle: 'event',
    completionMethods: ['organizer'],
    requirements: [
      { kind: 'requirement', text: 'An educator-organizer must run this session.', key: 'educator-organizer' },
    ],
    materials: ['A room and seating'],
    duration: 'Half a day',
    availability: 'example',
    restrictions: { start: 'organizer', qualificationIds: [] },
  },
  {
    id: 'vitruvian-field-visit',
    title: 'Vitruvian field visit',
    summary: 'Example: a specialist-led visit to a partner site.',
    html: '<p>This is an example definition. It shows a restricted, specialist-led visit; it cannot be started as a real offer yet.</p>',
    curriculumIds: ['community'],
    subjectId: 'community',
    formatId: 'visit',
    participation: 'group',
    setting: 'community',
    facilitation: 'specialist-led',
    support: 'required',
    suitability: ['adults'],
    qualificationIds: ['site-access'],
    coordination: 'organized',
    access: 'restricted',
    lifecycle: 'event',
    completionMethods: ['organizer'],
    requirements: [
      { kind: 'requirement', text: 'A site-access qualification is required.', key: 'site-access' },
    ],
    materials: [],
    duration: 'A day',
    availability: 'example',
    restrictions: { start: 'organizer', qualificationIds: ['site-access'] },
  },
]);

export const LEARNING_DEFINITION_BY_ID = Object.freeze(
  Object.fromEntries(LEARNING_DEFINITIONS.map((definition) => [definition.id, definition])),
);

/** A lookup over any definition list, so callers can pass their own catalog. */
export function createDefinitionIndex(definitions = LEARNING_DEFINITIONS) {
  const byId = new Map();
  for (const definition of definitions ?? []) {
    if (definition?.id) byId.set(definition.id, definition);
  }
  return {
    get: (id) => byId.get(id) ?? null,
    has: (id) => byId.has(id),
    list: () => [...byId.values()],
  };
}

/* ----------------------------------------------------------- definitions --- */

/** Returns a list of problems; an empty list means the definition is well formed. */
export function validateDefinition(definition) {
  const problems = [];
  const need = (condition, message) => { if (!condition) problems.push(message); };
  need(definition && typeof definition === 'object', 'A definition must be an object.');
  if (!definition || typeof definition !== 'object') return problems;

  need(typeof definition.id === 'string' && definition.id.length > 0, 'A definition needs an id.');
  need(typeof definition.title === 'string' && definition.title.length > 0, 'A definition needs a title.');
  need(AVAILABILITIES.includes(definition.availability), 'Availability must be available or example.');
  need(PARTICIPATION_KINDS.includes(definition.participation), 'Unknown participation kind.');
  need(SETTINGS.includes(definition.setting), 'Unknown setting.');
  need(FACILITATIONS.includes(definition.facilitation), 'Unknown facilitation.');
  need(SUPPORTS.includes(definition.support), 'Unknown support level.');
  need(COORDINATIONS.includes(definition.coordination), 'Unknown coordination.');
  need(ACCESS_LEVELS.includes(definition.access), 'Unknown access level.');
  need(LIFECYCLES.includes(definition.lifecycle), 'Unknown lifecycle.');
  need(Array.isArray(definition.completionMethods) && definition.completionMethods.length > 0, 'A definition needs at least one completion method.');
  for (const method of definition.completionMethods ?? []) {
    need(COMPLETION_METHODS.includes(method), `Unknown completion method: ${method}.`);
  }
  const restrictions = definition.restrictions ?? {};
  need(RESTRICTION_STARTS.includes(restrictions.start), 'Unknown restriction start.');
  need(Array.isArray(restrictions.qualificationIds), 'Restriction qualificationIds must be an array.');
  return problems;
}

/* --------------------------------------------------------------- profiles --- */

export function defaultLearningProfile(accountId) {
  return { accountId: accountId ?? null, accountType: 'learner', roles: [], qualifications: [] };
}

/** True only for an educator-organizer: the one account type that may organize. */
export function canOrganize(profile) {
  return profile?.accountType === 'educator-organizer';
}

/**
 * Merge a profile edit over the current profile. Roles are limited to the
 * self-selectable set and qualifications are never self-granted: an account may
 * only keep qualifications it already holds.
 */
export function normalizeProfileInput(input = {}, current = defaultLearningProfile(null)) {
  const accountType = input.accountType ?? current.accountType;
  const roles = input.roles ?? current.roles ?? [];
  requireLearning(ACCOUNT_TYPES.includes(accountType), 'Choose learner or educator-organizer.', 'VALIDATION');
  requireLearning(Array.isArray(roles), 'Roles must be a list.', 'VALIDATION');

  const reserved = roles.filter((role) => RESERVED_ROLES.includes(role));
  requireLearning(reserved.length === 0, 'Admin and reviewer roles are reserved and cannot be self-granted.', 'FORBIDDEN');
  const unknown = roles.filter((role) => !SELF_SELECTABLE_ROLES.includes(role));
  requireLearning(unknown.length === 0, `Unknown role: ${unknown[0] ?? ''}.`, 'VALIDATION');

  if (input.qualifications !== undefined) {
    const held = qualificationIdsOf(current);
    const granted = (input.qualifications ?? []).every((entry) => {
      const qualificationId = typeof entry === 'string' ? entry : entry?.id;
      return held.has(qualificationId);
    });
    requireLearning(granted, 'Qualifications are issued, not self-granted.', 'FORBIDDEN');
  }

  return {
    accountId: current.accountId ?? null,
    accountType,
    roles: [...new Set(roles)],
    qualifications: [...new Set(current.qualifications ?? [])],
  };
}

/** The qualification ids a profile holds, tolerating objects or bare strings. */
export function qualificationIdsOf(profile) {
  return new Set((profile?.qualifications ?? []).map((entry) => (typeof entry === 'string' ? entry : entry?.id)));
}

/* ------------------------------------------------------------------ start --- */

/**
 * Decide whether an account may start or organize an instance of a definition.
 * Enforced here for the reader's benefit and again in the store and database.
 */
export function checkInstanceStart(definition, {
  accountId = null,
  organizerId = null,
  profile = null,
  acknowledgedRequirements = [],
} = {}) {
  requireLearning(definition, 'That activity does not exist.', 'NOT_FOUND');
  requireLearning(definition.availability === 'available', 'This is an example activity and cannot be started.', 'FORBIDDEN');

  const restrictions = definition.restrictions ?? { start: 'public', qualificationIds: [] };
  const requiredQualifications = new Set([
    ...(restrictions.qualificationIds ?? []),
    ...(definition.qualificationIds ?? []),
  ]);

  if (restrictions.start === 'account' || restrictions.start === 'organizer') {
    requireLearning(Boolean(accountId), 'Sign in to start this activity.', 'FORBIDDEN');
  }
  if (organizerId) {
    requireLearning(accountId === organizerId, 'Only the organizer may create an organized instance.', 'FORBIDDEN');
    requireLearning(canOrganize(profile), 'An educator-organizer account is required to organize.', 'FORBIDDEN');
  }
  if (restrictions.start === 'organizer') {
    requireLearning(Boolean(organizerId), 'This activity must be organized by an educator-organizer.', 'FORBIDDEN');
  }

  const held = qualificationIdsOf(profile);
  for (const qualificationId of requiredQualifications) {
    requireLearning(held.has(qualificationId), 'A required qualification is missing.', 'FORBIDDEN');
  }

  for (const requirement of definition.requirements ?? []) {
    if (requirement.kind !== 'requirement') continue;
    const key = requirement.key ?? requirement.text;
    requireLearning(
      acknowledgedRequirements.includes(key),
      `Acknowledge before starting: ${requirement.text}`,
      'ACKNOWLEDGEMENT_REQUIRED',
    );
  }
  return true;
}

/* ------------------------------------------------------------- instances --- */

export function isInstanceState(value) {
  return INSTANCE_STATES.includes(value);
}

export function assertStateTransition(from, to) {
  requireLearning(isInstanceState(from) && isInstanceState(to), 'Unknown instance state.', 'VALIDATION');
  requireLearning(
    to === from || (INSTANCE_TRANSITIONS[from] ?? []).includes(to),
    `An instance cannot move from ${from} to ${to}.`,
    'INVALID_TRANSITION',
  );
  return to;
}

/* --------------------------------------------------------- participations --- */

export function completionStatusFor(method) {
  requireLearning(COMPLETION_METHODS.includes(method), 'Unknown completion method.', 'VALIDATION');
  return METHOD_STATUS[method];
}

export function isParticipationStatus(value) {
  return PARTICIPATION_STATUSES.includes(value);
}

/** Only an absolute http(s) URL is stored; anything else is refused. */
export function normalizeArtifactUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new LearningError('An artifact link must be a full http(s) URL.', 'VALIDATION');
  }
  requireLearning(url.protocol === 'http:' || url.protocol === 'https:', 'An artifact link must be http(s).', 'VALIDATION');
  return url.href;
}

/**
 * Credentials are derived, never asserted. Only a completed or verified
 * participation produces one; a pending or changes-requested record does not.
 */
export function deriveCredentials(participations = []) {
  return participations
    .filter((record) => record.status === 'completed' || record.status === 'verified')
    .map((record) => ({
      participationId: record.id,
      instanceId: record.instanceId,
      definitionId: record.definitionId,
      status: record.status,
      method: record.method,
      createdAt: record.createdAt,
    }));
}

/** The acknowledgement keys a definition's requirements demand. */
export function requiredAcknowledgements(definition) {
  return (definition?.requirements ?? [])
    .filter((requirement) => requirement.kind === 'requirement')
    .map((requirement) => requirement.key ?? requirement.text);
}
