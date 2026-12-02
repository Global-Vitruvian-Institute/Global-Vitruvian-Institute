import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarizeParticipations, identityFacts, createMeUi } from '../reader/public/me-ui.js';

const definitions = [
  { id: 'Breath', title: 'Breath' },
  { id: 'Movement', title: 'Movement' },
];

test('only completed and verified participations produce credentials', () => {
  const records = [
    { id: 'p1', instanceId: 'i1', definitionId: 'Breath', status: 'completed', method: 'self-report', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'p2', instanceId: 'i2', definitionId: 'Movement', status: 'verified', method: 'evidence', createdAt: '2026-01-02T00:00:00.000Z' },
    { id: 'p3', instanceId: 'i3', definitionId: 'Breath', status: 'pending', method: 'evidence', createdAt: '2026-01-03T00:00:00.000Z' },
    { id: 'p4', instanceId: 'i4', definitionId: 'Movement', status: 'changes_requested', method: 'evidence', createdAt: '2026-01-04T00:00:00.000Z' },
  ];
  const summary = summarizeParticipations(records, definitions);
  assert.deepEqual(summary.credentials.map((credential) => credential.participationId), ['p1', 'p2']);
  assert.deepEqual(summary.credentials.map((credential) => credential.status), ['completed', 'verified']);
  assert.equal(summary.completed, 1);
  assert.equal(summary.verified, 1);
  assert.equal(summary.pending, 1);
  assert.equal(summary.changes_requested, 1);
  assert.equal(summary.total, 4);
});

test('a credential title comes from the definition and falls back to its id', () => {
  const summary = summarizeParticipations([
    { id: 'p1', instanceId: 'i1', definitionId: 'Breath', status: 'completed', method: 'self-report', createdAt: null },
    { id: 'p2', definitionId: 'not-published', status: 'verified', method: 'organizer', createdAt: null },
  ], definitions);
  assert.equal(summary.credentials[0].title, 'Breath');
  assert.equal(summary.credentials[1].title, 'not-published');
  assert.equal(summary.credentials[0].method, 'self-report');
  assert.equal(summary.credentials[1].instanceId, undefined);
});

test('empty input yields zero counts and no credentials', () => {
  const summary = summarizeParticipations();
  assert.deepEqual(summary.credentials, []);
  assert.equal(summary.total, 0);
  assert.equal(summary.completed, 0);
});

test('identityFacts labels account types and fills empty lists', () => {
  assert.deepEqual(identityFacts({ accountType: 'learner', roles: [], qualifications: [] }), [
    ['Account type', 'Learner'],
    ['Roles', 'None yet'],
    ['Qualifications', 'None yet'],
  ]);
  const organizer = identityFacts({
    accountType: 'educator-organizer',
    roles: ['organizer', 'facilitator'],
    qualifications: ['site-access'],
  });
  assert.equal(organizer[0][1], 'Educator / organizer');
  assert.equal(organizer[1][1], 'Organizer, Facilitator');
  assert.equal(organizer[2][1], 'site-access');
});

test('identityFacts tolerates qualification objects and a missing profile', () => {
  const rows = identityFacts({
    accountType: 'learner',
    roles: ['educator'],
    qualifications: [{ id: 'site-access', label: 'Site access' }, 'issued-certificate'],
  });
  assert.equal(rows[2][1], 'Site access, issued-certificate');
  assert.deepEqual(identityFacts(null)[1], ['Roles', 'None yet']);
});

test('the module imports without a DOM and exposes the Me API', () => {
  assert.equal(typeof createMeUi, 'function');
  const ui = createMeUi({ learning: {}, definitions });
  assert.equal(typeof ui.mount, 'function');
  assert.equal(typeof ui.refresh, 'function');
  assert.equal(typeof ui.destroy, 'function');
});

// Minimal DOM for behavioral unit tests; no browser or shared production helpers.
function dom() {
  class Node {
    constructor(tag) { this.tagName = tag; this.children = []; this.events = {}; this.value = ''; this.text = ''; this.classList = { add() {} }; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text + this.children.map(x => x.textContent).join(''); }
    append(...nodes) { this.children.push(...nodes); if (this.tagName === 'select' && !this.value) this.value = nodes[0]?.value ?? ''; }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    setAttribute() {}
    focus() { document.activeElement = this; }
    querySelector(selector) {
      const find = node => node.className === 'me-profile-editor' ? node.children.find(child => child.tagName === 'summary') : node.children.map(find).find(Boolean);
      return selector === '.me-profile-editor > summary' ? find(this) ?? null : null;
    }
    addEventListener(name, fn) { (this.events[name] ??= []).push(fn); }
    async fire(name) { await Promise.all((this.events[name] ?? []).map(fn => fn({ preventDefault() {} }))); }
  }
  const document = { createElement: tag => new Node(tag), createTextNode: text => { const n = new Node('#text'); n.textContent = text; return n; }, createDocumentFragment: () => new Node('fragment') };
  return { document, host: new Node('host'), all: function all(node, predicate) { return [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => all(child, predicate))]; } };
}

function learningStub(overrides = {}) {
  return {
    getProfile: async () => ({ accountType: 'learner', roles: [], qualifications: [] }),
    listParticipations: async () => [], listInstances: async () => [], ...overrides,
  };
}

test('Me orders records first, saves roles explicitly once, then notifies after its render', async () => {
  const { document, host, all } = dom();
  globalThis.document = document;
  try {
    const calls = [];
    let resolveSave;
    const learning = learningStub({ saveProfile: (id, patch) => { calls.push([id, patch]); return new Promise(resolve => { resolveSave = resolve; }); } });
    const ui = createMeUi({ learning, accountId: () => 'alice', onChange: () => calls.push(host.textContent.includes('Credentials') ? 'rendered' : 'missing') });
    await ui.mount(host);
    const headings = all(host, n => n.tagName === 'h2').map(n => n.textContent);
    assert.deepEqual(headings, ['Credentials', 'Qualifications and badges', 'Your activities', 'Account']);
    assert.equal(all(host, n => n.tagName === 'details').length, 1);
    const role = all(host, n => n.id === 'me-role-organizer')[0];
    role.checked = true;
    await role.fire('change');
    assert.equal(calls.length, 0);
    const form = all(host, n => n.tagName === 'form')[0];
    const first = form.fire('submit');
    await form.fire('submit');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'alice');
    assert.ok(calls[0][1].roles.includes('organizer'));
    resolveSave();
    await first;
    assert.equal(calls[1], 'rendered');
    assert.equal(document.activeElement.tagName, 'summary');
    ui.destroy();
  } finally { delete globalThis.document; }
});

test('guest Me has no role editor and stale account renders cannot commit', async () => {
  const { document, host, all } = dom();
  globalThis.document = document;
  try {
    let id = null;
    let resolveOld;
    const ui = createMeUi({ accountId: () => id, learning: learningStub({
      getProfile: account => account === 'old' ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve({ accountType: 'learner', roles: [], qualifications: [account ?? 'Guest record'] }),
    }) });
    await ui.mount(host);
    assert.equal(all(host, n => n.tagName === 'form').length, 0);
    id = 'old';
    const stale = ui.refresh();
    id = 'new';
    await ui.refresh();
    resolveOld({ qualifications: ['PRIVATE OLD DATA'] });
    await stale;
    assert.ok(!host.textContent.includes('PRIVATE OLD DATA'));
    assert.ok(host.textContent.includes('new'));
    id = 'old';
    const destroyed = ui.refresh();
    ui.destroy();
    resolveOld({ qualifications: ['PRIVATE OLD DATA'] });
    await destroyed;
    assert.equal(host.children.length, 0);
  } finally { delete globalThis.document; }
});

test('the source carries the credentials hook and no inline style element', () => {
  const source = readFileSync(new URL('../reader/public/me-ui.js', import.meta.url), 'utf8');
  assert.ok(source.includes('me-credentials'));
  assert.ok(!source.includes('<style'));
});
