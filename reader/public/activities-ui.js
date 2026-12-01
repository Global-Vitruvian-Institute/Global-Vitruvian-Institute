/**
 * activities-ui.js — the public Activities page.
 *
 * One page draws three things from the same catalog: a searchable list of every
 * published definition, a full preview of one definition, and the reader's own
 * tracker of planned, active and completed work. Nothing here authenticates and
 * nothing here decides a rule; the store enforces the same checks again.
 *
 * The page is public-first. Every definition can be read signed out, and a
 * guest may start, plan or complete a self-report activity into browser-local
 * storage. Evidence needs an account, and the UI says so plainly instead of
 * hiding the option. A definition marked `example` is a template: readable, but
 * never startable.
 *
 * The pure exports — `filterDefinitions`, `previewFacts`, `requirementList` —
 * hold no DOM, so they can be read and tested on their own. `createActivitiesUi`
 * builds the region and is the only part that touches `document`.
 */
import {
  el, button, section, facts, badge, caption, pageTitle,
  formatDate, field, checkbox,
} from './ui-kit.js';
import { INSTANCE_TRANSITIONS, canOrganize } from './learning-model.js';

/** The taxonomy dimensions the filter groups are built from, in page order. */
const FILTER_DIMENSIONS = Object.freeze([
  'subjectId', 'formatId', 'participation', 'setting', 'facilitation',
  'support', 'coordination', 'access', 'lifecycle', 'availability',
]);

const DIMENSION_LABELS = Object.freeze({
  subjectId: 'Subject',
  formatId: 'Format',
  participation: 'Participation',
  setting: 'Setting',
  facilitation: 'Facilitation',
  support: 'Support',
  coordination: 'Coordination',
  access: 'Access',
  lifecycle: 'Lifecycle',
  availability: 'Availability',
});

/** The reader-facing label for each completion method. */
const METHOD_LABELS = Object.freeze({
  'self-report': 'I completed it',
  evidence: 'Submit evidence',
  organizer: 'Organizer records it',
});

const STATUS_LABELS = Object.freeze({
  planned: 'Planned',
  active: 'Active',
  completed: 'Completed',
  cancelled: 'Cancelled',
  pending: 'Pending review',
  verified: 'Verified',
  changes_requested: 'Changes requested',
});

const REQUIREMENT_KINDS = Object.freeze(['recommendation', 'warning', 'requirement']);
const EVIDENCE_LIMIT = 3;
const EVIDENCE_MAX_BYTES = 2 * 1024 * 1024;

const LEDE = 'Every activity is public to read. Start one for yourself, plan it '
  + 'for later, or keep a record of what you did; a guest record stays in this '
  + 'browser until you sign in.';

/** Turn a taxonomy id into a short label: `peer-to-peer` becomes `Peer to peer`. */
function humanize(value) {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function methodLabel(method) {
  return METHOD_LABELS[method] ?? humanize(method);
}

function statusBadge(status) {
  return el('span', `activity-status activity-status-${status}`, STATUS_LABELS[status] ?? humanize(status));
}

/** Join a list of values for a fact row, skipping empties. */
function joinValues(values, mapper = (value) => String(value), separator = ', ') {
  if (!Array.isArray(values)) return '';
  return values
    .filter((value) => value !== null && value !== undefined && value !== '')
    .map(mapper)
    .join(separator);
}

/**
 * True when the definition's own body already carries this section. The
 * preview then leaves the body to say it once instead of repeating the same
 * heading and list underneath the facts.
 */
function bodyHasHeading(definition, heading) {
  const html = String(definition?.html ?? '');
  const pattern = new RegExp(`<h[1-6][^>]*>\\s*${heading}\\s*</h[1-6]>`, 'i');
  return pattern.test(html);
}

/** Everything a query is matched against: titles, summaries and taxonomy. */
function searchText(definition) {
  const parts = [definition.title, definition.summary];
  for (const dimension of FILTER_DIMENSIONS) {
    const value = definition[dimension];
    if (Array.isArray(value)) {
      for (const entry of value) parts.push(entry, humanize(entry));
    } else if (value) {
      parts.push(value, humanize(value));
    }
  }
  for (const value of definition.suitability ?? []) parts.push(value, humanize(value));
  for (const value of definition.curriculumIds ?? []) parts.push(value);
  for (const value of definition.qualificationIds ?? []) parts.push(value, humanize(value));
  return parts.filter(Boolean).join(' \u0000 ').toLowerCase();
}

function compareDefinitions(a, b) {
  const rank = (definition) => (definition.availability === 'available' ? 0 : 1);
  return rank(a) - rank(b)
    || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'en', { sensitivity: 'base' })
    || String(a.id ?? '').localeCompare(String(b.id ?? ''));
}

/**
 * The definitions that match a free-text query and every selected taxonomy
 * value. `filters` is an object of arrays keyed by dimension name; an empty or
 * absent array means no restriction, and an unknown key is ignored. The result
 * is a new array, available definitions first, then examples, each by title.
 */
export function filterDefinitions(definitions, { query = '', filters = {} } = {}) {
  const list = Array.isArray(definitions)
    ? definitions.filter((definition) => definition && typeof definition === 'object')
    : [];
  const term = String(query ?? '').trim().toLowerCase();
  const selected = filters && typeof filters === 'object' ? filters : {};

  const matched = list.filter((definition) => {
    if (term && !searchText(definition).includes(term)) return false;
    for (const dimension of FILTER_DIMENSIONS) {
      const values = selected[dimension];
      if (!Array.isArray(values) || values.length === 0) continue;
      if (!values.includes(definition[dimension])) return false;
    }
    return true;
  });

  return matched.sort(compareDefinitions);
}

/**
 * The independent taxonomy of one definition as `[label, value]` rows. Empty
 * values are omitted and ids are humanised.
 */
export function previewFacts(definition) {
  const source = definition ?? {};
  const rows = [];
  const add = (label, value) => {
    if (value === null || value === undefined || value === '') return;
    rows.push([label, value]);
  };
  add('Subject', humanize(source.subjectId));
  add('Format', humanize(source.formatId));
  add('Participation', humanize(source.participation));
  add('Setting', humanize(source.setting));
  add('Facilitation', humanize(source.facilitation));
  add('Support', humanize(source.support));
  add('Suitability', joinValues(source.suitability, humanize, '; '));
  add('Coordination', humanize(source.coordination));
  add('Access', humanize(source.access));
  add('Lifecycle', humanize(source.lifecycle));
  add('Duration', source.duration ? String(source.duration) : '');
  add('Materials', joinValues(source.materials));
  add('Completion', joinValues(source.completionMethods, humanize));
  return rows;
}

/**
 * The acknowledgements and advice attached to a definition, reduced to
 * `{ kind, key, text }`. A requirement without its own key is keyed by its
 * text, which is what the store records.
 */
export function requirementList(definition) {
  const requirements = Array.isArray(definition?.requirements) ? definition.requirements : [];
  return requirements
    .filter((requirement) => requirement && typeof requirement === 'object')
    .map((requirement) => ({
      kind: requirement.kind ?? 'note',
      key: requirement.key ?? requirement.text,
      text: requirement.text ?? '',
    }));
}

/** An empty `page-error` region that announces itself when filled. */
function errorLine() {
  const node = el('p', 'page-error');
  node.setAttribute('role', 'alert');
  return node;
}

function reportError(node, error) {
  const message = error?.message || 'That action could not be completed.';
  node.textContent = message;
  return message;
}

function normalizeFilters(filters) {
  const out = {};
  if (!filters || typeof filters !== 'object') return out;
  for (const dimension of FILTER_DIMENSIONS) {
    const values = filters[dimension];
    if (Array.isArray(values) && values.length) out[dimension] = [...values];
  }
  return out;
}

function idSafe(value) {
  return String(value ?? 'ack').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60) || 'ack';
}

function validateEvidence(files) {
  if (!files.length) return 'Attach at least one file.';
  if (files.length > EVIDENCE_LIMIT) return `Attach no more than ${EVIDENCE_LIMIT} files.`;
  for (const file of files) {
    if (file.size > EVIDENCE_MAX_BYTES) return `${file.name} is larger than 2 MB.`;
  }
  return null;
}

/**
 * Build the Activities region. The returned object exposes `render`, `refresh`,
 * `destroy` and `getState`; the caller owns the URL and passes the current
 * route's `activity`/`instance` into `render`.
 */
export function createActivitiesUi({
  learning,
  definitions = [],
  accountId = () => null,
  account = () => null,
  announce = () => {},
  openView = () => {},
  openNote = () => {},
  onChange = () => {},
} = {}) {
  const catalog = Array.isArray(definitions) ? definitions : [];
  const state = { query: '', filters: {}, activity: null, instance: null, container: null };
  let controller = null;

  function currentAccountId() {
    try {
      return accountId() ?? null;
    } catch {
      return null;
    }
  }

  function findDefinition(id) {
    if (!id) return null;
    return catalog.find((definition) => definition?.id === id)
      ?? learning?.getDefinition?.(id)
      ?? null;
  }

  /* ------------------------------------------------------------- catalog --- */

  function buildCard(definition, signal) {
    const card = el('article', 'activity-card');
    const link = el('a', 'activity-card-title', definition.title);
    link.href = `./?view=activities&activity=${encodeURIComponent(definition.id)}`;
    link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openView('activities', { activity: definition.id });
    }, { signal });
    card.append(link);

    if (definition.summary) card.append(el('p', 'activity-card-summary', definition.summary));

    const badges = el('div', 'activity-card-badges');
    if (definition.subjectId) badges.append(badge(humanize(definition.subjectId)));
    if (definition.formatId) badges.append(badge(humanize(definition.formatId)));
    if (definition.availability === 'example') badges.append(badge('Template', 'activity-badge-example'));
    if (badges.childElementCount) card.append(badges);

    const meta = [];
    if (definition.duration) meta.push(definition.duration);
    if (definition.lifecycle) meta.push(humanize(definition.lifecycle));
    if (meta.length) card.append(el('p', 'activity-card-meta', meta.join(' \u00b7 ')));
    return card;
  }

  function buildGrid(list, signal) {
    const grid = el('div', 'activity-grid');
    for (const definition of list) grid.append(buildCard(definition, signal));
    return grid;
  }

  function renderCatalogInto(host, signal) {
    if (!host) return;
    host.replaceChildren();
    const shown = filterDefinitions(catalog, { query: state.query, filters: state.filters });
    const available = shown.filter((definition) => definition.availability !== 'example');
    const examples = shown.filter((definition) => definition.availability === 'example');

    const count = `${shown.length} ${shown.length === 1 ? 'activity' : 'activities'}`;
    host.append(el('p', 'activity-counts', count));

    if (!shown.length) {
      host.append(el('p', 'activity-empty', 'No activities match that search.'));
      return;
    }
    if (available.length) {
      host.append(el('h2', 'activity-group-title', 'Available now'));
      host.append(buildGrid(available, signal));
    }
    if (examples.length) {
      host.append(el('h2', 'activity-group-title', 'Examples and templates'));
      host.append(el('p', 'activity-note', 'These show a format and can be read, but they cannot be started here.'));
      host.append(buildGrid(examples, signal));
    }
  }

  function buildSearch(signal, hostRef) {
    const form = el('form', 'activity-search');
    form.setAttribute('role', 'search');
    form.noValidate = true;
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'page-control activity-search-input';
    input.setAttribute('aria-label', 'Search activities');
    input.autocomplete = 'off';
    input.value = state.query;
    input.addEventListener('input', () => {
      state.query = input.value;
      renderCatalogInto(hostRef.current, signal);
    }, { signal });
    form.append(input);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      state.query = input.value;
      renderCatalogInto(hostRef.current, signal);
    }, { signal });
    return form;
  }

  function buildFilters(signal, hostRef) {
    const groups = FILTER_DIMENSIONS
      .map((dimension) => {
        const values = [...new Set(catalog
          .map((definition) => definition?.[dimension])
          .filter((value) => value !== null && value !== undefined && value !== ''))]
          .sort((a, b) => String(a).localeCompare(String(b), 'en'));
        return { dimension, values };
      })
      .filter((group) => group.values.length > 0);
    if (!groups.length) return null;

    const wrap = el('div', 'activity-filters');
    for (const { dimension, values } of groups) {
      const group = el('fieldset', 'activity-filter-group');
      group.append(el('legend', 'page-label', DIMENSION_LABELS[dimension] ?? humanize(dimension)));
      for (const value of values) {
        const label = el('label', 'activity-filter');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = value;
        input.checked = (state.filters[dimension] ?? []).includes(value);
        input.addEventListener('change', () => {
          const current = new Set(state.filters[dimension] ?? []);
          if (input.checked) current.add(value);
          else current.delete(value);
          state.filters = { ...state.filters, [dimension]: [...current] };
          renderCatalogInto(hostRef.current, signal);
        }, { signal });
        label.append(input, document.createTextNode(` ${humanize(value)}`));
        group.append(label);
      }
      wrap.append(group);
    }

    const reset = button('Clear filters', 'activity-filters-reset');
    reset.addEventListener('click', () => {
      state.filters = {};
      for (const input of wrap.querySelectorAll('input[type="checkbox"]')) input.checked = false;
      renderCatalogInto(hostRef.current, signal);
    }, { signal });
    wrap.append(reset);
    return wrap;
  }

  /* ------------------------------------------------------------- tracker --- */

  function trackerInstance(instance, records, signal) {
    const item = el('article', 'activity-instance');
    item.append(el('h3', 'activity-instance-title', instance.title));

    const meta = el('p', 'activity-instance-meta');
    meta.append(statusBadge(instance.state));
    const details = [];
    if (instance.plannedAt) details.push(`Planned ${formatDate(instance.plannedAt)}`);
    const count = instance.participantIds?.length ?? 0;
    details.push(`${count} ${count === 1 ? 'participant' : 'participants'}`);
    meta.append(document.createTextNode(` \u00b7 ${details.join(' \u00b7 ')}`));
    item.append(meta);

    for (const record of records) {
      const line = el('p', 'activity-instance-meta');
      line.append(statusBadge(record.status), document.createTextNode(` ${methodLabel(record.method)}`));
      item.append(line);
    }

    const actions = el('div', 'page-actions');
    const open = button('Open', 'page-button-secondary');
    open.addEventListener('click', () => openView('activities', { instance: instance.id }), { signal });
    actions.append(open);
    item.append(actions);
    return item;
  }

  function trackerParticipation(record) {
    const item = el('article', 'activity-instance');
    item.append(el('h3', 'activity-instance-title', record.definitionId ?? 'Activity'));
    const meta = el('p', 'activity-instance-meta');
    meta.append(statusBadge(record.status), document.createTextNode(` ${methodLabel(record.method)}`));
    item.append(meta);
    return item;
  }

  async function buildTracker(id) {
    const tracker = section('Your activities', 'activity-tracker');
    let instances = [];
    let participations = [];
    try {
      [instances, participations] = await Promise.all([
        learning.listInstances({ accountId: id }),
        learning.listParticipations({ accountId: id }),
      ]);
    } catch (error) {
      tracker.append(errorLine());
      reportError(tracker.lastElementChild, error);
      return tracker;
    }

    const byInstance = new Map();
    for (const record of participations) {
      if (!byInstance.has(record.instanceId)) byInstance.set(record.instanceId, []);
      byInstance.get(record.instanceId).push(record);
    }

    if (!instances.length && !participations.length) {
      tracker.append(el('p', 'activity-empty', 'Nothing is saved yet. Start an activity and it will appear here.'));
      return tracker;
    }

    const seen = new Set();
    for (const instance of instances) {
      seen.add(instance.id);
      tracker.append(trackerInstance(instance, byInstance.get(instance.id) ?? [], controller.signal));
    }
    for (const record of participations) {
      if (seen.has(record.instanceId)) continue;
      tracker.append(trackerParticipation(record));
    }
    return tracker;
  }

  /* ------------------------------------------------------------- preview --- */

  function buildRequirements(requirements, signal, onAcknowledge) {
    const block = section('Before you start', 'page-section activity-requirements');
    const list = el('ul');
    const acknowledgements = [];
    for (const requirement of requirements) {
      const item = el('li', 'activity-requirement');
      if (REQUIREMENT_KINDS.includes(requirement.kind)) {
        item.classList.add(`activity-requirement-${requirement.kind}`);
      }
      item.append(el('p', '', requirement.text));
      if (requirement.kind === 'requirement') {
        const box = checkbox({
          id: `activity-ack-${idSafe(requirement.key)}`,
          label: 'I have read and acknowledged this.',
        });
        box.control.addEventListener('change', onAcknowledge, { signal });
        item.append(box.wrap);
        acknowledgements.push({ key: requirement.key, control: box.control });
      }
      list.append(item);
    }
    block.append(list);
    return { block, acknowledgements };
  }

  function buildCompletionMethods(definition) {
    const methods = Array.isArray(definition.completionMethods) ? definition.completionMethods : [];
    if (!methods.length) return null;
    const block = section('How completion is recorded', 'page-section');
    const list = el('ul');
    for (const method of methods) list.append(el('li', '', methodLabel(method)));
    block.append(list);
    return block;
  }

  async function startDefinition(definition, targetState, organize, acknowledgements, error) {
    error.textContent = '';
    const id = currentAccountId();
    try {
      await learning.createInstance({
        definitionId: definition.id,
        accountId: id,
        organizerId: organize ? id : null,
        state: targetState,
        acknowledgedRequirements: acknowledgements.map(({ key }) => key),
      });
      announce(targetState === 'active' ? 'Activity started.' : 'Activity planned.');
      onChange();
      await refresh();
    } catch (caught) {
      announce(reportError(error, caught));
    }
  }

  async function buildPreviewActions(definition, acknowledgements, signal) {
    const actions = el('div', 'activity-actions');
    if (definition.availability === 'example') {
      actions.append(el('p', 'activity-note', 'Template. This example can be read but not started.'));
      return actions;
    }

    const id = currentAccountId();
    const restriction = definition.restrictions?.start ?? 'public';
    const organized = definition.coordination === 'organized';
    let organizer = false;
    if (id) {
      try {
        organizer = canOrganize(await learning.getProfile(id));
      } catch {
        organizer = false;
      }
    }

    if (restriction === 'account' && !id) {
      actions.append(el('p', 'activity-note', 'This activity needs an account before it can be started.'));
      const signIn = button('Sign in', 'activity-button-secondary');
      signIn.addEventListener('click', () => openView('account'), { signal });
      actions.append(signIn);
      return actions;
    }
    if (restriction === 'organizer' && (!id || !organizer)) {
      actions.append(el('p', 'activity-note', 'This activity is run by an educator-organizer.'));
      const signIn = button(id ? 'Open your account' : 'Sign in', 'activity-button-secondary');
      signIn.addEventListener('click', () => openView('account'), { signal });
      actions.append(signIn);
      return actions;
    }

    const error = errorLine();
    const startButtons = [];
    const needsOrganizer = restriction === 'organizer';

    const startNow = button('Start now', 'activity-button');
    startNow.addEventListener('click', () => startDefinition(definition, 'active', needsOrganizer, acknowledgements, error), { signal });
    const plan = button('Plan for later', 'activity-button-secondary');
    plan.addEventListener('click', () => startDefinition(definition, 'planned', needsOrganizer, acknowledgements, error), { signal });
    startButtons.push(startNow, plan);
    actions.append(startNow, plan);

    if (organized && organizer) {
      const organize = button('Organize this', 'activity-button-secondary');
      organize.addEventListener('click', () => startDefinition(definition, 'planned', true, acknowledgements, error), { signal });
      startButtons.push(organize);
      actions.append(organize);
    }

    const syncStart = () => {
      const ready = acknowledgements.every(({ control }) => control.checked);
      for (const start of startButtons) start.disabled = !ready;
    };
    for (const { control } of acknowledgements) control.addEventListener('change', syncStart, { signal });
    syncStart();

    actions.append(error);
    return actions;
  }

  async function buildPreview(page, definition, signal) {
    if (!definition) {
      page.append(el('p', 'activity-empty', 'That activity could not be found.'));
      return;
    }

    const article = el('article', 'activity-preview');
    article.append(el('h2', 'activity-preview-title', definition.title));
    if (definition.summary) article.append(el('p', 'activity-preview-summary', definition.summary));

    const body = el('div', 'activity-preview-body');
    // definition.html is build-rendered trusted content; nothing else is set this way.
    body.innerHTML = definition.html ?? '';
    for (const link of body.querySelectorAll('a[data-note-id]')) {
      link.addEventListener('click', (event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openNote(link.dataset.noteId);
      }, { signal });
    }
    article.append(body);

    article.append(facts(previewFacts(definition)));

    if (Array.isArray(definition.materials) && definition.materials.length
      && !bodyHasHeading(definition, 'Materials')) {
      const materials = section('Materials', 'page-section');
      const list = el('ul');
      for (const material of definition.materials) list.append(el('li', '', String(material)));
      materials.append(list);
      article.append(materials);
    }

    const requirements = requirementList(definition);
    let acknowledgements = [];
    if (requirements.length) {
      const onAcknowledge = () => {};
      const built = buildRequirements(requirements, signal, onAcknowledge);
      acknowledgements = built.acknowledgements;
      article.append(built.block);
    }

    const completion = bodyHasHeading(definition, 'Completion') ? null : buildCompletionMethods(definition);
    if (completion) article.append(completion);

    article.append(await buildPreviewActions(definition, acknowledgements, signal));
    page.append(article);
  }

  /* ------------------------------------------------------------ instance --- */

  async function buildCompletionForm(instance, definition, mine, signal) {
    const form = el('form', 'activity-form');
    form.noValidate = true;
    const error = errorLine();

    if (mine) {
      const line = el('p', 'activity-instance-meta');
      line.append(statusBadge(mine.status), document.createTextNode(` ${methodLabel(mine.method)}`));
      form.append(line);
      if (mine.reflection) form.append(el('p', 'activity-note', mine.reflection));
    }

    const open = instance.state === 'planned' || instance.state === 'active';
    if (!open) {
      if (!mine) form.append(el('p', 'activity-empty', 'This instance is closed.'));
      return form;
    }

    const id = currentAccountId();
    const reflectionField = field({
      id: `activity-reflection-${idSafe(instance.id)}`,
      label: 'Reflection',
      rows: 4,
      hint: 'A sentence or two about what you noticed.',
      value: mine?.reflection ?? '',
    });
    const artifactField = field({
      id: `activity-artifact-${idSafe(instance.id)}`,
      label: 'Artifact link (optional)',
      type: 'url',
      hint: 'A full http(s) link to something you made or found.',
      value: mine?.artifactUrl ?? '',
    });

    const methods = Array.isArray(definition.completionMethods) ? definition.completionMethods : [];
    const methodBlock = el('fieldset', 'page-field');
    methodBlock.append(el('legend', 'page-label', 'How completion is recorded'));
    const defaultMethod = mine?.method && methods.includes(mine.method) ? mine.method : methods[0];
    const methodInputs = [];
    for (const method of methods) {
      const label = el('label', 'page-checkbox');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = `activity-method-${idSafe(instance.id)}`;
      input.value = method;
      input.checked = method === defaultMethod;
      label.append(input, document.createTextNode(` ${methodLabel(method)}`));
      methodInputs.push(input);
      methodBlock.append(label);
    }

    let evidenceField = null;
    if (methods.includes('evidence')) {
      if (!id) {
        methodBlock.append(el('p', 'page-hint', 'Evidence needs an account. Sign in to attach files.'));
      } else {
        evidenceField = field({
          id: `activity-evidence-${idSafe(instance.id)}`,
          label: 'Evidence files',
          type: 'file',
          hint: `Up to ${EVIDENCE_LIMIT} files, ${EVIDENCE_MAX_BYTES / (1024 * 1024)} MB each.`,
        });
        evidenceField.control.multiple = true;
        methodBlock.append(evidenceField.wrap);
      }
    }

    const actions = el('div', 'page-actions');
    const submit = button('Save completion', 'page-button');
    submit.type = 'submit';
    actions.append(submit);

    form.append(reflectionField.wrap, artifactField.wrap, methodBlock, actions, error);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      const selected = methodInputs.find((input) => input.checked)?.value;
      if (!selected) {
        error.textContent = 'Choose how completion is recorded.';
        return;
      }
      if (selected === 'evidence' && !id) {
        announce(reportError(error, new Error('Sign in to submit evidence; a guest record cannot upload files.')));
        return;
      }

      let evidence = [];
      if (selected === 'evidence' && evidenceField) {
        const files = [...evidenceField.control.files];
        const invalid = validateEvidence(files);
        if (invalid) {
          evidenceField.setError(invalid);
          return;
        }
        evidenceField.setError('');
        try {
          evidence = await Promise.all(files.map(async (file) => ({
            name: file.name,
            type: file.type,
            size: file.size,
            bytes: await file.arrayBuffer(),
          })));
        } catch {
          announce(reportError(error, new Error('Those files could not be read.')));
          return;
        }
      }

      submit.disabled = true;
      try {
        await learning.completeInstance(instance.id, {
          accountId: id,
          method: selected,
          reflection: reflectionField.value,
          artifactUrl: artifactField.value,
          evidence,
        });
        announce('Completion saved.');
        onChange();
        await refresh();
      } catch (caught) {
        submit.disabled = false;
        announce(reportError(error, caught));
      }
    }, { signal });

    return form;
  }

  function buildInstanceActions(instance, id, signal) {
    const canManage = !id || instance.ownerId === id || instance.organizerId === id;
    if (!canManage) return null;
    const transitions = INSTANCE_TRANSITIONS[instance.state] ?? [];
    if (!transitions.length) return null;

    const labels = { active: 'Mark as active', completed: 'Mark complete', cancelled: 'Cancel' };
    const wrap = el('div', 'activity-actions');
    const error = errorLine();
    for (const next of transitions) {
      const action = button(labels[next] ?? humanize(next), next === 'cancelled' ? 'activity-button-secondary' : 'activity-button');
      action.addEventListener('click', async () => {
        error.textContent = '';
        try {
          await learning.updateInstance(instance.id, { state: next }, { accountId: id });
          announce('Instance updated.');
          onChange();
          await refresh();
        } catch (caught) {
          announce(reportError(error, caught));
        }
      }, { signal });
      wrap.append(action);
    }
    wrap.append(error);
    return wrap;
  }

  async function buildInstance(page, instanceId, signal) {
    const id = currentAccountId();
    let instance;
    try {
      instance = await learning.getInstance(instanceId, { accountId: id });
    } catch (error) {
      const line = errorLine();
      page.append(line);
      reportError(line, error);
      return;
    }
    if (!instance) {
      page.append(el('p', 'activity-empty', 'That activity instance could not be found.'));
      return;
    }

    const definition = findDefinition(instance.definitionId);
    const article = el('article', 'activity-instance');
    article.append(el('h2', 'activity-instance-title', instance.title));

    const meta = el('p', 'activity-instance-meta');
    meta.append(statusBadge(instance.state));
    const details = [];
    if (instance.plannedAt) details.push(`Planned ${formatDate(instance.plannedAt)}`);
    const count = instance.participantIds?.length ?? 0;
    details.push(`${count} ${count === 1 ? 'participant' : 'participants'}`);
    meta.append(document.createTextNode(` \u00b7 ${details.join(' \u00b7 ')}`));
    article.append(meta);
    if (definition?.summary) article.append(caption(definition.summary));

    let mine = null;
    try {
      const records = await learning.listParticipations({ accountId: id, instanceId });
      mine = records.find((record) => !id || record.accountId === id) ?? null;
    } catch (error) {
      const line = errorLine();
      article.append(line);
      reportError(line, error);
    }

    if (definition) article.append(await buildCompletionForm(instance, definition, mine, signal));

    const manage = buildInstanceActions(instance, id, signal);
    if (manage) article.append(manage);
    page.append(article);
  }

  /* --------------------------------------------------------------- render --- */

  async function render(container, options = {}) {
    if (!container) return;
    if (controller) controller.abort();
    controller = new AbortController();
    const signal = controller.signal;

    state.container = container;
    state.query = options.query ?? '';
    state.filters = normalizeFilters(options.filters);
    state.activity = options.activity ?? null;
    state.instance = options.instance ?? null;

    const heading = pageTitle('Activities');
    const page = el('div', 'activity-page');
    page.append(heading);
    page.append(el('p', 'activity-lede', LEDE));
    container.replaceChildren(page);

    const hostRef = { current: null };
    if (!state.activity && !state.instance) {
      page.append(buildSearch(signal, hostRef));
      const filtersNode = buildFilters(signal, hostRef);
      if (filtersNode) page.append(filtersNode);
    }

    page.append(await buildTracker(currentAccountId()));

    if (state.activity) {
      await buildPreview(page, findDefinition(state.activity), signal);
    } else if (state.instance) {
      await buildInstance(page, state.instance, signal);
    } else {
      const host = el('div');
      hostRef.current = host;
      page.append(host);
      renderCatalogInto(host, signal);
    }

    heading.focus();
  }

  async function refresh() {
    if (!state.container) return;
    await render(state.container, {
      query: state.query,
      filters: state.filters,
      activity: state.activity,
      instance: state.instance,
    });
  }

  function destroy() {
    if (controller) controller.abort();
    controller = null;
    state.container = null;
    state.query = '';
    state.filters = {};
    state.activity = null;
    state.instance = null;
  }

  function getState() {
    return {
      query: state.query,
      filters: state.filters,
      activity: state.activity,
      instance: state.instance,
    };
  }

  return { render, refresh, destroy, getState };
}
