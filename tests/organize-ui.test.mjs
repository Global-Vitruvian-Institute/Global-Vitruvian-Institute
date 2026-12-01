import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
// Explicit fixtures: the model intentionally contains no built-in catalog.
import { createOrganizeUi, organizableDefinitions, summarizeOrganizing } from '../reader/public/organize-ui.js';

const SOURCE = fileURLToPath(new URL('../reader/public/organize-ui.js', import.meta.url));

test('summarizeOrganizing counts states, verification, participants and instances', () => {
  const instances = [
    { id: 'i1', state: 'planned', organizerId: 'a' },
    { id: 'i2', state: 'active', organizerId: 'a' },
    { id: 'i3', state: 'completed', organizerId: 'a' },
    { id: 'i4', state: 'cancelled', organizerId: 'a' },
    { id: 'i5', state: 'planned', organizerId: 'a' },
  ];
  const participations = [
    { id: 'p1', instanceId: 'i1', accountId: 'x', status: 'pending' },
    { id: 'p2', instanceId: 'i1', accountId: 'y', status: 'pending' },
    { id: 'p3', instanceId: 'i2', accountId: 'x', status: 'verified' },
    { id: 'p4', instanceId: 'i3', accountId: 'z', status: 'completed' },
  ];

  const summary = summarizeOrganizing(instances, participations);
  assert.deepEqual(summary.byState, { planned: 2, active: 1, completed: 1, cancelled: 1 });
  assert.equal(summary.pendingVerification, 2);
  assert.equal(summary.participants, 3);
  assert.equal(summary.organizedCount, 5);
});

test('summarizeOrganizing is stable on empty and malformed input', () => {
  assert.deepEqual(summarizeOrganizing(), {
    byState: { planned: 0, active: 0, completed: 0, cancelled: 0 },
    pendingVerification: 0,
    participants: 0,
    organizedCount: 0,
  });
  assert.deepEqual(summarizeOrganizing([null, 'x', { state: 'draft' }], [null]).byState, {
    planned: 0, active: 0, completed: 0, cancelled: 0,
  });
});

test('summarizeOrganizing does not mutate its inputs', () => {
  const instances = [{ id: 'i1', state: 'planned', organizerId: 'a' }];
  const participations = [{ id: 'p1', accountId: 'x', status: 'pending' }];
  summarizeOrganizing(instances, participations);
  assert.deepEqual(instances, [{ id: 'i1', state: 'planned', organizerId: 'a' }]);
  assert.deepEqual(participations, [{ id: 'p1', accountId: 'x', status: 'pending' }]);
});

test('organizableDefinitions keeps all available definitions across independent axes, sorted', () => {
  const definitions = [
    { id: 'z-event', title: 'Zeta', availability: 'available', coordination: 'independent', lifecycle: 'event' },
    { id: 'a-session', title: 'Alpha', availability: 'available', coordination: 'independent', lifecycle: 'session' },
    { id: 'm-organized', title: 'Middle', availability: 'available', coordination: 'organized', lifecycle: 'habit' },
    { id: 'example', title: 'Example', availability: 'example', coordination: 'organized', lifecycle: 'event' },
    { id: 'habit', title: 'Habit', availability: 'available', coordination: 'independent', lifecycle: 'habit' },
    { id: 'project', title: 'Project', availability: 'available', coordination: 'independent', lifecycle: 'project' },
  ];

  const result = organizableDefinitions(definitions);
  assert.deepEqual(result.map((definition) => definition.id), ['a-session', 'habit', 'm-organized', 'project', 'z-event']);
  assert.equal(result.length, 5);
});

test('organizableDefinitions excludes examples and does not mutate its input', () => {
  const definitions = [
    { id: 'kept', title: 'Kept', availability: 'available', coordination: 'organized', lifecycle: 'event' },
    { id: 'dropped', title: 'Dropped', availability: 'example', coordination: 'organized', lifecycle: 'event' },
  ];
  const before = definitions.map((definition) => definition.id);
  const result = organizableDefinitions(definitions);
  assert.deepEqual(result.map((definition) => definition.id), ['kept']);
  assert.deepEqual(definitions.map((definition) => definition.id), before);
  assert.notEqual(result, definitions);
});

test('organizableDefinitions includes individual practice but not read-only templates', () => {
  const ids = organizableDefinitions([
    { id: 'practice', title: 'Practice', availability: 'available', participation: 'individual', coordination: 'independent', lifecycle: 'habit' },
    { id: 'template', title: 'Template', availability: 'example', coordination: 'organized' },
  ]).map(definition => definition.id);
  assert.deepEqual(ids, ['practice']);
  assert.deepEqual(organizableDefinitions(null), []);
});

test('the module imports in Node without a DOM', async () => {
  assert.equal(typeof document, 'undefined');
  const module = await import('../reader/public/organize-ui.js');
  assert.equal(typeof module.createOrganizeUi, 'function');
  assert.equal(typeof module.summarizeOrganizing, 'function');
  assert.equal(typeof module.organizableDefinitions, 'function');
});

function dom() {
  class Node {
    constructor(tag) { this.tagName = tag; this.children = []; this.events = {}; this.value = ''; this.text = ''; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(x => x.textContent).join(''); }
    append(...nodes) { this.children.push(...nodes); if (this.tagName === 'select' && !this.value) this.value = nodes[0]?.value ?? ''; }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    setAttribute() {}
    focus() {}
    querySelector() { return null; }
    addEventListener(name, fn) { (this.events[name] ??= []).push(fn); }
    async fire(name) { await Promise.all((this.events[name] ?? []).map(fn => fn({ preventDefault() {} }))); }
  }
  return {
    document: { baseURI: 'https://example.test/reader/', createElement: tag => new Node(tag), createTextNode: text => { const n = new Node('#text'); n.textContent = text; return n; } },
    host: new Node('host'),
    all: function all(node, predicate) { return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]; },
  };
}
const practice = {
  id: 'practice', title: 'Practice', summary: 'An individual practice.', availability: 'available',
  coordination: 'independent', lifecycle: 'habit', participation: 'individual',
  requirements: [{ kind: 'warning', text: 'Published warning' }, { kind: 'recommendation', text: 'Published recommendation' }, { kind: 'requirement', key: 'ack', text: 'Published requirement' }],
};
const organizer = { accountType: 'learner', roles: ['organizer'] };

test('creation shows every requirement, supports submit and prevents duplicate writes', async () => {
  const { document, host, all } = dom();
  globalThis.document = document;
  try {
    const calls = [];
    let resolveCreate;
    const ui = createOrganizeUi({ definitions: [practice], accountId: () => 'owner', learning: {
      getProfile: async () => organizer, listInstances: async () => [],
      createInstance: input => { calls.push(input); return new Promise(resolve => { resolveCreate = resolve; }); },
      getInstance: async () => null,
    } });
    await ui.render(host);
    assert.match(host.textContent, /Published warning/);
    assert.match(host.textContent, /Published recommendation/);
    assert.match(host.textContent, /Published requirement/);
    const form = all(host, n => n.tagName === 'form')[0];
    await form.fire('submit');
    assert.equal(calls.length, 0);
    all(host, n => n.id === 'organize-acknowledge-2')[0].checked = true;
    all(host, n => n.id === 'organize-instance-title')[0].value = 'My practice';
    all(host, n => n.id === 'organize-instance-planned')[0].value = '2026-12-01T10:30';
    all(host, n => n.id === 'organize-instance-notes')[0].value = 'Notes';
    const first = form.fire('submit');
    await form.fire('submit');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].title, 'My practice');
    assert.equal(calls[0].organizerId, 'owner');
    assert.equal(calls[0].notes, 'Notes');
    assert.ok(Number.isFinite(Date.parse(calls[0].plannedAt)));
    assert.deepEqual(calls[0].acknowledgedRequirements, ['ack']);
    resolveCreate({ id: 'created' });
    await first;
    await form.fire('submit');
    assert.equal(calls.length, 1, 'detached form cannot create again');
    ui.destroy();
  } finally { delete globalThis.document; }
});

test('workspace has roster, editable instance, invitation, evidence and only other-participant verification', async () => {
  const { document, host, all } = dom();
  globalThis.document = document;
  try {
    const calls = [];
    const instance = { id: 'i:1', definitionId: 'practice', title: 'Session', state: 'planned', organizerId: 'owner', ownerId: 'owner', participantIds: ['owner', 'other', 'joined'], acknowledgedRequirements: ['ack'] };
    const learning = {
      getProfile: async () => organizer, getInstance: async () => instance,
      listParticipations: async () => [
        { id: 'self', accountId: 'owner', status: 'pending' },
        { id: 'other', accountId: 'other', status: 'pending', artifactUrl: 'https://example.test/evidence', feedback: 'Earlier feedback' },
      ],
      updateInstance: async (...args) => calls.push(['update', ...args]),
      verifyParticipation: async (...args) => calls.push(['verify', ...args]),
    };
    const ui = createOrganizeUi({ learning, definitions: [practice], accountId: () => 'owner' });
    await ui.render(host, { instance: 'i:1' });
    assert.match(host.textContent, /Joined · No completion submitted/);
    assert.match(host.textContent, /Earlier feedback/);
    assert.equal(all(host, n => n.tagName === 'a')[0].href, 'https://example.test/evidence');
    assert.equal(all(host, n => n.id === 'organize-feedback-self').length, 0);
    const invitation = all(host, n => n.id === 'organize-invitation')[0];
    assert.equal(invitation.readOnly, true);
    assert.equal(invitation.value, 'https://example.test/reader/?view=activities&instance=i%3A1');
    all(host, n => n.id === 'organize-instance-title')[0].value = 'Edited';
    await all(host, n => n.tagName === 'form')[0].fire('submit');
    assert.equal(calls[0][2].title, 'Edited');
    const form = all(host, n => n.tagName === 'form').at(-1);
    const decision = all(form, n => n.tagName === 'select')[0];
    decision.value = 'changes_requested';
    await form.fire('submit');
    assert.equal(calls.length, 1);
    all(host, n => n.id === 'organize-feedback-other')[0].value = 'Please revise';
    await form.fire('submit');
    assert.equal(calls[1][1], 'other');
    assert.equal(calls[1][2].status, 'changes_requested');
    assert.equal(calls[1][2].feedback, 'Please revise');
    await all(host, n => n.tagName === 'form')[1].fire('submit');
    assert.deepEqual(calls[2][2], { state: 'active' });
    ui.destroy();
  } finally { delete globalThis.document; }
});

test('stale organizer data and unauthorized evidence never enter the page', async () => {
  const { document, host, all } = dom();
  globalThis.document = document;
  try {
    let id = 'old';
    let resolveOld;
    let reads = 0;
    const ui = createOrganizeUi({ definitions: [practice], accountId: () => id, learning: {
      getProfile: account => account === 'old' ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve({ accountType: 'learner', roles: [] }),
      listInstances: async () => [{ title: 'PRIVATE OLD DATA' }],
      getInstance: async () => ({ organizerId: 'someone-else' }),
      listParticipations: async () => { reads += 1; return []; },
    } });
    const stale = ui.render(host);
    id = 'new';
    await ui.refresh();
    resolveOld(organizer);
    await stale;
    assert.ok(!host.textContent.includes('PRIVATE OLD DATA'));
    assert.match(host.textContent, /Go to Me/);
    assert.equal(all(host, n => n.tagName === 'form').length, 0);
    ui.destroy();
    const secure = createOrganizeUi({ definitions: [practice], accountId: () => 'owner', learning: {
      getProfile: async () => organizer, getInstance: async () => ({ organizerId: 'someone-else' }),
      listParticipations: async () => { reads += 1; return [{ reflection: 'PRIVATE EVIDENCE' }]; },
    } });
    await secure.render(host, { instance: 'unrelated' });
    assert.equal(reads, 0);
    assert.ok(!host.textContent.includes('PRIVATE EVIDENCE'));
    secure.destroy();
  } finally { delete globalThis.document; }
});

test('the source uses the organize panel class and no inline style block', async () => {
  const source = await readFile(SOURCE, 'utf8');
  assert.match(source, /organize-panel/);
  assert.doesNotMatch(source, /<style/);
  assert.doesNotMatch(source, /innerHTML/);
});
