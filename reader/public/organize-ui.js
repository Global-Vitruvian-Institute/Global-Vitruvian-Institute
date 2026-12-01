/**
 * organize-ui.js — the Organize page.
 *
 * A whole-page region beside the reader, built from the same ui-kit vocabulary
 * as the activity catalog. It is public: anyone may read it, and every example
 * template links to its public preview. What is *not* public is organizing
 * itself — creating and running instances, verifying completions — which needs
 * the educator/organizer account type. That type is self-selected for now;
 * vetting and qualification gates are deliberately deferred, and this page says
 * so once, plainly.
 *
 * `summarizeOrganizing` and `organizableDefinitions` are pure and importable
 * without a DOM. `createOrganizeUi` is the browser half: it reads and writes
 * through the `learning` store, renders with ui-kit helpers, and reports every
 * store error inline instead of throwing it out of `render`.
 */
import {
  ACCOUNT_TYPES,
  INSTANCE_TRANSITIONS,
  LearningError,
  SELF_SELECTABLE_ROLES,
  canOrganize,
  createDefinitionIndex,
  defaultLearningProfile,
} from './learning-model.js';
import {
  badge,
  button,
  caption,
  checkbox,
  el,
  facts,
  field,
  formatDate,
  pageTitle,
  section,
  showEmpty,
} from './ui-kit.js';

const LEDE = 'This page manages the activity instances you run. Participants meet activities through '
  + 'Activities, and organizing an instance needs the educator/organizer account type.';

const ACCOUNT_TYPE_LABELS = Object.freeze({
  learner: 'Learner',
  'educator-organizer': 'Educator / organizer',
});

const STATE_LABELS = Object.freeze({
  planned: 'Planned',
  active: 'Active',
  completed: 'Completed',
  cancelled: 'Cancelled',
});

const STATUS_LABELS = Object.freeze({
  completed: 'Completed',
  pending: 'Awaiting verification',
  verified: 'Verified',
  changes_requested: 'Changes requested',
});

/** Deterministic, locale-independent ordering by title, then id. */
function compareByTitle(a, b) {
  const left = String(a?.title ?? '');
  const right = String(b?.title ?? '');
  if (left < right) return -1;
  if (left > right) return 1;
  const leftId = String(a?.id ?? '');
  const rightId = String(b?.id ?? '');
  if (leftId < rightId) return -1;
  if (leftId > rightId) return 1;
  return 0;
}

/** A short, human label for an account id. */
function accountLabel(id) {
  return id === null || id === undefined || id === '' ? 'Unnamed account' : String(id);
}

function errorLine(message = '') {
  const node = el('p', 'page-error', message);
  node.setAttribute('role', 'alert');
  return node;
}

/** Only a LearningError's own message is shown; anything else is generic. */
function messageFor(error) {
  if (error instanceof LearningError && error.message) return error.message;
  return 'That action could not be completed.';
}

function stateBadge(state) {
  const known = Object.hasOwn(STATE_LABELS, state);
  const modifier = known ? `activity-status activity-status-${state}` : 'activity-status';
  return badge(known ? STATE_LABELS[state] : String(state ?? 'Unknown'), modifier);
}

function statusBadge(status) {
  const known = Object.hasOwn(STATUS_LABELS, status);
  const modifier = known ? `activity-status activity-status-${status}` : 'activity-status';
  return badge(known ? STATUS_LABELS[status] : String(status ?? 'Unknown'), modifier);
}

/* ------------------------------------------------------------------ pure --- */

/**
 * Count what the workspace currently holds. `byState` breaks down the four
 * instance states; `pendingVerification` counts participations awaiting a
 * decision; `participants` is the number of distinct accounts named by the
 * participations; `organizedCount` is the number of instances in the list.
 */
export function summarizeOrganizing(instances = [], participations = []) {
  const instanceList = (Array.isArray(instances) ? instances : []).filter((entry) => entry && typeof entry === 'object');
  const participationList = (Array.isArray(participations) ? participations : [])
    .filter((entry) => entry && typeof entry === 'object');

  const byState = { planned: 0, active: 0, completed: 0, cancelled: 0 };
  for (const instance of instanceList) {
    if (Object.hasOwn(byState, instance.state)) byState[instance.state] += 1;
  }

  let pendingVerification = 0;
  const accounts = new Set();
  for (const record of participationList) {
    if (record.status === 'pending') pendingVerification += 1;
    if (record.accountId !== null && record.accountId !== undefined) accounts.add(record.accountId);
  }

  return {
    byState,
    pendingVerification,
    participants: accounts.size,
    organizedCount: instanceList.length,
  };
}

/**
 * The definitions an instance can be organized from: available, not an example,
 * and either coordinated (`organized`) or naturally run as a session or event.
 * The input list is never mutated, and the result is ordered by title.
 */
export function organizableDefinitions(definitions = []) {
  const list = Array.isArray(definitions) ? definitions : [];
  return list
    .filter((definition) => definition && typeof definition === 'object')
    .filter((definition) => definition.availability === 'available')
    .filter((definition) => (
      definition.coordination === 'organized'
      || definition.lifecycle === 'event'
      || definition.lifecycle === 'session'
    ))
    .sort(compareByTitle);
}

/* ------------------------------------------------------------------- ui --- */

/**
 * Build the Organize region. Every option is a function so the caller owns the
 * session and the routing:
 *
 *   learning    the store (see learning-store.js)
 *   definitions the published catalog (bootstrap.activities)
 *   accountId   the signed-in account id, or null for a guest
 *   account     the signed-in account object, for display only
 *   announce    a polite status announcement
 *   openView    navigate to another region, e.g. openView('activities', { activity })
 *   onChange    the session/profile changed; the caller may re-sync
 */
export function createOrganizeUi({
  learning,
  definitions = [],
  accountId = () => null,
  account = () => null,
  announce = () => {},
  openView = () => {},
  onChange = () => {},
} = {}) {
  const index = createDefinitionIndex(definitions);
  const templates = (Array.isArray(definitions) ? definitions : [])
    .filter((definition) => definition && typeof definition === 'object' && definition.availability === 'example')
    .sort(compareByTitle);
  const organizable = organizableDefinitions(definitions);

  let host = null;
  let current = {};

  /** Read the profile, falling back to a default rather than throwing. */
  async function readProfile() {
    try {
      const profile = await learning.getProfile(accountId());
      return { profile: profile ?? defaultLearningProfile(accountId() ?? null), profileError: null };
    } catch (error) {
      return { profile: defaultLearningProfile(accountId() ?? null), profileError: error };
    }
  }

  function buildAccountPanel(profile, profileError) {
    const panel = section('Account type and roles', 'organize-panel');
    if (profileError) panel.append(errorLine(messageFor(profileError)));

    if (!accountId()) {
      panel.append(caption('Guest organizing is not offered. Sign in to choose an account type and roles.'));
      const actions = el('div', 'page-actions');
      const go = button('Go to account');
      go.addEventListener('click', () => openView('account'));
      actions.append(go);
      panel.append(actions);
    } else {
      const who = account();
      panel.append(facts([
        ['Signed in as', who?.displayName || who?.email || accountLabel(accountId())],
        ['Account type', ACCOUNT_TYPE_LABELS[profile.accountType] ?? profile.accountType],
        ['Roles', profile.roles?.length ? profile.roles.join(', ') : 'None selected'],
      ]));

      const typeField = el('div', 'page-field');
      const typeLabel = el('label', 'page-label', 'Account type');
      typeLabel.htmlFor = 'organize-account-type';
      const typeSelect = el('select', 'page-control');
      typeSelect.id = 'organize-account-type';
      for (const value of ACCOUNT_TYPES) {
        const option = el('option', '', ACCOUNT_TYPE_LABELS[value] ?? value);
        option.value = value;
        if (value === profile.accountType) option.selected = true;
        typeSelect.append(option);
      }
      typeField.append(typeLabel, typeSelect);
      panel.append(typeField);

      panel.append(el('p', 'page-label', 'Roles'));
      const rolesRow = el('div', 'page-actions');
      for (const role of SELF_SELECTABLE_ROLES) {
        const box = checkbox({
          id: `organize-role-${role}`,
          label: role,
          checked: (profile.roles ?? []).includes(role),
        });
        box.control.value = role;
        rolesRow.append(box.wrap);
      }
      panel.append(rolesRow);

      const errorNode = errorLine();
      const actions = el('div', 'page-actions');
      const save = button('Save account type and roles');
      save.addEventListener('click', async () => {
        errorNode.textContent = '';
        const roles = [...rolesRow.querySelectorAll('input[type="checkbox"]')]
          .filter((box) => box.checked)
          .map((box) => box.value);
        try {
          await learning.saveProfile(accountId(), { accountType: typeSelect.value, roles });
          announce('Account type and roles saved.');
          onChange();
          await refresh();
        } catch (error) {
          errorNode.textContent = messageFor(error);
        }
      });
      actions.append(save);
      panel.append(errorNode, actions);
    }

    panel.append(caption('Admin and reviewer roles are reserved and cannot be selected here. '
      + 'Organizer vetting and qualification gates are deferred.'));
    return panel;
  }

  function buildPossibilitiesPanel() {
    const panel = section('With the educator/organizer account type', 'organize-panel');
    const list = el('ul');
    for (const line of [
      'You can plan and run activity instances.',
      'You can see who has joined each instance.',
      'You can record the requirements an activity carries.',
      'You can verify each participant’s completion.',
    ]) {
      list.append(el('li', '', line));
    }
    panel.append(list);
    return panel;
  }

  function buildTemplatesPanel() {
    const panel = section('Templates and examples', 'organize-panel');
    const list = el('div', 'organize-templates');
    if (!templates.length) {
      showEmpty(list, 'No example templates are published in this catalog.');
    } else {
      for (const definition of templates) {
        const row = el('div', 'organize-row');
        row.append(el('h3', 'organize-row-title', definition.title));
        row.append(el('p', 'organize-row-meta', 'A template that cannot be started or organized.'));
        const actions = el('div', 'organize-actions');
        const preview = button('Preview', 'page-button-secondary');
        preview.addEventListener('click', () => openView('activities', { activity: definition.id }));
        actions.append(preview);
        row.append(actions);
        list.append(row);
      }
    }
    panel.append(list);
    return panel;
  }

  function buildCreatePanel() {
    const panel = section('Create an instance', 'organize-panel');
    if (!organizable.length) {
      const empty = el('div', 'organize-empty');
      showEmpty(empty, 'No published activity can be organized yet.');
      panel.append(empty);
      return panel;
    }

    const form = el('form', 'organize-form');

    const definitionField = el('div', 'page-field');
    const definitionLabel = el('label', 'page-label', 'Activity');
    definitionLabel.htmlFor = 'organize-definition';
    const definitionSelect = el('select', 'page-control');
    definitionSelect.id = 'organize-definition';
    for (const definition of organizable) {
      const option = el('option', '', definition.title);
      option.value = definition.id;
      definitionSelect.append(option);
    }
    definitionField.append(definitionLabel, definitionSelect);

    const titleField = field({
      id: 'organize-instance-title',
      label: 'Title',
      hint: 'Optional; the activity title is used when this is empty.',
    });
    const plannedField = field({
      id: 'organize-instance-planned',
      label: 'Planned date',
      type: 'date',
      hint: 'Optional.',
    });

    const stateField = el('div', 'page-field');
    const stateLabel = el('label', 'page-label', 'Starting state');
    stateLabel.htmlFor = 'organize-instance-state';
    const stateSelect = el('select', 'page-control');
    stateSelect.id = 'organize-instance-state';
    for (const value of ['planned', 'active']) {
      const option = el('option', '', value === 'active' ? 'Active' : 'Planned');
      option.value = value;
      if (value === 'planned') option.selected = true;
      stateSelect.append(option);
    }
    stateField.append(stateLabel, stateSelect);

    const notesField = field({ id: 'organize-instance-notes', label: 'Notes', rows: 3, hint: 'Optional.' });

    const requirementWrap = el('div');
    const syncRequirements = () => {
      requirementWrap.replaceChildren();
      const definition = index.get(definitionSelect.value);
      const required = (definition?.requirements ?? []).filter((entry) => entry?.kind === 'requirement');
      if (!required.length) return;
      requirementWrap.append(caption('Acknowledge before creating:'));
      required.forEach((requirement, position) => {
        const key = requirement.key ?? requirement.text;
        const box = checkbox({ id: `organize-acknowledge-${position}`, label: requirement.text ?? key });
        box.control.value = key;
        requirementWrap.append(box.wrap);
      });
    };
    definitionSelect.addEventListener('change', syncRequirements);
    syncRequirements();

    const errorNode = errorLine();
    const actions = el('div', 'page-actions');
    const submit = button('Create instance');
    const create = async () => {
      errorNode.textContent = '';
      const definition = index.get(definitionSelect.value);
      if (!definition) {
        errorNode.textContent = 'Choose an activity.';
        return;
      }
      const required = (definition.requirements ?? []).filter((entry) => entry?.kind === 'requirement');
      const acknowledged = new Set([...requirementWrap.querySelectorAll('input[type="checkbox"]')]
        .filter((box) => box.checked)
        .map((box) => box.value));
      for (const requirement of required) {
        const key = requirement.key ?? requirement.text;
        if (!acknowledged.has(key)) {
          errorNode.textContent = `Acknowledge before creating: ${requirement.text ?? key}`;
          return;
        }
      }
      try {
        const instance = await learning.createInstance({
          definitionId: definition.id,
          accountId: accountId(),
          organizerId: accountId(),
          title: titleField.value.trim() || undefined,
          state: stateSelect.value === 'active' ? 'active' : 'planned',
          plannedAt: plannedField.value || null,
          notes: notesField.value.trim(),
          acknowledgedRequirements: [...acknowledged],
        });
        announce('Instance created.');
        if (instance?.id) openView('organize', { instance: instance.id });
      } catch (error) {
        errorNode.textContent = messageFor(error);
      }
    };
    submit.addEventListener('click', create);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      create();
    });
    actions.append(submit);

    form.append(
      definitionField,
      titleField.wrap,
      plannedField.wrap,
      stateField,
      notesField.wrap,
      requirementWrap,
      errorNode,
      actions,
    );
    panel.append(form);
    return panel;
  }

  function transitionLabel(state) {
    if (state === 'active') return 'Start';
    if (state === 'completed') return 'Mark completed';
    if (state === 'cancelled') return 'Cancel';
    return `Mark ${state}`;
  }

  function transitionMessage(state) {
    if (state === 'active') return 'Instance started.';
    if (state === 'completed') return 'Instance completed.';
    if (state === 'cancelled') return 'Instance cancelled.';
    return `Instance marked ${state}.`;
  }

  async function runTransition(instance, state, errorNode) {
    errorNode.textContent = '';
    try {
      await learning.updateInstance(instance.id, { state }, { accountId: accountId() });
      announce(transitionMessage(state));
      await refresh();
    } catch (error) {
      errorNode.textContent = messageFor(error);
    }
  }

  function buildInstanceRow(instance, records) {
    const row = el('div', 'organize-row');
    const definition = index.get(instance.definitionId);
    row.append(el('h3', 'organize-row-title', instance.title || definition?.title || instance.definitionId));

    const meta = el('div', 'organize-row-meta');
    const participantCount = Array.isArray(instance.participantIds) ? instance.participantIds.length : 0;
    const pending = records.filter((record) => record.status === 'pending').length;
    meta.append(stateBadge(instance.state));
    meta.append(el('span', '', [
      definition ? `Activity: ${definition.title}` : 'Activity unavailable',
      `Planned: ${formatDate(instance.plannedAt) || 'Not set'}`,
      `Participants: ${participantCount}`,
      `Awaiting verification: ${pending}`,
    ].join(' · ')));
    row.append(meta);

    const errorNode = errorLine();
    const actions = el('div', 'organize-actions');
    const open = button('Open');
    open.addEventListener('click', () => openView('organize', { instance: instance.id }));
    actions.append(open);
    for (const next of INSTANCE_TRANSITIONS[instance.state] ?? []) {
      const action = button(transitionLabel(next), 'page-button-secondary');
      action.addEventListener('click', () => runTransition(instance, next, errorNode));
      actions.append(action);
    }
    row.append(actions, errorNode);
    return row;
  }

  async function buildInstancesPanel() {
    const panel = section('Instances you organize', 'organize-panel');
    const list = el('div', 'organize-list');

    let instances;
    try {
      instances = await learning.listInstances({ accountId: accountId(), organizing: true });
    } catch (error) {
      panel.append(errorLine(messageFor(error)), list);
      return panel;
    }

    const records = Array.isArray(instances) ? instances : [];
    if (!records.length) {
      showEmpty(list, 'You have not created an instance yet.');
      panel.append(list);
      return panel;
    }

    const participationByInstance = new Map();
    let firstError = null;
    for (const instance of records) {
      try {
        const recordsForInstance = await learning.listParticipations({
          accountId: accountId(),
          instanceId: instance.id,
        });
        participationByInstance.set(instance.id, Array.isArray(recordsForInstance) ? recordsForInstance : []);
      } catch (error) {
        participationByInstance.set(instance.id, []);
        firstError = firstError ?? error;
      }
    }
    for (const instance of records) {
      list.append(buildInstanceRow(instance, participationByInstance.get(instance.id) ?? []));
    }
    if (firstError) panel.append(errorLine(messageFor(firstError)));
    panel.append(list);
    return panel;
  }

  function buildVerification(record) {
    const form = el('div', 'organize-verification');
    const safeId = String(record.id ?? 'participation').replace(/[^a-zA-Z0-9_-]/g, '-');
    const feedback = field({
      id: `organize-feedback-${safeId}`,
      label: 'Feedback',
      rows: 3,
      hint: 'Required when requesting changes.',
    });
    const errorNode = errorLine();
    const actions = el('div', 'page-actions');

    const decide = async (status) => {
      errorNode.textContent = '';
      const text = feedback.value.trim();
      if (status === 'changes_requested' && !text) {
        errorNode.textContent = 'Add feedback before requesting changes.';
        return;
      }
      try {
        await learning.verifyParticipation(record.id, { accountId: accountId(), status, feedback: text });
        announce(status === 'verified' ? 'Completion verified.' : 'Changes requested.');
        await refresh();
      } catch (error) {
        errorNode.textContent = messageFor(error);
      }
    };

    const verify = button('Verify');
    verify.addEventListener('click', () => decide('verified'));
    const request = button('Request changes', 'page-button-secondary');
    request.addEventListener('click', () => decide('changes_requested'));
    actions.append(verify, request);
    form.append(feedback.wrap, actions, errorNode);
    return form;
  }

  function buildParticipation(record) {
    const block = el('div');
    block.append(statusBadge(record.status));
    if (record.reflection) block.append(el('p', 'page-caption', record.reflection));
    if (record.status === 'pending' || record.status === 'completed') block.append(buildVerification(record));
    return block;
  }

  function buildParticipants(participations) {
    const wrap = el('div', 'organize-participants');
    if (!participations.length) {
      showEmpty(wrap, 'No participant has recorded a completion yet.');
      return wrap;
    }
    const groups = new Map();
    for (const record of participations) {
      const key = record.accountId ?? 'Unknown account';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    for (const [id, records] of groups) {
      const block = el('div', 'organize-participant');
      block.append(el('h4', 'organize-row-title', id === accountId() ? 'You' : accountLabel(id)));
      for (const record of records) block.append(buildParticipation(record));
      wrap.append(block);
    }
    return wrap;
  }

  async function buildDetailPanel(instanceId) {
    const panel = section('Instance detail', 'organize-panel');

    const back = el('div', 'page-actions');
    const backButton = button('Back to instances', 'page-button-secondary');
    backButton.addEventListener('click', () => openView('organize'));
    back.append(backButton);
    panel.append(back);

    let instance;
    try {
      instance = await learning.getInstance(instanceId, { accountId: accountId() });
    } catch (error) {
      panel.append(errorLine(messageFor(error)));
      return panel;
    }
    if (!instance) {
      const empty = el('div', 'organize-empty');
      showEmpty(empty, 'That instance could not be found.');
      panel.append(empty);
      return panel;
    }

    const definition = index.get(instance.definitionId);
    const header = el('div', 'organize-row');
    header.append(el('h3', 'organize-row-title', instance.title || definition?.title || instance.definitionId));
    const meta = el('div', 'organize-row-meta');
    meta.append(stateBadge(instance.state));
    header.append(meta);
    const actions = el('div', 'organize-actions');
    const openActivity = button('View activity', 'page-button-secondary');
    openActivity.addEventListener('click', () => openView('activities', { activity: instance.definitionId }));
    actions.append(openActivity);
    header.append(actions);
    panel.append(header);

    const participantCount = Array.isArray(instance.participantIds) ? instance.participantIds.length : 0;
    panel.append(facts([
      ['Planned date', formatDate(instance.plannedAt)],
      ['Owner', instance.ownerId === accountId() ? 'You' : accountLabel(instance.ownerId)],
      ['Participants', participantCount],
    ]));

    let participations;
    try {
      participations = await learning.listParticipations({
        instanceId: instance.id,
        accountId: accountId(),
      });
    } catch (error) {
      panel.append(errorLine(messageFor(error)));
      participations = [];
    }
    panel.append(buildParticipants(Array.isArray(participations) ? participations : []));
    return panel;
  }

  async function buildPage(options) {
    const page = el('div', 'organize-page');
    page.append(pageTitle('Organize'));
    page.append(el('p', 'organize-lede', LEDE));

    const { profile, profileError } = await readProfile();
    const mayOrganize = canOrganize(profile);

    page.append(buildAccountPanel(profile, profileError));
    if (!mayOrganize) page.append(buildPossibilitiesPanel());
    page.append(buildTemplatesPanel());
    if (mayOrganize) {
      page.append(buildCreatePanel());
      page.append(await buildInstancesPanel());
      if (options.instance) page.append(await buildDetailPanel(options.instance));
    }
    return page;
  }

  async function render(container, options = {}) {
    if (!container) return;
    host = container;
    current = options ?? {};

    let page;
    try {
      page = await buildPage(current);
    } catch (error) {
      page = el('div', 'organize-page');
      page.append(pageTitle('Organize'), errorLine(messageFor(error)));
    }

    container.replaceChildren(page);
    const heading = page.querySelector('.page-title');
    if (heading && typeof heading.focus === 'function') heading.focus();
  }

  async function refresh() {
    if (!host) return;
    await render(host, current);
  }

  function destroy() {
    if (host) host.replaceChildren();
    host = null;
  }

  return { render, refresh, destroy };
}
