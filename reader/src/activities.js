import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import MarkdownIt from 'markdown-it';
import GithubSlugger from 'github-slugger';
import { createRenderer } from './render.js';

/**
 * Standalone activity definitions live in Markdown outside the vault. They are
 * a separate public catalog: the build reads them, validates them, renders each
 * body through the same safe renderer as notes, and publishes only the normalized
 * object below. Raw frontmatter never reaches the client.
 *
 * The taxonomy here is independent of the reader's subject/format registries:
 * `subjectId` and `formatId` are the only fields that reuse existing ids, and
 * they are checked against that small closed set rather than invented.
 */
export const ACTIVITY_ENUMS = Object.freeze({
  participation: ['individual', 'peer-to-peer', 'group'],
  setting: ['independent', 'classroom', 'club', 'community'],
  facilitation: ['self-directed', 'peer-led', 'educator-led', 'specialist-led'],
  support: ['optional', 'recommended', 'required'],
  coordination: ['independent', 'organized'],
  access: ['public', 'restricted'],
  lifecycle: ['one-off', 'habit', 'project', 'session', 'event'],
  availability: ['available', 'example'],
});
export const SUBJECT_IDS = Object.freeze(['physical', 'mental', 'intellectual', 'financial', 'social']);
export const FORMAT_IDS = Object.freeze(['reflection', 'writing', 'practice', 'project']);
export const COMPLETION_METHODS = Object.freeze(['self-report', 'evidence', 'organizer']);
export const REQUIREMENT_KINDS = Object.freeze(['recommendation', 'warning', 'requirement']);
export const RESTRICTION_STARTS = Object.freeze(['public', 'account', 'organizer']);

const FIELDS = Object.freeze([
  'id', 'title', 'summary', 'curriculumIds', 'subjectId', 'formatId',
  ...Object.keys(ACTIVITY_ENUMS), 'suitability', 'qualificationIds', 'completionMethods',
  'requirements', 'materials', 'duration', 'restrictions',
]);
const md = new MarkdownIt({ html: false, linkify: true });
const fail = (message) => { throw new Error(`Activity: ${message}`); };
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0 && value.trim() === value
  && !/[\u0000-\u001f\u007f]/.test(value);

function onlyKeys(value, allowed, context) {
  if (!isObject(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    fail(`invalid ${context} fields`);
  }
}
function textList(value, context, allowed = null) {
  if (!Array.isArray(value) || value.some((item) => !isText(item) || (allowed && !allowed.includes(item)))
    || new Set(value).size !== value.length) fail(`invalid ${context}`);
}

/**
 * A URL is safe when it has no control characters, no backslashes, no
 * credentials, and a scheme from a tiny allowlist. `//host` is rejected because
 * it inherits the page scheme; `javascript:`/`data:`/`file:` are rejected
 * outright. Entities and percent-encoding are decoded first so a disguised
 * `java&#115;cript:` cannot slip through.
 */
function checkUrl(url, context) {
  let decoded = String(url);
  for (let pass = 0; pass < 2; pass += 1) {
    try { decoded = decodeURIComponent(decoded); } catch { fail(`invalid URL encoding in ${context}`); }
    decoded = decoded.replace(/&#(?:x([\da-f]+)|(\d+));?/gi,
      (_, hex, dec) => String.fromCodePoint(parseInt(hex ?? dec, hex ? 16 : 10)));
  }
  if (/[\u0000-\u0020\u007f\\]/.test(decoded) || decoded.startsWith('//')) fail(`unsafe URL in ${context}`);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(decoded)?.[1]?.toLowerCase();
  if (!scheme) return;
  if (!['https', 'http', 'mailto'].includes(scheme)) fail(`unsafe URL scheme in ${context}`);
  if (scheme === 'http' || scheme === 'https') {
    let parsed;
    try { parsed = new URL(decoded); } catch { fail(`invalid URL in ${context}`); }
    if (!parsed.hostname || parsed.username || parsed.password) fail(`unsafe URL in ${context}`);
  }
}

/**
 * Resolve a `note` or `note#heading` reference against the vault, and confirm
 * the heading really exists in that note's rendered output. The slug is produced
 * by the same slugger the renderer uses, so a reference and its anchor agree.
 */
function referenceCheck(vault) {
  return (target, context) => {
    const [rawName, ...headingParts] = String(target).split('#');
    const name = rawName.trim();
    const heading = headingParts.join('#').trim();
    const note = name ? vault.resolveNote(name) : null;
    if (!note) fail(`unavailable curriculum reference ${target} (${context})`);
    if (heading) {
      const slug = new GithubSlugger().slug(heading);
      if (!createRenderer(vault)(note).includes(`id="${slug}"`)) {
        fail(`unknown curriculum fragment ${target} (${context})`);
      }
    }
    return note;
  };
}

/** Walk a body for every destination the renderer will emit, and validate it. */
function validateBody(body, vault, checkReference) {
  for (const match of body.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
    checkReference(match[1].split('|')[0], 'wikilink');
  }
  for (const match of body.matchAll(/\]\(\s*<?([^)\s>]+)>?/g)) {
    const target = match[1];
    if (/\.md(?:#|$)/i.test(target)) {
      checkReference(target.replace(/\.md(?=#|$)/i, ''), 'markdown link');
    } else {
      checkUrl(target, 'markdown link');
    }
  }
  const visit = (tokens) => {
    for (const token of tokens) {
      for (const attribute of ['href', 'src']) {
        const url = token.attrGet?.(attribute);
        if (url) checkUrl(url, `${token.type} ${attribute}`);
      }
      if (token.children) visit(token.children);
    }
  };
  visit(md.parse(body, {}));
}

/**
 * Read every `.md` under `root` as an activity definition. A missing `root` is an
 * empty catalog, so a fixture vault cannot accidentally inherit production
 * definitions. Directories, hidden files and symlinks are not followed.
 */
export async function loadActivities(root, vault, {
  renderer = createRenderer(vault), qualificationIds = [],
} = {}) {
  if (!root) return [];
  const files = [];
  const walk = async (directory, isRoot) => {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT' && isRoot) return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path, false);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(path);
    }
  };
  await walk(root, true);

  const seen = new Set();
  const checkReference = referenceCheck(vault);
  const definitions = [];
  for (const path of files) {
    const raw = await readFile(path, 'utf8');
    const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
    if (!match) fail(`${path}: a closed YAML header is required`);
    let data;
    try { data = parse(match[1], { uniqueKeys: true }); } catch { fail(`${path}: invalid YAML`); }
    onlyKeys(data, FIELDS, path);
    for (const field of FIELDS) if (!Object.hasOwn(data, field)) fail(`${path}: missing required field ${field}`);

    for (const field of ['id', 'title', 'summary', 'duration']) {
      if (!isText(data[field])) fail(`${path}: invalid ${field}`);
    }
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(data.id) || /[\\?<>"&]/.test(data.id)
      || data.id.split('/').includes('..')) fail(`${path}: invalid id`);
    const lower = data.id.toLowerCase();
    if (seen.has(lower)) fail(`${path}: duplicate id ${data.id}`);
    seen.add(lower);

    for (const [field, values] of Object.entries(ACTIVITY_ENUMS)) {
      if (!values.includes(data[field])) fail(`${path}: invalid ${field}`);
    }
    if (data.subjectId !== null && !SUBJECT_IDS.includes(data.subjectId)) fail(`${path}: invalid subjectId`);
    if (!FORMAT_IDS.includes(data.formatId)) fail(`${path}: invalid formatId`);

    textList(data.curriculumIds, 'curriculumIds');
    if (data.curriculumIds.some((id) => id.includes('#'))) fail(`${path}: curriculumIds must be whole notes`);
    textList(data.suitability, 'suitability');
    textList(data.materials, 'materials');
    textList(data.qualificationIds, 'qualificationIds', qualificationIds);
    textList(data.completionMethods, 'completionMethods', COMPLETION_METHODS);
    if (!data.completionMethods.length) fail(`${path}: completionMethods cannot be empty`);

    onlyKeys(data.restrictions, ['start', 'qualificationIds'], 'restrictions');
    if (!RESTRICTION_STARTS.includes(data.restrictions.start)) fail(`${path}: invalid restrictions.start`);
    textList(data.restrictions.qualificationIds, 'restrictions.qualificationIds', qualificationIds);

    if (!Array.isArray(data.requirements)) fail(`${path}: invalid requirements`);
    const requirementKeys = new Set();
    for (const requirement of data.requirements) {
      onlyKeys(requirement, ['kind', 'text', 'key'], 'requirement');
      if (!REQUIREMENT_KINDS.includes(requirement.kind) || !isText(requirement.text)
        || (Object.hasOwn(requirement, 'key') && !isText(requirement.key))) {
        fail(`${path}: invalid requirement`);
      }
      if (requirement.key) {
        if (requirementKeys.has(requirement.key)) fail(`${path}: duplicate requirement key`);
        requirementKeys.add(requirement.key);
      }
    }

    const body = match[2];
    if (!body.trim()) fail(`${path}: empty preview`);
    validateBody(body, vault, checkReference);
    for (const id of data.curriculumIds) checkReference(id, 'curriculumIds');
    if (data.id.includes('#')) checkReference(data.id, 'activity id');
    // A dedicated renderer instance keeps a definition with the same id as a
    // vault note from poisoning that note's cache (and vice versa).
    definitions.push({ ...data, html: renderer({ id: data.id, body }) });
  }
  return definitions;
}
