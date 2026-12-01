/**
 * me-ui.js — the personal (Me) identity region of the account page.
 *
 * This is the reader's own account: the type of account they hold, the roles
 * they chose for themselves, the qualifications issued to them, and the
 * credentials their completed or verified participation has produced. It sits
 * above the portfolio and activity history the account page already renders,
 * and it never repeats them.
 *
 * Two rules hold the region together. A credential is a derived record of
 * completed or verified participation, never a claim inferred from a role or a
 * qualification. And a store failure is shown where it happened: nothing here
 * throws into the page.
 */
import {
  el, button, section, facts, badge, caption, formatDate, field, checkbox, showEmpty,
} from './ui-kit.js';
import { ACCOUNT_TYPES, SELF_SELECTABLE_ROLES } from './learning-model.js';

const ACCOUNT_TYPE_LABELS = Object.freeze({
  learner: 'Learner',
  'educator-organizer': 'Educator / organizer',
});

const STATUS_LABELS = Object.freeze({
  completed: 'Completed',
  verified: 'Verified',
  pending: 'Pending',
  changes_requested: 'Changes requested',
});

const METHOD_LABELS = Object.freeze({
  'self-report': 'Self-report',
  evidence: 'Evidence',
  organizer: 'Organizer',
});

/** The status order the credential counts are read in. */
const STATUS_ORDER = Object.freeze(['completed', 'verified', 'pending', 'changes_requested']);

/** A readable word from an identifier: `educator-organizer` -> `Educator organizer`. */
function humanise(value) {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim();
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A qualification entry as text: a bare string, or an object's label or id. */
function qualificationLabel(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') return entry.label ?? entry.id ?? '';
  return '';
}

/**
 * Derive the credential view from a list of participations.
 *
 * Only a `completed` or `verified` record produces a credential. `pending` and
 * `changes_requested` are counted, so a reader can see work still in review,
 * but they are never presented as a credential.
 */
export function summarizeParticipations(participations = [], definitions = []) {
  const list = Array.isArray(participations)
    ? participations.filter((record) => record && typeof record === 'object')
    : [];
  const titles = new Map();
  for (const definition of Array.isArray(definitions) ? definitions : []) {
    if (definition?.id) titles.set(definition.id, definition.title ?? definition.id);
  }

  const counts = { completed: 0, verified: 0, pending: 0, changes_requested: 0 };
  const credentials = [];
  for (const record of list) {
    if (Object.hasOwn(counts, record.status)) counts[record.status] += 1;
    if (record.status !== 'completed' && record.status !== 'verified') continue;
    credentials.push({
      participationId: record.id,
      instanceId: record.instanceId,
      definitionId: record.definitionId,
      title: titles.get(record.definitionId) ?? record.definitionId,
      status: record.status,
      method: record.method,
      createdAt: record.createdAt,
    });
  }

  return { ...counts, total: list.length, credentials };
}

/**
 * The identity facts shown above the controls: account type, self-selected
 * roles, and issued qualifications. Empty lists read as `None yet` rather than
 * as a blank or a zero.
 */
export function identityFacts(profile = {}, definitions = []) {
  void definitions;
  const source = profile && typeof profile === 'object' ? profile : {};
  const accountType = source.accountType ?? 'learner';
  const roles = Array.isArray(source.roles) ? source.roles : [];
  const qualifications = Array.isArray(source.qualifications) ? source.qualifications : [];

  return [
    ['Account type', ACCOUNT_TYPE_LABELS[accountType] ?? humanise(accountType)],
    ['Roles', roles.length ? roles.map(humanise).join(', ') : 'None yet'],
    ['Qualifications', qualifications.length ? qualifications.map(qualificationLabel).join(', ') : 'None yet'],
  ];
}

/**
 * Build the Me region. `learning` is the learning store; `accountId()` and
 * `account()` read the current session. Every store call is caught and shown as
 * an inline `page-error`, and a successful edit announces, notifies and
 * refreshes.
 */
export function createMeUi({
  learning,
  definitions = [],
  accountId = () => null,
  account = () => null,
  announce = () => {},
  openView = () => {},
  onChange = () => {},
} = {}) {
  let host = null;
  let errorNode = null;
  let destroyed = false;

  /** Settle a store promise into `{ value, error }` so nothing throws. */
  async function capture(promise) {
    try {
      return { value: await promise, error: null };
    } catch (error) {
      return { value: null, error };
    }
  }

  function setError(error) {
    if (!errorNode) return;
    errorNode.textContent = error?.message ?? 'Something went wrong.';
  }

  /** Persist a profile edit, then announce, notify and refresh on success. */
  async function commit(message, patch) {
    if (!host || destroyed) return;
    try {
      await learning.saveProfile(accountId(), patch);
    } catch (error) {
      setError(error);
      return;
    }
    announce(message);
    onChange();
    await refresh();
  }

  function buildIdentity(profile, signedIn) {
    const node = section('Identity', 'page-section me-identity');
    const acct = account();
    const rows = identityFacts(profile, definitions);
    if (acct) {
      if (acct.email) rows.push(['Email', acct.email]);
      const displayName = acct.displayName ?? acct.name;
      if (displayName) rows.push(['Display name', displayName]);
    }
    node.append(facts(rows));

    const currentType = profile?.accountType ?? 'learner';
    const currentRoles = Array.isArray(profile?.roles) ? profile.roles : [];
    const typeFieldset = el('fieldset', 'page-field');
    typeFieldset.append(el('legend', 'page-label', 'Account type'));
    const typeControls = ACCOUNT_TYPES.map((type) => {
      const built = field({
        id: `me-account-type-${type}`,
        label: ACCOUNT_TYPE_LABELS[type] ?? humanise(type),
        type: 'radio',
      });
      built.control.name = 'me-account-type';
      built.control.value = type;
      built.control.checked = currentType === type;
      typeFieldset.append(built.wrap);
      return { type, control: built.control };
    });
    node.append(typeFieldset);

    const readType = () => typeControls.find((entry) => entry.control.checked)?.type ?? currentType;
    const rolesFieldset = el('fieldset', 'page-field me-roles');
    rolesFieldset.append(el('legend', 'page-label', 'Roles'));
    const roleControls = SELF_SELECTABLE_ROLES.map((role) => {
      const built = checkbox({
        id: `me-role-${role}`,
        label: humanise(role),
        checked: currentRoles.includes(role),
      });
      built.wrap.classList.add('me-role-row');
      built.control.value = role;
      rolesFieldset.append(built.wrap);
      return { role, control: built.control };
    });
    const readRoles = () => roleControls.filter((entry) => entry.control.checked).map((entry) => entry.role);
    for (const { control } of roleControls) {
      control.addEventListener('change', () => commit('Roles saved.', { accountType: readType(), roles: readRoles() }));
    }
    for (const { control } of typeControls) {
      control.addEventListener('change', () => commit('Account type saved.', { accountType: readType(), roles: readRoles() }));
    }
    node.append(rolesFieldset);

    node.append(caption(
      'Admin and reviewer roles are reserved and cannot be self-selected. Qualifications are issued rather than self-selected, and organizer vetting is deferred.',
      'page-caption me-disclosure',
    ));
    if (!signedIn) {
      node.append(caption('You are signed out. The records below belong to this browser.', 'page-caption me-disclosure'));
      node.append(caption(learning?.guestDisclosure ?? '', 'page-caption me-disclosure'));
    }
    return node;
  }

  function buildCredentials(participations) {
    const node = section('Credentials', 'page-section me-credentials');
    const summary = summarizeParticipations(participations ?? [], definitions);

    const list = el('ul', 'me-credential-list');
    if (summary.credentials.length) {
      for (const credential of summary.credentials) {
        const item = el('li', 'me-credential');
        item.append(el('span', 'me-credential-title', credential.title));
        item.append(badge(
          STATUS_LABELS[credential.status] ?? humanise(credential.status),
          `activity-status activity-status-${credential.status}`,
        ));
        const meta = [
          METHOD_LABELS[credential.method] ?? humanise(credential.method),
          formatDate(credential.createdAt),
        ].filter(Boolean).join(' · ');
        item.append(el('span', 'me-credential-meta', meta));
        list.append(item);
      }
      node.append(list);
    } else {
      showEmpty(list, 'Nothing completed yet.');
      node.append(list);
    }

    const counts = el('div', 'me-counts');
    for (const status of STATUS_ORDER) {
      counts.append(badge(
        `${STATUS_LABELS[status]} ${summary[status]}`,
        `activity-status activity-status-${status}`,
      ));
    }
    node.append(counts);
    node.append(caption(
      'A credential records completed or verified participation. It is never inferred from a role or a qualification.',
      'page-caption',
    ));
    return node;
  }

  function buildActivities(instances) {
    const node = section('Your activities', 'page-section me-activity-summary');
    const list = Array.isArray(instances) ? instances : [];
    const planned = list.filter((instance) => instance?.state === 'planned').length;
    const active = list.filter((instance) => instance?.state === 'active').length;
    node.append(caption(
      `You have ${planned} planned and ${active} active ${planned + active === 1 ? 'instance' : 'instances'}.`,
      'page-caption',
    ));
    const actions = el('div', 'page-actions');
    const open = button('View your activities', 'page-button page-button-secondary');
    open.addEventListener('click', () => openView('activities'));
    actions.append(open);
    node.append(actions);
    return node;
  }

  async function render() {
    if (!host || destroyed) return;
    const id = accountId();
    const [participations, instances, profile] = await Promise.all([
      capture(learning.listParticipations({ accountId: id })),
      capture(learning.listInstances({ accountId: id })),
      capture(learning.getProfile(id)),
    ]);

    const fallbackProfile = { accountType: 'learner', roles: [], qualifications: [] };
    const fragment = document.createDocumentFragment();
    fragment.append(buildIdentity(profile.value ?? fallbackProfile, Boolean(id)));
    fragment.append(buildCredentials(participations.value));
    fragment.append(buildActivities(instances.value));

    errorNode = el('p', 'page-error');
    errorNode.setAttribute('role', 'alert');
    fragment.append(errorNode);
    const firstError = participations.error ?? instances.error ?? profile.error;
    if (firstError) setError(firstError);

    host.replaceChildren(fragment);
  }

  /** Read the store and draw the region. The caller owns the container. */
  async function mount(container) {
    if (!container) return;
    host = container;
    await render();
  }

  /** Re-read the store and draw again, e.g. after the session changes. */
  async function refresh() {
    await render();
  }

  /** Clear the region and stop drawing into it. */
  function destroy() {
    destroyed = true;
    if (host) host.replaceChildren();
    host = null;
    errorNode = null;
  }

  return { mount, refresh, destroy };
}
