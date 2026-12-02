/** Public activity previews and an account-scoped organizer workspace. */
import { createEvidenceViewer } from './evidence-ui.js';
import {
  INSTANCE_TRANSITIONS, LearningError, canOrganize, createDefinitionIndex, normalizeArtifactUrl,
} from './learning-model.js';
import {
  badge, button, caption, checkbox, el, facts, field, formatDateTime, pageTitle, section,
} from './ui-kit.js';

const STATES = { planned: 'Planned', active: 'Active', completed: 'Completed', cancelled: 'Cancelled' };
const STATUSES = { completed: 'Self-reported completion', pending: 'Awaiting verification', verified: 'Verified participation', changes_requested: 'Changes requested' };
const compare = (a, b) => String(a.title ?? '').localeCompare(String(b.title ?? ''), 'en') || String(a.id).localeCompare(String(b.id), 'en');
const messageFor = (error) => error instanceof LearningError ? error.message : 'That action could not be completed.';
function errorLine(text = '') {
  const node = el('p', 'page-error', text);
  node.setAttribute('role', 'alert');
  return node;
}
function statusBadge(value, labels) {
  return badge(labels[value] ?? value, `activity-status activity-status-${value}`);
}
function localDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function plannedAt(value) { return value ? new Date(value).toISOString() : null; }

export function summarizeOrganizing(instances = [], participations = []) {
  const list = (Array.isArray(instances) ? instances : []).filter(x => x && typeof x === 'object');
  const records = (Array.isArray(participations) ? participations : []).filter(x => x && typeof x === 'object');
  const byState = { planned: 0, active: 0, completed: 0, cancelled: 0 };
  for (const instance of list) if (Object.hasOwn(byState, instance.state)) byState[instance.state] += 1;
  return {
    byState,
    pendingVerification: records.filter(x => x.status === 'pending').length,
    participants: new Set(records.map(x => x.accountId).filter(x => x !== null && x !== undefined)).size,
    organizedCount: list.length,
  };
}

/** Coordination, participation and lifecycle are independent axes. */
export function organizableDefinitions(definitions = []) {
  return (Array.isArray(definitions) ? definitions : [])
    .filter(x => x && typeof x === 'object' && x.availability === 'available').sort(compare);
}

export function createOrganizeUi({
  learning, definitions = [], accountId = () => null, announce = () => {}, openView = () => {},
} = {}) {
  const index = createDefinitionIndex(definitions);
  const available = organizableDefinitions(definitions);
  const examples = (Array.isArray(definitions) ? definitions : []).filter(x => x?.availability === 'example').sort(compare);
  let host = null;
  let current = {};
  let generation = 0;
  let evidenceViewer;

  function preview(definitionId, label = 'Preview and resources') {
    const action = button(label, 'page-button-secondary');
    action.addEventListener('click', () => openView('activities', { activity: definitionId }));
    return action;
  }

  function requirements(definition, editable = false, acknowledged = []) {
    const wrap = el('div', 'organize-requirements');
    const controls = [];
    for (const [position, entry] of (definition?.requirements ?? []).entries()) {
      const key = entry.key ?? entry.text;
      if (editable && entry.kind === 'requirement') {
        const box = checkbox({ id: `organize-acknowledge-${position}`, label: `Required: ${entry.text}` });
        box.control.required = true;
        controls.push({ key, control: box.control });
        wrap.append(box.wrap);
      } else {
        const label = entry.kind === 'requirement' ? 'Required' : entry.kind === 'warning' ? 'Warning' : 'Recommendation';
        wrap.append(caption(`${label}: ${entry.text}${entry.kind === 'requirement' && acknowledged.includes(key) ? ' — acknowledged' : ''}`));
      }
    }
    return { wrap, controls };
  }

  function instanceFields(instance = {}) {
    return {
      title: field({ id: 'organize-instance-title', label: 'Title', value: instance.title ?? '', hint: 'Defaults to the activity title.' }),
      date: field({ id: 'organize-instance-planned', label: 'Planned date and time', type: 'datetime-local', value: localDate(instance.plannedAt) }),
      notes: field({ id: 'organize-instance-notes', label: 'Notes', rows: 3, value: instance.notes ?? '' }),
    };
  }
  const readFields = (fields) => ({ title: fields.title.value.trim(), plannedAt: plannedAt(fields.date.value), notes: fields.notes.value.trim() });

  /** One submit path, locked synchronously; detached/account-stale forms cannot write. */
  function submitForm(form, label, id, token, action) {
    const error = errorLine();
    const save = button(label);
    save.type = 'submit';
    let busy = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || generation !== token || accountId() !== id) return;
      busy = true;
      save.disabled = true;
      error.textContent = '';
      try { await action(); }
      catch (failure) { if (generation === token && accountId() === id) error.textContent = messageFor(failure); }
      finally { busy = false; save.disabled = false; }
    });
    form.append(error, save);
  }

  function createPanel(id, token) {
    const panel = section('Create an instance', 'organize-panel');
    if (!available.length) { panel.append(caption('No available activities are published yet.', 'page-empty')); return panel; }
    const form = el('form', 'organize-form');
    const label = el('label', 'page-label', 'Activity');
    label.htmlFor = 'organize-definition';
    const select = el('select', 'page-control');
    select.id = 'organize-definition';
    for (const definition of available) {
      const option = el('option', '', definition.title);
      option.value = definition.id;
      select.append(option);
    }
    const fields = instanceFields();
    const detail = el('div');
    let acknowledgements = [];
    function sync() {
      const definition = index.get(select.value);
      const required = requirements(definition, true);
      acknowledgements = required.controls;
      detail.replaceChildren(caption(definition?.summary ?? ''), preview(select.value), required.wrap);
    }
    select.addEventListener('change', sync);
    sync();
    form.append(label, select, detail, ...Object.values(fields).map(x => x.wrap));
    submitForm(form, 'Create instance', id, token, async () => {
      if (acknowledgements.some(x => !x.control.checked)) throw new LearningError('Acknowledge each requirement before creating.');
      const values = readFields(fields);
      const instance = await learning.createInstance({
        definitionId: select.value, accountId: id, organizerId: id, ...values,
        title: values.title || undefined, state: 'planned',
        acknowledgedRequirements: acknowledgements.filter(x => x.control.checked).map(x => x.key),
      });
      if (generation !== token || accountId() !== id) return;
      announce('Instance created.');
      current = { instance: instance.id };
      await refresh();
      if (accountId() === id) openView('organize', { instance: instance.id });
    });
    panel.append(form);
    return panel;
  }

  function transitions(instance, id, token) {
    const form = el('form', 'organize-actions');
    const label = el('label', 'page-label', 'Change state');
    label.htmlFor = `organize-state-${instance.id}`;
    const select = el('select', 'page-control');
    select.id = label.htmlFor;
    for (const state of INSTANCE_TRANSITIONS[instance.state] ?? []) {
      const option = el('option', '', STATES[state]);
      option.value = state;
      select.append(option);
    }
    if (!select.children.length) return form;
    form.append(label, select);
    submitForm(form, 'Update state', id, token, async () => {
      await learning.updateInstance(instance.id, { state: select.value }, { accountId: id });
      if (accountId() !== id || generation !== token) return;
      announce('Instance state updated.');
      await refresh();
    });
    return form;
  }

  function participation(record, id, token) {
    const block = el('div', 'organize-verification');
    block.append(statusBadge(record.status, STATUSES));
    if (record.reflection) block.append(caption(record.reflection));
    if (record.artifactUrl) {
      try {
        const link = el('a', 'page-link', 'View artifact / evidence');
        link.href = normalizeArtifactUrl(record.artifactUrl);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        block.append(link);
      } catch { block.append(caption('Artifact link unavailable.')); }
    }
    if (record.submissionId) block.append(evidenceViewer.buttonFor(record));
    if (record.feedback) block.append(caption(`Feedback: ${record.feedback}`));
    if (record.accountId === id || !['pending', 'completed'].includes(record.status)) return block;
    const form = el('form');
    const feedback = field({ id: `organize-feedback-${record.id}`, label: 'Feedback', rows: 3, hint: 'Required when requesting changes.' });
    const decision = el('select', 'page-control');
    decision.setAttribute('aria-label', 'Verification decision');
    for (const [value, text] of [['verified', 'Verify participation'], ['changes_requested', 'Request changes']]) {
      const option = el('option', '', text);
      option.value = value;
      decision.append(option);
    }
    form.append(feedback.wrap, decision);
    submitForm(form, 'Save decision', id, token, async () => {
      if (decision.value === 'changes_requested' && !feedback.value.trim()) throw new LearningError('Add feedback before requesting changes.');
      await learning.verifyParticipation(record.id, { accountId: id, status: decision.value, feedback: feedback.value.trim() });
      if (accountId() !== id || generation !== token) return;
      announce('Verification decision saved.');
      await refresh();
    });
    block.append(form);
    return block;
  }

  async function detailPanel(instanceId, id, token) {
    const panel = section('Instance workspace', 'organize-panel');
    const back = button('Back to instances', 'page-button-secondary');
    back.addEventListener('click', () => openView('organize'));
    panel.append(back);
    const instance = await learning.getInstance(instanceId, { accountId: id });
    // Never render roster, notes or evidence for an unrelated instance, even if staff can read it.
    if (!instance || instance.organizerId !== id) {
      panel.append(caption('This instance is not in your organizer workspace.'));
      return panel;
    }
    const definition = index.get(instance.definitionId);
    panel.append(el('h3', 'organize-row-title', instance.title), statusBadge(instance.state, STATES), preview(instance.definitionId));
    panel.append(requirements(definition, false, instance.acknowledgedRequirements).wrap);
    const edit = el('form', 'organize-form');
    const fields = instanceFields(instance);
    edit.append(...Object.values(fields).map(x => x.wrap));
    submitForm(edit, 'Save instance', id, token, async () => {
      await learning.updateInstance(instance.id, readFields(fields), { accountId: id });
      if (accountId() !== id || generation !== token) return;
      announce('Instance saved.');
      await refresh();
    });
    panel.append(edit, transitions(instance, id, token));
    panel.append(caption('Instance state does not award credentials. Participants submit their own completion in Activities.'));

    const invitation = field({ id: 'organize-invitation', label: 'Participant invitation URL' });
    invitation.control.readOnly = true;
    invitation.control.value = new URL(`./?view=activities&instance=${encodeURIComponent(instance.id)}`, document.baseURI).href;
    const copy = button('Copy invitation', 'page-button-secondary');
    const copyStatus = caption('');
    copyStatus.setAttribute('role', 'status');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(invitation.value); copyStatus.textContent = 'Invitation copied.'; }
      catch { invitation.control.focus(); invitation.control.select(); copyStatus.textContent = 'Select and copy the invitation URL.'; }
    });
    panel.append(invitation.wrap, copy, copyStatus);
    const records = await learning.listParticipations({ instanceId: instance.id, accountId: id });
    const roster = section('Participants', 'organize-participants');
    const ids = [...new Set(instance.participantIds ?? [])];
    if (!ids.length) roster.append(caption('No participants have joined yet.', 'page-empty'));
    for (const participantId of ids) {
      const row = el('div', 'organize-participant');
      row.append(el('h4', 'organize-row-title', participantId === id ? 'You' : participantId));
      const own = records.filter(record => record.accountId === participantId);
      if (!own.length) row.append(caption('Joined · No completion submitted'));
      for (const record of own) row.append(participation(record, id, token));
      roster.append(row);
    }
    panel.append(roster);
    return panel;
  }

  function catalogPanel() {
    const panel = section('Activities and templates', 'organize-panel');
    for (const definition of [...available, ...examples]) {
      const row = el('div', 'organize-row');
      row.append(el('h3', 'organize-row-title', definition.title));
      row.append(caption(definition.availability === 'example' ? 'Read-only example' : definition.summary));
      row.append(preview(definition.id));
      panel.append(row);
    }
    if (!available.length && !examples.length) panel.append(caption('No activities are published yet.', 'page-empty'));
    return panel;
  }

  async function buildPage(options, id, token) {
    const page = el('div', 'organize-page');
    page.append(pageTitle('Organize'), caption('Plan activity instances, manage participants and review their completion. Keep learning through Learn and Activities.'));
    const profile = id ? await learning.getProfile(id) : null;
    const staff = id && typeof learning.isStaff === 'function' && await learning.isStaff(id);
    if (staff && !options.instance) {
      const queue = section('Participation awaiting review', 'organize-panel organize-review-queue');
      const records = await learning.listReviewQueue({ accountId: id });
      if (!records.length) queue.append(caption('No participation is awaiting review.'));
      for (const record of records) {
        const row = el('div', 'organize-participant');
        row.append(el('h3', 'organize-row-title', index.get(record.definitionId)?.title ?? record.definitionId));
        row.append(caption(`Participant: ${record.accountId}`), preview(record.definitionId), participation(record, id, token));
        queue.append(row);
      }
      page.append(queue);
    }
    if (!id || !canOrganize(profile)) {
      const panel = section('Your organizer workspace', 'organize-panel');
      panel.append(caption(id ? 'Choose educator / organizer or an organizing role in Me to create instances. Any available activity can be organized.' : 'Sign in through Me and choose an organizing role to create instances. Explore public activities and read-only templates below.'));
      const me = button('Go to Me');
      me.addEventListener('click', () => openView('account'));
      panel.append(me);
      page.append(panel, catalogPanel());
      return page;
    }
    if (options.instance) { page.append(await detailPanel(options.instance, id, token)); return page; }
    const panel = section('Instances you organize', 'organize-panel');
    const instances = await learning.listInstances({ accountId: id, organizing: true });
    if (!instances.length) panel.append(caption('No organized instances yet. Create one below.', 'page-empty'));
    for (const instance of instances) {
      const row = el('div', 'organize-row');
      row.append(el('h3', 'organize-row-title', instance.title), statusBadge(instance.state, STATES));
      row.append(facts([['Planned', formatDateTime(instance.plannedAt) || 'Not set'], ['Participants', instance.participantIds?.length ?? 0]]));
      const open = button('Open workspace');
      open.addEventListener('click', () => openView('organize', { instance: instance.id }));
      row.append(open);
      panel.append(row);
    }
    page.append(panel, createPanel(id, token), catalogPanel());
    return page;
  }

  async function render(container, options = {}) {
    if (!container) return;
    host = container;
    current = { ...options };
    const token = ++generation;
    const id = accountId();
    evidenceViewer?.release();
    evidenceViewer = createEvidenceViewer({ learning, accountId: id, isCurrent: () => generation === token && accountId() === id });
    // Remove prior account content while the next account is loading.
    container.replaceChildren();
    let page;
    try { page = await buildPage(current, id, token); }
    catch (error) { page = el('div', 'organize-page'); page.append(pageTitle('Organize'), errorLine(messageFor(error))); }
    if (generation !== token || accountId() !== id || host !== container) return;
    container.replaceChildren(page);
    // The route owner chooses focus; refreshing a form must not jump the page.
  }
  async function refresh() { if (host) await render(host, current); }
  function destroy() { generation += 1; evidenceViewer?.release(); host?.replaceChildren(); host = null; }
  return { render, refresh, destroy };
}
