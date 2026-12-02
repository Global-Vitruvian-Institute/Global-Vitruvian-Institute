/** Public catalog, substantial previews, and the participant's activity workspace. */
import {
  el, button, section, facts, badge, caption, pageTitle, formatDateTime, field, checkbox,
} from './ui-kit.js';
import { createEvidenceViewer } from './evidence-ui.js';
import { decorateLinkDestinations } from './link-treatment.js';

const DIMENSIONS = {
  subjectId: 'Subject', formatId: 'Format', participation: 'Participation', setting: 'Setting',
  facilitation: 'Facilitation', support: 'Support', coordination: 'Coordination', access: 'Access',
  lifecycle: 'Lifecycle', suitability: 'Suitability', qualificationIds: 'Qualifications', availability: 'Availability',
};
const METHODS = { 'self-report': 'Self-reported completion', evidence: 'Submit evidence', organizer: 'Organizer verification' };
const STATUSES = {
  planned: 'Planned', active: 'In progress', completed: 'Completed', cancelled: 'Cancelled',
  pending: 'Awaiting verification', verified: 'Verified', changes_requested: 'Changes requested',
};
const humanize = value => {
  const text = String(value ?? '').replace(/[_-]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : '';
};
const statusBadge = value => badge(STATUSES[value] ?? humanize(value), `activity-status activity-status-${value}`);
const valuesOf = value => Array.isArray(value) ? value : value == null ? [] : [value];
const errorLine = () => { const node = el('p', 'page-error'); node.setAttribute('role', 'alert'); return node; };
const reportError = (node, error) => { node.textContent = error?.message || 'That action could not be completed.'; };

export function filterDefinitions(definitions, { query = '', filters = {} } = {}) {
  const term = String(query ?? '').trim().toLowerCase();
  return (Array.isArray(definitions) ? definitions : []).filter(d => d && typeof d === 'object')
    .filter(d => {
      const text = [d.title, d.summary, ...(d.curriculumIds ?? []),
        ...Object.keys(DIMENSIONS).flatMap(key => valuesOf(d[key]).flatMap(value => [value, humanize(value)]))].join(' ').toLowerCase();
      return (!term || text.includes(term)) && Object.keys(DIMENSIONS).every(key =>
        !Array.isArray(filters?.[key]) || !filters[key].length || valuesOf(d[key]).some(value => filters[key].includes(value)));
    }).sort((a, b) => Number(a.availability === 'example') - Number(b.availability === 'example')
      || String(a.title).localeCompare(String(b.title), 'en', { sensitivity: 'base' }) || String(a.id).localeCompare(String(b.id)));
}

export function previewFacts(definition) {
  const d = definition ?? {};
  const rows = Object.entries(DIMENSIONS).filter(([key]) => key !== 'availability')
    .map(([key, label]) => [label, valuesOf(d[key]).map(humanize).join(key === 'suitability' ? '; ' : ', ')]);
  rows.push(['Duration', d.duration], ['Materials', valuesOf(d.materials).join(', ')], ['Completion', valuesOf(d.completionMethods).map(humanize).join(', ')]);
  return rows.filter(([, value]) => value != null && value !== '');
}

export function requirementList(definition) {
  return (Array.isArray(definition?.requirements) ? definition.requirements : [])
    .filter(r => r && typeof r === 'object').map(r => ({ kind: r.kind ?? 'note', key: r.key ?? r.text, text: r.text ?? '' }));
}

/** Participant tracker buckets use the participant's outcome, not a group's state. */
export function trackerStatus(instance, participation) {
  if (participation && ['completed', 'verified'].includes(participation.status)) return 'completed';
  if (participation) return 'active';
  if (instance.organizerId && instance.state === 'completed') return 'active';
  return instance.state;
}

export function createActivitiesUi({
  learning, definitions = [], accountId = () => null, announce = () => {},
  openView = () => {}, openNote = () => {}, onChange = () => {},
} = {}) {
  const catalog = Array.isArray(definitions) ? definitions : [];
  const byId = new Map(catalog.map(d => [d.id, d]));
  const state = { container: null, query: '', filters: {}, activity: null, instance: null, tab: 'discover', bucket: 'all' };
  let generation = 0;
  let controller;
  let evidenceViewer;
  const alive = (token, id) => token === generation && id === accountId() && !controller?.signal.aborted;
  const navigate = (view, options) => openView(view, options);

  function link(label, options = {}, view = 'activities') {
    const anchor = el('a', 'page-text-link', label);
    const query = new URLSearchParams({ view, ...options });
    anchor.href = `./?${query}`;
    anchor.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(view, options);
    }, { signal: controller.signal });
    return anchor;
  }

  function body(definition) {
    const node = el('div', 'activity-preview-body');
    node.innerHTML = definition.html ?? ''; // build-rendered Markdown only; HTML is disabled by the renderer
    node.querySelector('h1')?.remove(); // the page already names this activity
    for (const anchor of node.querySelectorAll('a[data-note-id]')) {
      anchor.addEventListener('click', event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openNote(anchor.dataset.noteId, anchor.dataset.heading || null);
      }, { signal: controller.signal });
    }
    decorateLinkDestinations(node);
    return node;
  }

  function requirements(definition) {
    const block = section('Before you start', 'page-section activity-requirements');
    const controls = [];
    for (const r of requirementList(definition)) {
      const row = el('div', `activity-requirement activity-requirement-${r.kind}`);
      row.append(el('strong', 'page-label', humanize(r.kind)));
      if (r.kind === 'requirement') {
        const box = checkbox({ label: r.text });
        box.control.required = true;
        controls.push({ key: r.key, control: box.control });
        row.append(box.wrap);
      } else row.append(caption(r.text));
      block.append(row);
    }
    if (!block.querySelector('.activity-requirement')) block.append(caption('No additional requirements.'));
    return { block, keys: () => controls.filter(c => c.control.checked).map(c => c.key) };
  }

  function details(definition, label = 'Activity details') {
    const disclosure = el('details', 'activity-details');
    disclosure.append(el('summary', '', label), facts(previewFacts(definition)));
    return disclosure;
  }

  function renderCatalog(host) {
    host.replaceChildren();
    const list = filterDefinitions(catalog, state);
    const count = el('p', 'activity-counts', `${list.length} ${list.length === 1 ? 'activity' : 'activities'}`);
    count.setAttribute('role', 'status');
    host.append(count);
    if (!catalog.length) { host.append(caption('No activities have been published yet.')); return; }
    if (!list.length) { host.append(caption('No activities match that search. Try another term or clear the filters.')); return; }
    for (const example of [false, true]) {
      const group = list.filter(d => (d.availability === 'example') === example);
      if (!group.length) continue;
      host.append(el('h2', 'activity-group-title', example ? 'Organized experiences · templates' : 'Explore activities'));
      if (example) host.append(caption('Workshop and field-visit formats to preview. These are not scheduled events.'));
      const grid = el('div', 'activity-grid');
      for (const d of group) {
        const card = el('article', 'activity-card');
        const title = link(d.title, { activity: d.id });
        title.className = 'activity-card-title';
        card.append(el('h3', '', null));
        card.firstChild.append(title);
        card.append(el('p', 'activity-card-summary', d.summary));
        const tags = el('div', 'activity-card-badges');
        for (const value of [d.subjectId, d.formatId, d.participation]) if (value) tags.append(badge(humanize(value)));
        if (example) tags.append(badge('Template', 'activity-badge-example'));
        card.append(tags, el('p', 'activity-card-meta', [d.duration, humanize(d.lifecycle)].filter(Boolean).join(' · ')));
        grid.append(card);
      }
      host.append(grid);
    }
  }

  function catalogControls(results) {
    const wrap = el('div', 'activity-discovery');
    const search = field({ id: 'activity-search', label: 'Search activities', type: 'search', placeholder: 'Search by activity, topic or format', value: state.query });
    search.control.addEventListener('input', () => { state.query = search.value; renderCatalog(results); }, { signal: controller.signal });
    wrap.append(search.wrap);
    const primary = el('div', 'activity-filter-selects');
    for (const key of ['subjectId', 'formatId', 'participation']) {
      const row = el('label', 'page-label', DIMENSIONS[key]);
      const select = el('select', 'page-control');
      select.setAttribute('aria-label', DIMENSIONS[key]);
      const all = el('option', '', key === 'participation' ? 'Any participation' : `All ${DIMENSIONS[key].toLowerCase()}s`); all.value = ''; select.append(all);
      for (const value of [...new Set(catalog.flatMap(d => valuesOf(d[key])))].sort()) {
        const option = el('option', '', humanize(value)); option.value = value; select.append(option);
      }
      select.value = state.filters[key]?.[0] ?? '';
      select.addEventListener('change', () => { state.filters[key] = select.value ? [select.value] : []; renderCatalog(results); }, { signal: controller.signal });
      row.append(select); primary.append(row);
    }
    wrap.append(primary);
    const more = el('details', 'activity-filter-disclosure');
    more.append(el('summary', '', 'More filters'));
    const filters = el('div', 'activity-filters');
    for (const [key, label] of Object.entries(DIMENSIONS)) {
      if (['subjectId', 'formatId', 'participation'].includes(key)) continue;
      const values = [...new Set(catalog.flatMap(d => valuesOf(d[key])))].sort();
      if (!values.length) continue;
      const group = el('fieldset', 'activity-filter-group');
      group.append(el('legend', 'page-label', label));
      for (const value of values) {
        const box = checkbox({ label: humanize(value), checked: state.filters[key]?.includes(value) });
        box.control.addEventListener('change', () => {
          const selected = new Set(state.filters[key] ?? []);
          if (box.control.checked) selected.add(value); else selected.delete(value);
          state.filters[key] = [...selected]; renderCatalog(results);
        }, { signal: controller.signal });
        group.append(box.wrap);
      }
      filters.append(group);
    }
    const clear = button('Clear filters', 'page-button-secondary');
    clear.addEventListener('click', () => { state.filters = {}; refresh(); }, { signal: controller.signal });
    more.append(filters);
    const tools = el('div', 'activity-filter-tools'); tools.append(more, clear); wrap.append(tools);
    return wrap;
  }

  function startPanel(definition, mode, host, token, id) {
    const form = el('form', 'activity-start activity-form');
    form.append(el('h2', '', mode === 'planned' ? 'Plan this activity' : 'Start this activity'));
    const notice = errorLine();
    if (definition.access === 'restricted') {
      form.append(caption('Participation in this activity is restricted. Access arrangements must be defined by its organizer; the preview remains public.'));
      host.replaceChildren(form); return;
    }
    if (definition.restrictions?.start !== 'public') {
      form.append(caption(definition.restrictions?.start === 'organizer'
        ? 'An organizer sets up this activity. Its preview and instructions remain public.'
        : 'An account is required to save this activity. Its preview remains public.'));
      form.append(link('Open Me to sign in or enable organizing', {}, 'account'));
      if (id && definition.restrictions?.start === 'organizer') form.append(link('Open Organize', {}, 'organize'));
      if (!id || definition.restrictions?.start === 'organizer') {
        host.replaceChildren(form); return;
      }
    }
    const req = requirements(definition); form.append(req.block);
    const planned = mode === 'planned' ? field({ id: 'activity-plan-date', label: 'Planned date and time (optional)', type: 'datetime-local' }) : null;
    if (planned) form.append(planned.wrap);
    if (!id) form.append(caption(learning.guestDisclosure, 'page-caption activity-storage-notice'));
    const submit = button(mode === 'planned' ? 'Save plan' : 'Begin activity'); submit.type = 'submit';
    form.append(submit, notice);
    let busy = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !alive(token, id)) return;
      busy = true; submit.disabled = true; notice.textContent = '';
      try {
        const instance = await learning.createInstance({
          definitionId: definition.id, accountId: id, state: mode,
          plannedAt: planned?.value ? new Date(planned.value).toISOString() : null,
          acknowledgedRequirements: req.keys(),
        });
        if (!alive(token, id)) return;
        onChange(); announce(mode === 'planned' ? 'Activity planned.' : 'Activity started.');
        navigate('activities', { instance: instance.id });
      } catch (error) { if (alive(token, id)) reportError(notice, error); }
      finally { busy = false; submit.disabled = false; }
    }, { signal: controller.signal });
    host.replaceChildren(form);
    form.querySelector('h2').tabIndex = -1;
    form.querySelector('h2').focus({ preventScroll: true });
    form.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }

  function preview(page, definition, token, id) {
    if (!definition) { page.append(pageTitle('Activity not found'), caption('This activity is not in the published catalog.'), link('Browse activities')); return; }
    page.append(link('← All activities'), pageTitle(definition.title), el('p', 'activity-preview-summary', definition.summary));
    const article = el('article', 'activity-preview');
    article.append(body(definition), details(definition));
    const actions = el('div', 'page-actions activity-actions');
    const startHost = el('div');
    if (definition.availability === 'example') actions.append(caption('Template only. This example cannot be started; no event is currently offered.'));
    else {
      for (const [label, mode] of [['Start now', 'active'], ['Plan for later', 'planned']]) {
        const action = button(label, mode === 'active' ? 'page-button' : 'page-button-secondary');
        action.addEventListener('click', () => startPanel(definition, mode, startHost, token, id), { signal: controller.signal }); actions.append(action);
      }
      actions.append(link('Organize this activity', {}, 'organize'));
    }
    article.append(actions, startHost); page.append(article);
  }

  async function tracker(host, token, id) {
    host.append(caption('Loading your activities…'));
    try {
      const [instances, records] = await Promise.all([learning.listInstances({ accountId: id }), learning.listParticipations({ accountId: id })]);
      if (!alive(token, id)) return;
      host.replaceChildren();
      if (!id && instances.length) host.append(caption(learning.guestDisclosure));
      const byInstance = new Map(records.map(r => [r.instanceId, r]));
      const buckets = el('div', 'page-actions activity-tracker-filters');
      const list = el('div', 'activity-tracker-list');
      const draw = () => {
        list.replaceChildren();
        for (const control of buckets.children) control.setAttribute('aria-pressed', String(control.dataset.bucket === state.bucket));
        const filtered = instances.filter(i => state.bucket === 'all' || trackerStatus(i, byInstance.get(i.id)) === state.bucket);
        if (!filtered.length) list.append(caption(instances.length ? 'No activities in this view.' : 'No saved activities yet. Choose an activity to get started.'));
        for (const instance of filtered.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))) {
          const mine = byInstance.get(instance.id);
          const row = el('article', 'activity-instance');
          const title = el('h3', 'activity-instance-title'); title.append(link(instance.title, { instance: instance.id }));
          row.append(title, statusBadge(mine?.status ?? trackerStatus(instance, mine)));
          if (instance.organizerId) row.append(badge('Organized session'));
          if (instance.organizerId && instance.state === 'completed' && !mine) row.append(caption('Session finished · no completion submitted.'));
          if (instance.plannedAt) row.append(caption(formatDateTime(instance.plannedAt)));
          if (mine?.feedback) row.append(caption(mine.feedback));
          const open = link(mine && mine.status !== 'changes_requested' ? 'View record' : instance.state === 'planned' ? 'Open plan' : 'Resume', { instance: instance.id });
          row.append(open); list.append(row);
        }
      };
      for (const [key, label] of [['all', 'All'], ['planned', 'Planned'], ['active', 'In progress'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]) {
        const count = instances.filter(i => key === 'all' || trackerStatus(i, byInstance.get(i.id)) === key).length;
        const control = button(`${label} ${count}`, 'page-button-secondary'); control.dataset.bucket = key;
        control.addEventListener('click', () => { state.bucket = key; draw(); }, { signal: controller.signal }); buckets.append(control);
      }
      host.append(buckets, list); draw();
    } catch (error) { if (alive(token, id)) { host.replaceChildren(errorLine()); reportError(host.firstChild, error); } }
  }

  function completionForm(instance, definition, mine, token, id, archived = false) {
    const form = el('form', 'activity-form');
    const error = errorLine();
    if (mine) {
      form.append(el('h2', '', 'Your participation'), statusBadge(mine.status));
      if (mine.feedback) form.append(el('p', 'activity-feedback', `Feedback: ${mine.feedback}`));
      if (mine.status !== 'changes_requested' || archived) {
        if (mine.reflection) form.append(el('p', 'activity-record-text', mine.reflection));
        if (mine.artifactUrl) {
          const artifact = el('a', '', 'View artifact'); artifact.href = mine.artifactUrl; artifact.target = '_blank'; artifact.rel = 'noopener noreferrer'; form.append(artifact);
        }
        if (mine.submissionId) form.append(evidenceViewer.buttonFor(mine));
        form.append(caption(mine.status === 'completed' ? 'Self-reported completion. Added to your credentials.'
          : mine.status === 'verified' ? 'Participation verified. Added to your credentials.'
          : mine.status === 'pending' ? 'Your submission is saved and awaits verification.' : 'Changes were requested. This archived record can no longer be resubmitted.'));
        if (!instance.organizerId && !archived) form.append(link('Repeat this activity', { activity: definition.id }));
        return form;
      }
    }
    if (instance.state === 'cancelled') { form.append(caption('This activity was cancelled.')); return form; }
    form.append(el('h2', '', mine ? 'Update your submission' : 'Record completion'));
    const reflection = field({ id: 'activity-reflection', label: 'Reflection or progress notes (optional)', rows: 4, value: mine?.reflection ?? '' });
    const artifact = field({ id: 'activity-artifact', label: 'Artifact or evidence link (optional)', type: 'url', value: mine?.artifactUrl ?? '', hint: 'A full http(s) link. Do not include private or sensitive information.' });
    const methods = el('fieldset', 'page-field'); methods.append(el('legend', 'page-label', 'Completion method'));
    const radios = [];
    for (const method of definition.completionMethods) {
      const row = el('label', 'page-checkbox'); const control = document.createElement('input');
      control.type = 'radio'; control.name = 'completion-method'; control.value = method;
      control.checked = method === (mine?.method ?? definition.completionMethods[0]); radios.push(control);
      row.append(control, document.createTextNode(METHODS[method])); methods.append(row);
    }
    const upload = field({ id: 'activity-evidence', label: 'Evidence files (optional)', type: 'file', hint: 'Up to 3 files, 2 MB each, 4 MB total. A link can be used instead.' });
    upload.control.multiple = true;
    if (!id) upload.wrap.replaceChildren(caption('Sign in to upload files. An evidence link can be saved in this browser without an account.'));
    const sync = () => { upload.wrap.hidden = radios.find(r => r.checked)?.value !== 'evidence'; };
    for (const radio of radios) radio.addEventListener('change', sync, { signal: controller.signal }); sync();
    const submit = button(mine ? 'Resubmit completion' : 'Save completion'); submit.type = 'submit';
    form.append(reflection.wrap, artifact.wrap, methods, upload.wrap);
    if (!id) form.append(caption(learning.guestDisclosure));
    if (instance.organizerId) form.append(caption('Submitted work is visible to this session’s organizer and authorized reviewers.'));
    form.append(submit, error);
    let busy = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || !alive(token, id)) return;
      busy = true; submit.disabled = true; error.textContent = '';
      try {
        const method = radios.find(r => r.checked)?.value;
        const files = method === 'evidence' && id ? [...upload.control.files] : [];
        if (files.length > 3 || files.some(f => f.size > 2 * 1024 * 1024) || files.reduce((sum, f) => sum + f.size, 0) > 4 * 1024 * 1024) throw new Error('Evidence is limited to 3 files, 2 MB each and 4 MB total.');
        const evidence = await Promise.all(files.map(async file => ({ name: file.name, type: file.type, size: file.size, bytes: await file.arrayBuffer() })));
        const record = await learning.completeInstance(instance.id, { accountId: id, method, reflection: reflection.value, artifactUrl: artifact.value, evidence });
        // Finishing personal work closes that undertaking, not a group's session.
        // A saved record is never reported as a failed completion if closing fails.
        if (!instance.organizerId) {
          try {
            if (instance.state === 'planned') await learning.updateInstance(instance.id, { state: 'active' }, { accountId: id });
            if (instance.state !== 'completed') await learning.updateInstance(instance.id, { state: 'completed' }, { accountId: id });
          } catch { announce('Completion saved; the activity state could not be updated.'); }
        }
        if (!alive(token, id)) return;
        announce(record.status === 'pending' ? 'Submitted for verification.' : 'Completion saved.'); onChange(); await refresh();
      } catch (caught) { if (alive(token, id)) reportError(error, caught); }
      finally { busy = false; submit.disabled = false; }
    }, { signal: controller.signal });
    return form;
  }

  function planEditor(instance, token, id) {
    const disclosure = el('details', 'activity-details'); disclosure.append(el('summary', '', 'Plan and working notes'));
    const form = el('form', 'activity-form');
    let localDate = '';
    if (instance.plannedAt) { const d = new Date(instance.plannedAt); localDate = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
    const date = field({ id: 'activity-working-date', label: 'Planned date and time', type: 'datetime-local', value: localDate });
    const notes = field({ id: 'activity-working-notes', label: 'Working notes', rows: 5, value: instance.notes });
    const save = button('Save notes and plan', 'page-button-secondary'); save.type = 'submit'; const error = errorLine();
    form.append(date.wrap, notes.wrap, save, error);
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (save.disabled || !alive(token, id)) return; save.disabled = true;
      try {
        await learning.updateInstance(instance.id, { plannedAt: date.value ? new Date(date.value).toISOString() : null, notes: notes.value }, { accountId: id });
        if (alive(token, id)) { error.textContent = ''; announce('Plan and notes saved.'); }
      } catch (caught) { if (alive(token, id)) reportError(error, caught); }
      finally { save.disabled = false; }
    }, { signal: controller.signal });
    disclosure.append(form); return disclosure;
  }

  async function invitation(host, token, id) {
    if (!id) {
      host.append(pageTitle('Activity invitation'), caption('Sign in to join an organized session. The activity catalog and all published instructions remain public.'), link('Open Me to sign in', {}, 'account'), link('Browse activities'));
      return;
    }
    const invited = await learning.getJoinPreview(state.instance, { accountId: id });
    if (!alive(token, id)) return;
    if (!invited) { host.append(pageTitle('Invitation unavailable'), caption('This session may be closed, restricted, or no longer available.'), link('Browse activities')); return; }
    const definition = byId.get(invited.definitionId);
    host.append(pageTitle(invited.title), caption(formatDateTime(invited.plannedAt)), link('Preview activity', { activity: invited.definitionId }));
    if (!definition) return;
    const req = requirements(definition); const form = el('form', 'activity-form');
    const join = button('Join activity'); join.type = 'submit'; const error = errorLine();
    form.append(req.block, caption('Joining shares your participation with the organizer. Other participants do not see your submitted work.'), join, error);
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (join.disabled || !alive(token, id)) return; join.disabled = true;
      try { await learning.joinInstance(invited.id, { accountId: id, acknowledgedRequirements: req.keys() }); if (alive(token, id)) { announce('Activity joined.'); await refresh(); } }
      catch (caught) { if (alive(token, id)) reportError(error, caught); }
      finally { join.disabled = false; }
    }, { signal: controller.signal }); host.append(form);
  }

  async function instancePage(host, token, id) {
    try {
      const instance = await learning.getInstance(state.instance, { accountId: id });
      if (!alive(token, id)) return;
      host.replaceChildren(link('← All activities'));
      if (!instance) { await invitation(host, token, id); return; }
      const definition = byId.get(instance.definitionId);
      host.append(pageTitle(instance.title));
      const stage = el('p', 'activity-instance-meta');
      if (instance.organizerId) stage.append(document.createTextNode('Session: '));
      stage.append(statusBadge(instance.state)); host.append(stage);
      if (instance.plannedAt) host.append(caption(`Planned ${formatDateTime(instance.plannedAt)}`));
      const records = await learning.listParticipations({ accountId: id, instanceId: instance.id });
      if (!alive(token, id)) return;
      const mine = records.find(r => !id || r.accountId === id);
      if (!definition || definition.availability !== 'available') {
        host.append(caption('This activity is archived. Saved notes and participation remain available; new completion is no longer offered.'));
        if (instance.notes) host.append(el('h2', '', 'Working notes'), el('p', 'activity-record-text', instance.notes));
        if (mine) host.append(completionForm(instance, definition, mine, token, id, true));
        else host.append(caption('No completion was submitted.'));
        return;
      }
      host.append(link('Full activity preview', { activity: definition.id }));
      const instructions = el('details', 'activity-details'); instructions.open = true;
      instructions.append(el('summary', '', 'Instructions and materials'), body(definition)); host.append(instructions);
      if (instance.organizerId) {
        host.append(caption('Organized session. Your completion is recorded separately from the session’s progress.'));
        if (instance.organizerId === id) host.append(link('Manage in Organize', { instance: instance.id }, 'organize'));
      } else host.append(planEditor(instance, token, id));
      host.append(completionForm(instance, definition, mine, token, id));
      if (!instance.organizerId && ['planned', 'active'].includes(instance.state) && !mine) {
        const actions = el('div', 'page-actions'); const error = errorLine();
        for (const [next, label] of [...(instance.state === 'planned' ? [['active', 'Start activity']] : []), ['cancelled', 'Cancel activity']]) {
          const control = button(label, 'page-button-secondary');
          control.addEventListener('click', async () => {
            if (control.disabled || !alive(token, id)) return;
            if (next === 'cancelled' && !globalThis.confirm('Cancel this activity? Its saved notes will remain.')) return;
            control.disabled = true;
            try { await learning.updateInstance(instance.id, { state: next }, { accountId: id }); if (alive(token, id)) await refresh(); }
            catch (caught) { if (alive(token, id)) reportError(error, caught); }
            finally { control.disabled = false; }
          }, { signal: controller.signal }); actions.append(control);
        }
        host.append(actions, error);
      }
    } catch (error) { if (alive(token, id)) { host.replaceChildren(pageTitle('Activity unavailable'), errorLine()); reportError(host.lastChild, error); } }
  }

  async function render(container, options = {}) {
    if (!container) return;
    controller?.abort(); controller = new AbortController();
    const token = ++generation; const id = accountId();
    evidenceViewer?.release();
    evidenceViewer = createEvidenceViewer({ learning, accountId: id, isCurrent: () => alive(token, id) });
    Object.assign(state, { container, activity: options.activity ?? null, instance: options.instance ?? null });
    if (options.section !== undefined) state.tab = options.section === 'my-activities' ? 'mine' : 'discover';
    if (options.query !== undefined) state.query = options.query;
    if (options.filters !== undefined) state.filters = options.filters ?? {};
    const page = el('div', 'activity-page');
    page.dataset.activity = state.activity ?? '';
    page.dataset.instance = state.instance ?? '';
    container.replaceChildren(page);
    if (state.activity) { preview(page, byId.get(state.activity), token, id); return; }
    if (state.instance) { page.append(caption('Loading activity…')); await instancePage(page, token, id); return; }
    page.append(pageTitle('Activities'));
    const tabs = el('nav', 'activity-tabs'); tabs.setAttribute('aria-label', 'Activity views');
    for (const [value, label] of [['discover', 'Discover'], ['mine', 'My activities']]) {
      const control = button(label, 'page-button-secondary'); control.setAttribute('aria-pressed', String(state.tab === value));
      control.addEventListener('click', () => navigate('activities', value === 'mine' ? { section: 'my-activities' } : {}), { signal: controller.signal }); tabs.append(control);
    }
    page.append(tabs);
    if (state.tab === 'mine') {
      const host = section('Your activities', 'activity-tracker'); page.append(host); await tracker(host, token, id);
    } else {
      const results = el('div', 'activity-results');
      page.append(catalogControls(results), results); renderCatalog(results);
    }
  }
  async function refresh() { if (state.container) await render(state.container, state); }
  function destroy() { ++generation; controller?.abort(); evidenceViewer?.release(); state.container = null; }
  function getState() { return { query: state.query, filters: structuredClone(state.filters), activity: state.activity, instance: state.instance, tab: state.tab }; }
  return { render, refresh, destroy, getState };
}
