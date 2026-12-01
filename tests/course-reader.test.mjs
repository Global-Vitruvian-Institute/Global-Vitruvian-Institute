import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourseReader, namespacePrefix } from '../reader/public/course-reader.js';

test('module can be imported without a DOM', () => {
  assert.equal(typeof createCourseReader, 'function');
  assert.equal(typeof globalThis.document, 'undefined');
});

test('namespace is deterministic, CSS-safe and delimits source IDs', () => {
  const prefix = namespacePrefix('Orientation');
  assert.equal(prefix, namespacePrefix('Orientation'));
  assert.match(prefix, /^[a-z][a-z0-9-]*--$/);
  assert.equal(prefix + 'what-brought-you-here', namespacePrefix('Orientation') + 'what-brought-you-here');
});

test('namespaces distinguish whitespace, punctuation, case and Unicode identities', () => {
  const ids = ['', 'empty', 'Orientation', 'orientation', 'A B', 'A-B', 'A_B',
    'A/B', 'A#B', 'A%B', 'A--B', 'é', 'e\u0301', '中文', '😀', 'a😀', '\0'];
  const prefixes = ids.map(namespacePrefix);
  assert.equal(new Set(prefixes).size, ids.length);
  for (const prefix of prefixes) assert.match(prefix, /^[a-z][a-z0-9-]*--$/);
});

test('encoding separates code points rather than concatenating ambiguous hex', () => {
  assert.notEqual(namespacePrefix('\u0001\u0023'), namespacePrefix('\u0012\u0003'));
  assert.notEqual(namespacePrefix('a--'), namespacePrefix('a') + '-');
});

test('source IDs and activity identities need not be mutated to obtain a namespace', () => {
  const note = Object.freeze({ id: 'Orientation', activity: 'Orientation#what-brought-you-here' });
  const prefix = namespacePrefix(note.id);
  assert.equal(note.id, 'Orientation');
  assert.equal(note.activity, 'Orientation#what-brought-you-here');
  assert.notEqual(prefix + 'what-brought-you-here', note.activity);
});
