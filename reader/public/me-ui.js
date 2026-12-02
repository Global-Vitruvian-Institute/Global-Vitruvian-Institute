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
  el, button, section, facts, badge, caption, formatDate, checkbox,
} from './ui-kit.js';
import { ACCOUNT_TYPES, SELF_SELECTABLE_ROLES } from './learning-model.js';
import { trackerStatus } from './activities-ui.js';

const ACCOUNT_TYPE_LABELS = Object.freeze({
  learner: 'Learner',
  'educator-organizer': 'Educator / organizer',
});

const STATUS_LABELS = Object.freeze({
  completed: 'Self-reported completion',
  verified: 'Verified participation',
  pending: 'Awaiting verification',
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
  let destroyed = false;
  let generation = 0;

  /** Settle a store promise into `{ value, error }` so nothing throws. */
  async function capture(promise) {
    try {
      return { value: await promise, error: null };
    } catch (error) {
      return { value: null, error };
    }
  }

  function buildIdentity(profile, signedIn, id, token) {
    const node = section('Account', 'page-section me-identity');
    const acct = account();
    const rows = identityFacts(profile, definitions);
    if (acct) {
      if (acct.email) rows.push(['Email', acct.email]);
      const displayName = acct.displayName ?? acct.name;
      if (displayName) rows.push(['Display name', displayName]);
    }
    node.append(facts(rows.filter(([label]) => label !== 'Qualifications')));
    if (!signedIn) {
      node.append(caption('Sign in using the account controls below to choose an organizing role. Guest learning stays in this browser until imported.'));
      if (learning.guestDisclosure) node.append(caption(learning.guestDisclosure));
      return node;
    }
    const editor = el('details', 'me-profile-editor');
    editor.append(el('summary', 'page-label', 'Edit account type and roles'));
    const form = el('form');

    const currentType = profile?.accountType ?? 'learner';
    const currentRoles = Array.isArray(profile?.roles) ? profile.roles : [];
    const typeFieldset = el('fieldset', 'page-field');
    typeFieldset.append(el('legend', 'page-label', 'Account type'));
    const typeControls = ACCOUNT_TYPES.map((type) => {
      const row = el('label', 'page-checkbox');
      const control = document.createElement('input');
      control.id = `me-account-type-${type}`;
      control.type = 'radio';
      control.name = 'me-account-type';
      control.value = type;
      control.checked = currentType === type;
      row.append(control, document.createTextNode(ACCOUNT_TYPE_LABELS[type] ?? humanise(type)));
      typeFieldset.append(row);
      return { type, control };
    });
    form.append(typeFieldset);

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
    form.append(rolesFieldset, caption('Account type and roles are self-selected. Educators and organizers use the same learning activities as learners.'));
    const error = el('p', 'page-error');
    error.setAttribute('role', 'alert');
    const save = button('Save account type and roles');
    save.type = 'submit';
    let busy = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || destroyed || token !== generation || accountId() !== id) return;
      busy = true;
      save.disabled = true;
      error.textContent = '';
      try {
        await learning.saveProfile(id, { accountType: readType(), roles: readRoles() });
        if (destroyed || token !== generation || accountId() !== id) return;
        announce('Account type and roles saved.');
        await refresh();
        if (!destroyed && accountId() === id) {
          host?.querySelector('.me-profile-editor > summary')?.focus?.({ preventScroll: true });
          onChange();
        }
      } catch (failure) {
        if (token === generation && accountId() === id) error.textContent = failure?.message ?? 'Account changes could not be saved.';
      } finally { busy = false; save.disabled = false; }
    });
    form.append(error, save);
    editor.append(form);
    node.append(editor);
    return node;
  }

  function buildCredentials(participations, instances = []) {
    const node = section('Credentials', 'page-section me-credentials');
    const known = new Set(definitions.map(definition => definition.id));
    const historical = (instances ?? []).filter(instance => !known.has(instance.definitionId))
      .map(instance => ({ id: instance.definitionId, title: instance.title }));
    const summary = summarizeParticipations(participations ?? [], [...definitions, ...historical]);

    const list = el('ul', 'me-credential-list');
    if (summary.credentials.length) {
      for (const credential of summary.credentials) {
        const item = el('li', 'me-credential');
        const title = el('a', 'me-credential-title', credential.title);
        title.href = `./?view=activities&instance=${encodeURIComponent(credential.instanceId)}`;
        item.append(title);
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
      node.append(caption('No completion credentials yet. Completed self-reports and verified participation appear here.', 'page-empty'));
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
      'Self-reported completion is not verified participation. These records do not claim official accreditation.',
      'page-caption',
    ));
    return node;
  }

  function buildQualifications(profile) {
    const node = section('Qualifications and badges', 'page-section me-qualifications');
    const qualifications = Array.isArray(profile?.qualifications) ? profile.qualifications : [];
    if (qualifications.length) {
      const list = el('ul');
      for (const entry of qualifications) list.append(el('li', '', qualificationLabel(entry)));
      node.append(list);
    } else node.append(caption('No qualifications recorded.'));
    node.append(caption('No badges are available in this view. Qualifications are separate from activity completion and self-selected roles.'));
    return node;
  }

  function buildActivities(instances, participations = []) {
    const node = section('Your activities', 'page-section me-activity-summary');
    const list = Array.isArray(instances) ? instances : [];
    const records = new Map((participations ?? []).map(record => [record.instanceId, record]));
    const planned = list.filter(instance => trackerStatus(instance, records.get(instance.id)) === 'planned').length;
    const active = list.filter(instance => trackerStatus(instance, records.get(instance.id)) === 'active').length;
    node.append(caption(
      `You have ${planned} planned and ${active} active ${planned + active === 1 ? 'instance' : 'instances'}.`,
      'page-caption',
    ));
    const actions = el('div', 'page-actions');
    const open = button('View your activities', 'page-button page-button-secondary');
    open.addEventListener('click', () => openView('activities', { section: 'my-activities' }));
    actions.append(open);
    node.append(actions);
    return node;
  }

  async function render() {
    if (!host || destroyed) return;
    const id = accountId();
    const token = ++generation;
    const container = host;
    container.replaceChildren();
    const [participations, instances, profile, guestInstances] = await Promise.all([
      capture(learning.listParticipations({ accountId: id })),
      capture(learning.listInstances({ accountId: id })),
      capture(learning.getProfile(id)),
      id && typeof learning.importGuest === 'function' ? capture(learning.listInstances({ accountId: null })) : { value: [] },
    ]);

    if (destroyed || token !== generation || accountId() !== id || host !== container) return;
    const fallbackProfile = { accountType: 'learner', roles: [], qualifications: [] };
    const fragment = document.createDocumentFragment();
    fragment.append(buildCredentials(participations.value, instances.value));
    fragment.append(buildQualifications(profile.value ?? fallbackProfile));
    fragment.append(buildActivities(instances.value, participations.value));
    fragment.append(buildIdentity(profile.value ?? fallbackProfile, Boolean(id), id, token));
    if (id && guestInstances.value?.length) {
      const panel = section('Saved in this browser', 'page-section me-guest-import');
      panel.append(caption(`${guestInstances.value.length} guest activities are separate from this account. Import them to keep their plans, notes and completion records with your account.`));
      const importButton = button('Import browser activities', 'page-button-secondary');
      const message = el('p', 'page-error'); message.setAttribute('role', 'alert');
      importButton.addEventListener('click', async () => {
        if (importButton.disabled || destroyed || token !== generation || accountId() !== id) return;
        importButton.disabled = true;
        try {
          await learning.importGuest(id);
          if (destroyed || token !== generation || accountId() !== id) return;
          announce('Browser activities imported.'); await refresh();
        } catch (error) {
          if (token === generation && accountId() === id) message.textContent = error?.message ?? 'Import failed. Browser activities have been kept.';
        } finally { importButton.disabled = false; }
      });
      panel.append(importButton, message); fragment.append(panel);
    }

    const errorNode = el('p', 'page-error');
    errorNode.setAttribute('role', 'alert');
    fragment.append(errorNode);
    const firstError = participations.error ?? instances.error ?? profile.error;
    if (firstError) errorNode.textContent = firstError?.message ?? 'Account records could not be loaded.';

    container.replaceChildren(fragment);
  }

  /** Read the store and draw the region. The caller owns the container. */
  async function mount(container) {
    if (!container) return;
    destroyed = false;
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
    generation += 1;
    if (host) host.replaceChildren();
    host = null;
  }

  return { mount, refresh, destroy };
}
