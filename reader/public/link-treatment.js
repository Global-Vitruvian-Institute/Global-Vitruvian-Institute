/** Shared, accessible link presentation. Classification is not URL validation. */
export function externalLinkKind(href) {
  if (typeof href !== 'string') return null;
  const value = href.trim();
  if (/^(?:https?:\/\/|\/\/)/i.test(value)) return 'external';
  if (/^mailto:/i.test(value)) return 'email';
  return null;
}

/** Constant markup shared with the safe Markdown renderer, never user HTML. */
export function externalLinkSuffix(kind = 'external') {
  if (kind === 'external') {
    return '<span class="link-external-mark" aria-hidden="true" data-link-marker="external">↗</span><span class="visually-hidden" data-link-marker="external"> (external site, opens in a new tab)</span>';
  }
  if (kind === 'email') {
    return '<span class="visually-hidden" data-link-marker="email"> (opens your email app)</span>';
  }
  return '';
}

const decoratedLinks = new WeakMap();
const markerKinds = new Set(['external', 'email', 'explore']);
let descriptionSequence = 0;
const generatedTitle = kind => kind === 'email' ? 'Opens your email app' : 'External site, opens in a new tab';

/** Adopt renderer-owned attributes, without mistaking authored titles for ours. */
function rendererState(link) {
  const owned = new Set((link.getAttribute('data-link-owned') || '').split(/\s+/));
  const kind = link.dataset.linkDestination;
  const state = { attributes: new Map(), classes: new Set() };
  if (!['external', 'email'].includes(kind)) return state;
  for (const [key, name, value] of [
    ['destination', 'data-link-destination', kind],
    ['title', 'title', generatedTitle(kind)],
    ['target', 'target', '_blank'],
    ['rel', 'rel', 'noreferrer noopener'],
  ]) {
    if (owned.has(key) && link.getAttribute(name) === value) {
      state.attributes.set(name, { before: null, after: value });
    }
  }
  if (owned.has('external-class')) state.classes.add('external-link');
  link.removeAttribute('data-link-owned');
  return state;
}

// Restore only values still owned by us: subsequent author edits win.
function restore(link, state) {
  if (!state) return;
  for (const [name, { before, after }] of state.attributes) {
    if (link.getAttribute(name) !== after) continue;
    if (before === null) link.removeAttribute(name);
    else link.setAttribute(name, before);
  }
  if (state.descriptionId) {
    const current = (link.getAttribute('aria-describedby') || '').split(/\s+/);
    if (current.includes(state.descriptionId)) {
      const ids = current.filter(id => id && id !== state.descriptionId);
      if (ids.length || state.descriptionBefore === '') link.setAttribute('aria-describedby', ids.join(' '));
      else link.removeAttribute('aria-describedby');
    }
  }
  for (const name of state.classes) link.classList.remove(name);
}

function setAttribute(link, state, name, value) {
  const before = link.getAttribute(name);
  if (before === value) return;
  state.attributes.set(name, { before, after: value });
  link.setAttribute(name, value);
}

function addClass(link, state, name) {
  if (link.classList.contains(name)) return;
  state.classes.add(name);
  link.classList.add(name);
}

function addMarker(link, kind, text, className, hidden = false) {
  const span = link.ownerDocument.createElement('span');
  span.dataset.linkMarker = kind;
  span.className = className;
  if (hidden) span.setAttribute('aria-hidden', 'true');
  span.textContent = text;
  link.append(span);
  return span;
}

function describe(link, state, kind, text) {
  const span = addMarker(link, kind, text, 'visually-hidden');
  // An authored accessible name overrides child text. Keep it, and expose the
  // destination as a description rather than silently losing the warning.
  if (link.hasAttribute('aria-label') || link.hasAttribute('aria-labelledby')) {
    let id;
    do { id = `link-marker-description-${++descriptionSequence}`; }
    while (link.ownerDocument.getElementById(id));
    span.id = id;
    state.descriptionId = id;
    state.descriptionBefore = link.getAttribute('aria-describedby');
    link.setAttribute('aria-describedby', `${state.descriptionBefore || ''} ${id}`.trim());
  }
}

function externalTitle(href, newTab) {
  let hostname = '';
  try { hostname = new URL(href, 'https://link.invalid/').hostname; } catch { /* classification is not validation */ }
  const action = `external site${newTab ? ', opens in a new tab' : ''}`;
  return hostname ? `${hostname} (${action})` : action;
}

/**
 * null courseNoteIds means Explore/no course context. Only data-note-id links
 * can leave the course. Markers are owned presentation; authored nodes remain
 * intact. Include anchors without href so removed destinations are cleaned up.
 */
export function decorateLinkDestinations(root, { courseNoteIds = null, hrefForCourseNote = null } = {}) {
  const course = courseNoteIds === null ? null : new Set(courseNoteIds);
  const links = [...root.querySelectorAll('a')];
  if (root.matches?.('a')) links.unshift(root);
  for (const link of links) {
    restore(link, decoratedLinks.get(link) || rendererState(link));
    for (const marker of link.querySelectorAll('[data-link-marker]')) {
      if (markerKinds.has(marker.dataset.linkMarker)) marker.remove();
    }
    const state = { attributes: new Map(), classes: new Set() };
    decoratedLinks.set(link, state);
    const noteId = link.dataset.noteId;
    const kind = !link.hasAttribute('href') ? null : course !== null && noteId !== undefined
      ? (course.has(noteId) ? 'course' : 'explore') : externalLinkKind(link.getAttribute('href'));
    if (kind === null) continue;
    setAttribute(link, state, 'data-link-destination', kind);
    if (kind === 'course') {
      if (typeof hrefForCourseNote === 'function') {
        setAttribute(link, state, 'href', hrefForCourseNote(noteId, link.dataset.heading || ''));
      }
      continue;
    }
    if (kind === 'explore') {
      addClass(link, state, 'explore-link');
      if (!link.hasAttribute('title')) setAttribute(link, state, 'title', 'Opens in Explore (leaves the course)');
      if (link.textContent.trim().toLowerCase() !== 'explore') addMarker(link, kind, 'Explore', 'link-explore-mark');
      describe(link, state, kind, ' (leaves the course)');
      continue;
    }
    addClass(link, state, 'external-link');
    if (kind === 'external') {
      // Preserve explicit _self/named targets; only absent targets default to a
      // new tab. The accessible announcement follows the effective behaviour.
      if (!link.hasAttribute('target')) setAttribute(link, state, 'target', '_blank');
      const target = (link.getAttribute('target') || '').toLowerCase();
      // noopener (also implied by noreferrer) treats non-reserved names as a
      // new context rather than reusing the named window. Announce that too.
      const newTab = Boolean(target) && !['_self', '_parent', '_top', '_unfencedtop'].includes(target);
      if (!link.hasAttribute('title')) setAttribute(link, state, 'title', externalTitle(link.getAttribute('href'), newTab));
      const rel = (link.getAttribute('rel') || '').split(/\s+/).filter(Boolean);
      for (const token of ['noopener', 'noreferrer']) {
        if (!rel.some(existing => existing.toLowerCase() === token)) rel.push(token);
      }
      setAttribute(link, state, 'rel', rel.join(' '));
      addMarker(link, kind, '↗', 'link-external-mark', true);
      describe(link, state, kind, ` (external site${newTab ? ', opens in a new tab' : ''})`);
    } else {
      if (!link.hasAttribute('title')) setAttribute(link, state, 'title', 'Opens your email app');
      describe(link, state, kind, ' (opens your email app)');
    }
  }
}
