/**
 * ui-kit.js — the few DOM helpers the page regions share.
 *
 * The activity catalog, the organizer workspace and the personal view all build
 * plain elements with the same vocabulary, so their markup stays consistent
 * without a framework. Nothing here reads storage, the network or app state.
 */

/** Create an element, optionally with a class and a text child. */
export function el(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

/** A `<button type="button">`; the caller attaches the behaviour. */
export function button(label, className = 'page-button') {
  const node = el('button', className, label);
  node.type = 'button';
  return node;
}

/** A `<section>` with an `<h2>` heading; the caller fills the body. */
export function section(heading, className = 'page-section') {
  const node = el('section', className);
  if (heading) node.append(el('h2', 'page-section-title', heading));
  return node;
}

/** A definition list from `[label, value]` pairs, for compact facts. */
export function facts(rows = [], className = 'page-facts') {
  const list = el('dl', className);
  for (const [label, value] of rows) {
    if (value === null || value === undefined || value === '') continue;
    list.append(el('dt', 'page-fact-label', label), el('dd', 'page-fact-value', String(value)));
  }
  return list;
}

/** A small labelled chip, e.g. a taxonomy value or a status. */
export function badge(label, className = '') {
  return el('span', `page-badge ${className}`.trim(), label);
}

/** A paragraph of quiet supporting text. */
export function caption(text, className = 'page-caption') {
  return el('p', className, text);
}

/** A heading whose text is announced when the region gains focus. */
export function pageTitle(text, className = 'page-title') {
  const heading = el('h1', className, text);
  heading.tabIndex = -1;
  return heading;
}

/** True for a value that can be shown as a date. */
function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A short local date and time, or an empty string for a missing value. */
export function formatDateTime(value, locale = undefined) {
  const date = toDate(value);
  if (!date) return '';
  return date.toLocaleString(locale, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** A short local date, or an empty string for a missing value. */
export function formatDate(value, locale = undefined) {
  const date = toDate(value);
  if (!date) return '';
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * A labelled form control. `rows` above zero builds a textarea. The returned
 * object exposes the input, its wrapper, and a place for a validation message.
 */
export function field({
  id, label, type = 'text', hint = null, rows = 0, value = '', placeholder = null, maxLength = null, autocomplete = 'off',
} = {}) {
  const wrap = el('div', 'page-field');
  const labelNode = el('label', 'page-label', label);
  if (id) labelNode.htmlFor = id;
  const control = rows ? document.createElement('textarea') : document.createElement('input');
  if (id) control.id = id;
  if (rows) control.rows = rows;
  else control.type = type;
  if (placeholder) control.placeholder = placeholder;
  if (maxLength) control.maxLength = maxLength;
  control.value = value;
  control.className = 'page-control';
  if (!rows && type !== 'file' && type !== 'checkbox') control.autocomplete = autocomplete;

  const described = [];
  let hintNode = null;
  if (hint) {
    hintNode = el('p', 'page-hint', hint);
    if (id) hintNode.id = `${id}-hint`;
    described.push(hintNode.id);
  }
  const error = el('p', 'page-error');
  error.setAttribute('role', 'alert');
  if (id) error.id = `${id}-error`;
  described.push(error.id);
  if (described.length) control.setAttribute('aria-describedby', described.join(' '));

  wrap.append(labelNode, control);
  if (hintNode) wrap.append(hintNode);
  wrap.append(error);

  return {
    wrap,
    control,
    error,
    setError(message) {
      error.textContent = message ?? '';
      control.setAttribute('aria-invalid', message ? 'true' : 'false');
    },
    get value() {
      return control.value;
    },
  };
}

/** A labelled checkbox row. */
export function checkbox({ id, label, checked = false } = {}) {
  const wrap = el('label', 'page-checkbox');
  const control = document.createElement('input');
  control.type = 'checkbox';
  if (id) control.id = id;
  control.checked = Boolean(checked);
  wrap.append(control, document.createTextNode(` ${label}`));
  return { wrap, control };
}

/** Replace a node's children with a single message. */
export function showEmpty(container, message) {
  container.replaceChildren(caption(message, 'page-empty'));
}
