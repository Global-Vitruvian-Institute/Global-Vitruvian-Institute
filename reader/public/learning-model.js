/** Pure learning rules. Published Markdown, not this module, owns the catalog. */
export class LearningError extends Error {
  constructor(message, code = 'VALIDATION', options = {}) {
    super(message); this.name = 'LearningError'; this.code = code; this.cause = options.cause;
  }
}
export function requireLearning(condition, message, code = 'VALIDATION') {
  if (!condition) throw new LearningError(message, code);
}
export const ACCOUNT_TYPES = Object.freeze(['learner', 'educator-organizer']);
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
export const INSTANCE_TRANSITIONS = Object.freeze({ planned: ['active', 'cancelled'], active: ['completed', 'cancelled'], completed: [], cancelled: [] });
export const METHOD_STATUS = Object.freeze({ 'self-report': 'completed', evidence: 'pending', organizer: 'pending' });
// Compatibility exports: intentionally empty. Callers must supply the published catalog.
export const LEARNING_DEFINITIONS = Object.freeze([]);
export const LEARNING_DEFINITION_BY_ID = Object.freeze({});
export function createDefinitionIndex(definitions = []) {
  const byId = new Map();
  for (const definition of definitions ?? []) if (definition?.id) byId.set(definition.id, definition);
  return { get: id => byId.get(id) ?? null, has: id => byId.has(id), list: () => [...byId.values()] };
}
export function validateDefinition(definition) {
  const problems = [];
  const need = (ok, message) => { if (!ok) problems.push(message); };
  if (!definition || typeof definition !== 'object') return ['A definition must be an object.'];
  for (const key of ['id', 'title']) need(typeof definition[key] === 'string' && definition[key].length > 0, `A definition needs ${key}.`);
  for (const [key, values] of Object.entries({ availability: AVAILABILITIES, participation: PARTICIPATION_KINDS, setting: SETTINGS, facilitation: FACILITATIONS, support: SUPPORTS, coordination: COORDINATIONS, access: ACCESS_LEVELS, lifecycle: LIFECYCLES })) need(values.includes(definition[key]), `Unknown ${key}.`);
  need(Array.isArray(definition.completionMethods) && definition.completionMethods.length > 0 && definition.completionMethods.every(m => COMPLETION_METHODS.includes(m)), 'Invalid completion methods.');
  need(RESTRICTION_STARTS.includes(definition.restrictions?.start), 'Unknown restriction start.');
  need(Array.isArray(definition.restrictions?.qualificationIds), 'Restriction qualificationIds must be an array.');
  return problems;
}
export function defaultLearningProfile(accountId) {
  return { accountId: accountId ?? null, accountType: 'learner', roles: [], qualifications: [] };
}
// Either self-selected account type or a self-selected learning role conveys capability.
export function canOrganize(profile) {
  return profile?.accountType === 'educator-organizer' || (profile?.roles ?? []).some(r => SELF_SELECTABLE_ROLES.includes(r));
}
export function qualificationIdsOf(profile) {
  return new Set((profile?.qualifications ?? []).map(q => typeof q === 'string' ? q : q?.id));
}
export function normalizeProfileInput(input = {}, current = defaultLearningProfile(null)) {
  const accountType = input.accountType ?? current.accountType;
  const roles = input.roles ?? current.roles ?? [];
  requireLearning(ACCOUNT_TYPES.includes(accountType), 'Choose learner or educator-organizer.');
  requireLearning(Array.isArray(roles), 'Roles must be a list.');
  requireLearning(!roles.some(r => RESERVED_ROLES.includes(r)), 'Admin and reviewer roles are reserved.', 'FORBIDDEN');
  requireLearning(roles.every(r => SELF_SELECTABLE_ROLES.includes(r)), 'Unknown role.');
  if (input.qualifications !== undefined) {
    requireLearning(Array.isArray(input.qualifications), 'Qualifications must be a list.');
    requireLearning(input.qualifications.every(q => qualificationIdsOf(current).has(typeof q === 'string' ? q : q?.id)), 'Qualifications are issued, not self-granted.', 'FORBIDDEN');
  }
  return { accountId: current.accountId ?? null, accountType, roles: [...new Set(roles)], qualifications: [...(current.qualifications ?? [])] };
}
export function requiredAcknowledgements(definition) {
  return (definition?.requirements ?? []).filter(r => r.kind === 'requirement').map(r => r.key ?? r.text);
}
export function checkInstanceStart(definition, { accountId = null, organizerId = null, profile = null, acknowledgedRequirements = [] } = {}) {
  requireLearning(definition, 'That activity does not exist.', 'NOT_FOUND');
  requireLearning(definition.availability === 'available', 'This is an example activity and cannot be started.', 'FORBIDDEN');
  const start = definition.restrictions?.start ?? 'public';
  requireLearning(RESTRICTION_STARTS.includes(start), 'Unknown start restriction.');
  // Restricted admission has no allowlist policy yet; an account is not admission.
  requireLearning(definition.access === 'public', 'Restricted activity admission is not configured.', 'FORBIDDEN');
  if (start !== 'public') requireLearning(accountId, 'Sign in to start this activity.', 'FORBIDDEN');
  if (organizerId) {
    requireLearning(accountId === organizerId && canOrganize(profile), 'Only a self-selected educator/organizer may organize for themselves.', 'FORBIDDEN');
  }
  if (start === 'organizer') requireLearning(organizerId, 'This activity requires an organizer.', 'FORBIDDEN');
  // Qualifications remain metadata. Formal qualification gating is deferred.
  requireLearning(Array.isArray(acknowledgedRequirements), 'Acknowledgements must be a list.');
  for (const key of requiredAcknowledgements(definition)) requireLearning(acknowledgedRequirements.includes(key), `Acknowledge before starting: ${key}`, 'ACKNOWLEDGEMENT_REQUIRED');
  return true;
}
export function isInstanceState(value) { return INSTANCE_STATES.includes(value); }
export function assertStateTransition(from, to) {
  requireLearning(isInstanceState(from) && isInstanceState(to), 'Unknown instance state.');
  requireLearning(to === from || INSTANCE_TRANSITIONS[from].includes(to), `An instance cannot move from ${from} to ${to}.`, 'INVALID_TRANSITION');
  return to;
}
export function completionStatusFor(method) {
  requireLearning(COMPLETION_METHODS.includes(method), 'Unknown completion method.'); return METHOD_STATUS[method];
}
export function isParticipationStatus(value) { return PARTICIPATION_STATUSES.includes(value); }
export function normalizeArtifactUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  let url;
  try { url = new URL(String(value)); } catch { throw new LearningError('An artifact link must be a full http(s) URL.'); }
  requireLearning(['http:', 'https:'].includes(url.protocol), 'An artifact link must be http(s).');
  return url.href;
}
export function deriveCredentials(participations = []) {
  return participations.filter(r => r.status === 'completed' || r.status === 'verified').map(r => ({ participationId: r.id, instanceId: r.instanceId, definitionId: r.definitionId, status: r.status, method: r.method, createdAt: r.createdAt }));
}
