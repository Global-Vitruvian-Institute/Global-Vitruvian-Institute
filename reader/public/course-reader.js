import { decorateLinkDestinations } from './link-treatment.js';

// No document/window access until a reader is created; safe to import in Node.
let readerSequence = 0;

/** Collision-free, CSS-safe namespace, including for Unicode note identities. */
export function namespacePrefix(noteId) {
  return `note-${Array.from(String(noteId), (char) => char.codePointAt(0).toString(16)).join('-') || 'empty'}--`;
}

function fragment(value) {
  const raw = String(value || '').replace(/^#/, '');
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/**
 * Mount the existing rendered notes as a continuous book.
 * Automatic decoration runs once per insertion. refreshDecorations() explicitly
 * re-runs the parent's (idempotent) decorator, e.g. after authentication changes.
 * navigate(..., {restore:true}) selects without moving/focusing; restore(top)
 * sets the host's exact scroll offset without anchoring to a note.
 */
export function createCourseReader(host, {
  curriculum, loadNote, decorateArticle = () => {}, onActiveNote = () => {}, hrefForNote,
}) {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  const instance = `course-${++readerSequence}-`;
  const entries = [];
  const byId = new Map();
  let disposed = false;
  let activeId = null;
  let frame = null;

  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function noteLink(entry, text, className) {
    const link = element('a', className, text);
    link.href = hrefForNote(entry.id);
    link.dataset.noteId = entry.id;
    return link;
  }

  const layout = element('div', 'course-layout');
  const contents = element('details', 'course-contents');
  const compact = view.matchMedia('(max-width: 939px)');
  contents.open = !compact.matches;
  function syncContents() {
    // Returning from mobile must never leave the persistent desktop TOC closed.
    contents.open = !compact.matches;
  }
  compact.addEventListener('change', syncContents);
  const summary = element('summary', 'course-contents-toggle', 'Contents');
  const nav = element('nav', 'course-toc');
  nav.setAttribute('aria-label', `${curriculum.title} contents`);
  contents.append(summary, nav);
  const book = element('div', 'course-book');
  const title = element('h1', 'course-title', curriculum.title);
  book.append(title);
  if (curriculum.introductionHtml) {
    const introduction = element('div', 'course-introduction note-content');
    // Built by the same raw-HTML-disabled Markdown renderer as the lessons.
    introduction.innerHTML = curriculum.introductionHtml;
    book.append(introduction);
  }
  layout.append(contents, book);

  const tocChapters = element('ol', 'course-toc-chapters');
  nav.append(tocChapters);
  for (const [chapterIndex, chapter] of curriculum.chapters.entries()) {
    const chapterNode = element('section', 'course-chapter');
    const chapterHeading = element('h2', 'course-chapter-title', `${chapterIndex + 1}. ${chapter.title}`);
    chapterHeading.id = `${instance}chapter-${chapterIndex + 1}`;
    chapterNode.setAttribute('aria-labelledby', chapterHeading.id);
    chapterNode.append(chapterHeading);
    book.append(chapterNode);
    const chapterItem = element('li');
    chapterItem.append(element('span', 'course-toc-chapter', `${chapterIndex + 1}. ${chapter.title}`));
    const tocNotes = element('ol');
    chapterItem.append(tocNotes);
    tocChapters.append(chapterItem);
    for (const [noteIndex, note] of chapter.notes.entries()) {
      // The curriculum is a sequence of unique underlying note identities.
      if (byId.has(note.id)) continue;
      const number = `${chapterIndex + 1}.${noteIndex + 1}`;
      const wrapper = element('section', 'course-lesson');
      wrapper.dataset.noteId = note.id;
      const label = element('p', 'course-section-number', `Section ${number}`);
      const slot = element('div', 'course-note-slot');
      const heading = element('h3', 'course-note-title', note.title);
      heading.id = `${instance}lesson-${entries.length + 1}`;
      heading.tabIndex = -1;
      slot.append(heading, element('p', 'course-loading', 'Loading section…'));
      slot.setAttribute('aria-busy', 'true');
      wrapper.setAttribute('aria-labelledby', heading.id);
      wrapper.append(label, slot);
      chapterNode.append(wrapper);
      const entry = {
        id: note.id, title: note.title, number, wrapper, slot, heading,
        headingId: heading.id, article: null, note: null, ids: new Map(), pending: false,
      };
      entry.link = noteLink(entry, `${number} ${note.title}`);
      const item = element('li');
      item.append(entry.link);
      tocNotes.append(item);
      entries.push(entry);
      byId.set(entry.id, entry);
    }
  }

  for (const [index, entry] of entries.entries()) {
    const footer = element('nav', 'course-lesson-nav');
    footer.setAttribute('aria-label', `Section ${entry.number} navigation`);
    if (index > 0) footer.append(noteLink(entries[index - 1], `Previous: ${entries[index - 1].title}`, 'course-previous'));
    if (index + 1 < entries.length) footer.append(noteLink(entries[index + 1], `Next: ${entries[index + 1].title}`, 'course-next'));
    entry.wrapper.append(footer);
  }
  decorateLinkDestinations(book, { courseNoteIds: byId.keys(), hrefForCourseNote: hrefForNote });
  host.append(layout);

  function visible() {
    if (disposed || !host.isConnected || host.closest('[hidden], [inert]') || !host.getClientRects().length) return false;
    // An ancestor may be hidden by a class instead of the hidden attribute.
    for (let node = host; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    }
    return true;
  }

  function select(id, notify) {
    if (id === activeId) return;
    if (activeId) byId.get(activeId)?.link.removeAttribute('aria-current');
    activeId = id;
    byId.get(id)?.link.setAttribute('aria-current', 'location');
    if (notify) onActiveNote(id);
  }

  function readPosition() {
    frame = null;
    if (!visible() || !entries.length) return;
    const top = host.getBoundingClientRect().top + host.clientTop;
    const threshold = top + Math.min(100, host.clientHeight * 0.2);
    let current = null;
    for (const entry of entries) {
      const rect = entry.wrapper.getBoundingClientRect();
      if (rect.top <= threshold) current = entry;
      else break;
    }
    // At the bottom, a short final section cannot reach the leading edge.
    if (host.scrollTop + host.clientHeight >= host.scrollHeight - 2) current = entries.at(-1);
    if (!current && entries[0].wrapper.getBoundingClientRect().top < top + host.clientHeight) current = entries[0];
    select(current?.id ?? null, true);
  }

  function scheduleRead() {
    if (!disposed && frame === null) frame = view.requestAnimationFrame(readPosition);
  }

  function namespaceArticle(article, entry) {
    const prefix = instance + namespacePrefix(entry.id);
    const ids = new Map();
    const used = new Set();
    for (const node of article.querySelectorAll('[id]')) {
      const original = node.id;
      let id = prefix + original;
      while (used.has(id)) id += '-duplicate';
      used.add(id);
      if (!ids.has(original)) ids.set(original, id);
      node.id = id;
    }
    for (const node of article.querySelectorAll('*')) {
      for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-details', 'aria-errormessage', 'aria-activedescendant', 'for', 'headers', 'list', 'form']) {
        if (node.hasAttribute(attr)) {
          node.setAttribute(attr, node.getAttribute(attr).split(/\s+/).map((id) => ids.get(id) || id).join(' '));
        }
      }
      for (const attr of ['href', 'xlink:href']) {
        const value = node.getAttribute(attr);
        if (value?.startsWith('#')) {
          const id = ids.get(fragment(value));
          if (id) node.setAttribute(attr, `#${id}`);
        }
      }
      // Preserve SVG paint/clip references as well as accessible HTML references.
      for (const attr of Array.from(node.attributes)) {
        if (attr.value.includes('url(#')) {
          node.setAttribute(attr.name, attr.value.replace(/url\(#([^)]*)\)/g, (match, id) => ids.has(id) ? `url(#${ids.get(id)})` : match));
        }
      }
    }
    entry.ids = ids;
  }

  function renderNote(entry, note) {
    const article = element('article', 'note-content course-note');
    article.dataset.noteId = entry.id;
    article.innerHTML = note.html; // Existing trusted renderer output, never metadata.
    namespaceArticle(article, entry);
    const originalTitle = article.querySelector('h1');
    for (const old of Array.from(article.querySelectorAll('h1,h2,h3,h4,h5,h6'))) {
      const heading = element(`h${Math.min(6, Number(old.tagName.slice(1)) + 2)}`);
      for (const attr of old.attributes) heading.setAttribute(attr.name, attr.value);
      heading.append(...old.childNodes);
      old.replaceWith(heading);
      if (old === originalTitle) entry.heading = heading;
    }
    if (!originalTitle) {
      entry.heading = element('h3', 'course-note-title', entry.title);
      article.prepend(entry.heading);
    }
    // Keep source heading markup (including nested IDs and references) intact.
    // Curriculum metadata labels the TOC and supplies titles for missing notes.
    if (!entry.heading.id) entry.heading.id = entry.headingId;
    entry.heading.classList.add('course-note-title');
    entry.heading.tabIndex = -1;
    entry.wrapper.setAttribute('aria-labelledby', entry.heading.id);
    decorateLinkDestinations(article, { courseNoteIds: byId.keys(), hrefForCourseNote: hrefForNote });
    entry.slot.replaceChildren(article);
    entry.article = article;
    entry.note = note;
    decorateArticle(article, note);
  }

  async function load(entry) {
    if (disposed || entry.pending) return;
    entry.pending = true;
    entry.slot.setAttribute('aria-busy', 'true');
    try {
      const note = await loadNote(entry.id);
      if (disposed) return;
      if (!note || typeof note.html !== 'string') throw new Error('Missing note');
      renderNote(entry, note);
    } catch {
      if (disposed) return;
      entry.article = null;
      entry.note = null;
      const heading = element('h3', 'course-note-title', entry.title);
      heading.id = entry.headingId;
      heading.tabIndex = -1;
      entry.heading = heading;
      entry.wrapper.setAttribute('aria-labelledby', heading.id);
      const message = element('p', 'course-error', 'This section could not be loaded. The rest of the course is still available.');
      const retry = element('button', 'course-retry', 'Retry section');
      retry.type = 'button';
      retry.setAttribute('aria-label', `Retry ${entry.title}`);
      retry.addEventListener('click', () => { void load(entry); });
      entry.slot.replaceChildren(heading, message, retry);
    } finally {
      entry.pending = false;
      if (!disposed) entry.slot.removeAttribute('aria-busy');
    }
  }

  function navigate(id, heading = '', { focus = false, restore = false } = {}) {
    const entry = byId.get(id);
    if (disposed || !entry) return false;
    if (restore) {
      select(null, false);
      if (focus && visible()) entry.heading.focus({ preventScroll: true });
      return true;
    }
    const requested = fragment(heading);
    const targetId = entry.ids.get(requested) || requested;
    // No selector interpolation: malformed fragments can never throw a CSS error.
    const target = requested && entry.article
      ? Array.from(entry.article.querySelectorAll('[id]')).find((node) => node.id === targetId) || entry.heading
      : entry.heading;
    const hostTop = host.getBoundingClientRect().top + host.clientTop;
    host.scrollTop = entry === entries[0] && !requested ? 0
      : Math.max(0, host.scrollTop + target.getBoundingClientRect().top - hostTop - 24);
    if (focus && visible()) entry.heading.focus({ preventScroll: true });
    if (frame !== null) view.cancelAnimationFrame(frame);
    // Navigation can reveal the same retained lesson after an account/Explore
    // visit. Re-evaluate it as a new visible visit, not a stale hidden selection.
    select(null, false);
    readPosition();
    return true;
  }

  function click(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const href = link.getAttribute('href');
    // Course note links deliberately bubble to the parent's route delegation.
    if (href?.startsWith('#') && !link.dataset.noteId) {
      const article = link.closest('article.course-note');
      if (article && navigate(article.dataset.noteId, href, { focus: true })) event.preventDefault();
    }
    if (link.dataset.noteId && byId.has(link.dataset.noteId) && compact.matches) contents.open = false;
  }

  host.addEventListener('scroll', scheduleRead, { passive: true });
  view.addEventListener('resize', scheduleRead);
  layout.addEventListener('click', click);
  // No initial navigation, scroll scheduling, or read notifications on mount.
  const ready = Promise.all(entries.map(load)).then(() => undefined);
  return {
    ready,
    navigate,
    contains: (id) => byId.has(id),
    getActiveNoteId: () => activeId,
    capture: () => host.scrollTop,
    restore(top) {
      if (!disposed && Number.isFinite(top)) {
        host.scrollTop = top;
        scheduleRead();
      }
    },
    refreshDecorations() {
      if (disposed) return;
      for (const entry of entries) {
        if (entry.article) decorateArticle(entry.article, entry.note);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      host.removeEventListener('scroll', scheduleRead);
      view.removeEventListener('resize', scheduleRead);
      layout.removeEventListener('click', click);
      compact.removeEventListener('change', syncContents);
      if (frame !== null) view.cancelAnimationFrame(frame);
      frame = null;
      layout.remove();
    },
  };
}
