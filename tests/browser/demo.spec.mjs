/**
 * Browser workflows for the local participation demo, plus the reader
 * regressions the demo must not break.
 *
 *   npm run test:browser
 *
 * The suite builds `dist/`, serves it over HTTP (also under a project prefix, to
 * stand in for GitHub Pages), and drives it with Playwright. Each test gets a
 * fresh browser context, so every test starts with an empty IndexedDB.
 *
 * The account views (User, Settings, Admin) are a full-page region beside
 * the reader, not panes in the stack, so they are addressed through
 * `#account` / `#account-content` rather than `lastPane()`.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { DEMO_VERIFICATION_CODE } from '../../reader/public/demo-model.js';
import { createRenderer } from '../../reader/src/render.js';
import { config, repoRoot, resolvePlaywright, baseUrlFor } from '../../playwright.config.mjs';

const run = promisify(execFile);
const playwright = await resolvePlaywright();

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

/** A 1x1 PNG, so the evidence preview has a real image to show. */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

const ACCOUNT_TITLES = { account: 'Me', settings: 'Settings', admin: 'Admin' };

if (!playwright) {
  test('browser tests need Playwright', { skip: 'Playwright was not found; set PLAYWRIGHT_MODULE to playwright/index.mjs' }, () => {});
}

let server;
let browser;

before(async () => {
  if (!playwright) return;
  if (!config.skipBuild) await run(process.execPath, ['scripts/build.mjs'], { cwd: repoRoot });

  server = createServer(async (request, response) => {
    try {
      let pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      if (pathname.startsWith(config.projectPath)) pathname = pathname.slice(config.projectPath.length);
      if (!pathname.startsWith('/')) pathname = `/${pathname}`;
      // The site ships no favicon; answer it here so the tests do not trip on a
      // console 404 that has nothing to do with the reader.
      if (pathname === '/favicon.ico') {
        response.writeHead(204).end();
        return;
      }
      // The browser suite exercises the local demo; production configuration is
      // covered by the unit tests and the real deployment.
      if (pathname === '/supabase-config.json') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ mode: 'local' }));
        return;
      }
      let filePath = join(repoRoot, 'dist', normalize(pathname));
      if (pathname.endsWith('/')) filePath = join(filePath, 'index.html');
      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) {
        response.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(filePath)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      response.end(await readFile(filePath));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain' }).end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(config.port, '127.0.0.1', resolve));

  const launch = { headless: config.headless };
  if (config.channel) launch.channel = config.channel;
  browser = await playwright.chromium.launch(launch);
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
});

/* ---------------------------------------------------------------- helpers --- */

/** A fresh, isolated context: its own IndexedDB, cookies and storage. */
async function openPage({
  viewport = config.viewport,
  url = '/',
  initScript = null,
  reading = null,
  reducedMotion = null,
  colorScheme = null,
} = {}) {
  const context = await browser.newContext({
    viewport,
    baseURL: baseUrlFor(),
    hasTouch: false,
    ...(reducedMotion ? { reducedMotion } : {}),
    ...(colorScheme ? { colorScheme } : {}),
  });
  // Hermetic even on the first navigation, including archive subdomains.
  await context.route((url) => url.hostname === 'ourworldindata.org'
    || url.hostname.endsWith('.ourworldindata.org'), (route) => route.abort());
  const appOrigin = new URL(baseUrlFor()).origin;
  // These fixtures configure our app, not embedded charts or their aborted
  // error documents (which can have opaque origins and deny storage access).
  if (initScript) await context.addInitScript({ content:
    `if (window.top === window && location.origin === ${JSON.stringify(appOrigin)}) { (${initScript.toString()})(); }`,
  });
  if (reading) {
    await context.addInitScript(({ mode, origin }) => {
      if (window.top !== window || location.origin !== origin) return;
      localStorage.setItem('vitruvian.reading', mode);
    }, { mode: reading, origin: appOrigin });
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // Resource-loading noise — a revoked blob URL, a missing favicon — is not a
    // script error. Anything the reader's own code throws still fails the test.
    if (/Failed to load resource/.test(message.text())) return;
    errors.push(new Error(message.text()));
  });
  await page.goto(url);
  return { context, page, errors };
}

test('external links retain destinations and accessible context in Course, Explore and inert previews', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Finding%20support', reducedMotion: 'reduce' });
  try {
    await settleCourse(page, 'Finding support');
    const check = async root => {
      const link = root.getByRole('link', { name: /Child Helpline International directory.*external site, opens in a new tab/i }).first();
      assert.equal(await link.getAttribute('href'), 'https://childhelplineinternational.org/helplines/');
      assert.equal(await link.getAttribute('target'), '_blank');
      assert.deepEqual(new Set((await link.getAttribute('rel')).split(/\s+/)), new Set(['noopener', 'noreferrer']));
      assert.equal(await link.locator('.link-external-mark').innerText(), '↗');
      assert.equal(await link.locator('.link-external-mark').isVisible(), true);
      assert.equal(await link.locator('[data-link-marker]').count(), 2, 'renderer and runtime share exactly two external markers');
      return link;
    };
    const link = await check(courseLesson(page, 'Finding support'));
    await context.route('https://childhelplineinternational.org/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Isolated external destination</title>' }));
    const before = page.url();
    const popupReady = page.waitForEvent('popup');
    await link.click();
    const popup = await popupReady;
    await popup.waitForLoadState();
    assert.equal(popup.url(), 'https://childhelplineinternational.org/helplines/');
    assert.equal(page.url(), before, 'external link must not intercept reader navigation');
    await popup.close();
    // With noopener/noreferrer, even an authored named target opens a fresh
    // context rather than reusing that name. Verify the actual browser action.
    await link.evaluate(async anchor => {
      anchor.target = 'reference-window';
      const { decorateLinkDestinations } = await import('./link-treatment.js');
      decorateLinkDestinations(anchor);
    });
    assert.match(await link.textContent(), /external site, opens in a new tab/);
    const namedPopups = [];
    for (let visit = 0; visit < 2; visit++) {
      const opened = page.waitForEvent('popup');
      await link.click();
      const next = await opened;
      await next.waitForLoadState();
      assert.equal(await next.evaluate(() => window.opener === null), true);
      namedPopups.push(next);
    }
    assert.notEqual(namedPopups[0], namedPopups[1], 'noopener prevents named-window reuse');
    for (const opened of namedPopups) await opened.close();
    await page.locator('#explore-link').click();
    await waitForNote(page);
    await check(lastPane(page));
    await page.goto('/?note=Base%20Note');
    await waitForNote(page);
    const preview = page.locator('#preview');
    const target = lastPane(page).locator('a[data-note-id="World data"]').first();
    for (let attempt = 0; attempt < 10 && !(await preview.isVisible()); attempt++) {
      await page.mouse.move(4, 4); await target.hover(); await page.waitForTimeout(200);
    }
    await preview.waitFor();
    await preview.getByRole('link', { name: /Our World in Data.*external site, opens in a new tab/i, includeHidden: true }).first().waitFor();
    assert.equal(await preview.locator('.chart-embed-source .link-external-mark').count(), 6);
    assert.equal(await preview.locator('iframe, form, textarea').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Explore offshoot markers tell the truth, Back and Course resume exact position, and outline links really exit', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Physical%20wellness', reducedMotion: 'reduce' });
  try {
    await settleCourse(page, 'Physical wellness');
    assert.match(await page.locator('#explore-link').innerText(), /Explore.*Leave course/s);
    const physical = courseLesson(page, 'Physical wellness');
    const movement = physical.locator('article a[data-note-id="Movement"]').first();
    assert.equal(await movement.getAttribute('data-link-destination'), 'course');
    assert.equal(await movement.locator('[data-link-marker]').count(), 0);
    assert.match(await movement.getAttribute('href'), /course=guide/);
    await movement.click(); await settleCourse(page, 'Movement');
    await courseToc(page, 'Physical wellness').click(); await settleCourse(page, 'Physical wellness');
    const offshoot = physical.getByRole('link', { name: /questions.*Explore.*leaves the course/i }).first();
    await offshoot.scrollIntoViewIfNeeded();
    const position = await page.locator('#course').evaluate(node => node.scrollTop);
    const route = page.url();
    await offshoot.click(); await waitForNote(page, 'Questions');
    assert.equal(new URL(page.url()).searchParams.has('course'), false);
    assert.equal(await lastPane(page).locator('a[data-link-destination="explore"]').count(), 0);
    await page.goBack(); await settleCourse(page, 'Physical wellness');
    assert.equal(page.url(), route);
    assert.equal(await page.locator('#course').evaluate(node => node.scrollTop), position);
    await offshoot.click(); await waitForNote(page, 'Questions');
    await page.locator('#course-link').click(); await settleCourse(page, 'Physical wellness');
    assert.equal(page.url(), route);
    assert.equal(await page.locator('#course').evaluate(node => node.scrollTop), position);
    await courseToc(page, 'Intillectual').click(); await settleCourse(page, 'Intillectual');
    const uncertainty = courseLesson(page, 'Intillectual').getByRole('link', { name: /uncertain.*Explore.*leaves the course/i }).first();
    assert.equal(await uncertainty.getAttribute('data-link-destination'), 'explore');
    await uncertainty.click(); await waitForNote(page, 'Uncertainty');
    assert.equal(new URL(page.url()).searchParams.has('course'), false);
    await page.locator('#course-link').click(); await settleCourse(page, 'Intillectual');
    await courseToc(page, 'Orientation').click(); await settleCourse(page, 'Orientation');
    const outline = courseLesson(page, 'Orientation').getByRole('link', { name: /^course.*Explore.*leaves the course/i }).first();
    await outline.click(); await waitForNote(page);
    assert.equal(new URL(page.url()).searchParams.has('course'), false);
    assert.equal(new URL(page.url()).searchParams.get('note'), 'Course');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('shared DOM decorator preserves author nodes, handles context transitions and removes stale renderer treatment', { skip: !playwright }, async () => {
  const { context, page } = await openPage();
  try {
    const rendererHtml = createRenderer({ resolveNote: () => null, resolveAsset: () => null })({ id: 'DOM harness', body: '[Renderer *label*](https://example.test/rendered) [Mail *label*](mailto:a@example.test)' });
    const results = await page.evaluate(async rendererHtml => {
      const { decorateLinkDestinations: decorate } = await import('./link-treatment.js');
      const root = document.createElement('div');
      // Synthetic author fixture: markup insertion belongs to the harness, not the decorator.
      root.innerHTML = '<a href="https://example.test/a" title="Author title" aria-label="Author label" rel="author"><strong>Nested <em>label</em></strong></a><a href="mailto:a@example.test">Email</a><a href="./?note=Inside" data-note-id="Inside" data-heading="part">Inside</a><a href="./?note=Outside" data-note-id="Outside">Outside</a><a href="#part">Fragment</a>';
      const [external, email, inside, outside, fragment] = root.children;
      const author = external.firstChild;
      for (const anchor of root.children) Object.defineProperty(anchor, 'innerHTML', { set() { throw new Error('Decorator must preserve author nodes, not rewrite innerHTML'); } });
      const snapshots = [];
      const record = name => snapshots.push({ name, sameNode: author === external.firstChild, title: external.title, label: external.getAttribute('aria-label'), externalMarkers: external.querySelectorAll('[data-link-marker]').length, emailMarkers: email.querySelectorAll('[data-link-marker]').length, externalTarget: external.target, emailTarget: email.target, insideHref: inside.getAttribute('href'), outside: outside.dataset.linkDestination ?? null, outsideMarkers: outside.querySelectorAll('[data-link-marker]').length, fragment: fragment.dataset.linkDestination ?? null });
      decorate(root); decorate(root); record('Explore');
      const course = { courseNoteIds: ['Inside'], hrefForCourseNote: (id, heading) => `?course=guide&note=${id}#${heading}` };
      decorate(root, course); decorate(root, course); record('Course');
      decorate(root); decorate(root); record('Explore again');
      external.href = '#local'; email.href = '/internal'; decorate(root); record('mutated DOM href');
      const rendererRoot = document.createElement('div');
      rendererRoot.innerHTML = rendererHtml;
      root.append(rendererRoot);
      const [rendered, renderedMail] = rendererRoot.querySelectorAll('a');
      decorate(root); decorate(root);
      const renderedCount = rendered.querySelectorAll('[data-link-marker]').length;
      if (rendered.hasAttribute('data-link-owned') || renderedMail.hasAttribute('data-link-owned')) throw new Error('renderer ownership flags must be consumed on adoption');
      rendered.href = '#now-internal'; renderedMail.href = '#mail-now-internal'; decorate(root);
      return { snapshots, renderedCount, staleMail: { destination: renderedMail.dataset.linkDestination ?? null, title: renderedMail.getAttribute('title'), markers: renderedMail.querySelectorAll('[data-link-marker]').length }, stale: { destination: rendered.dataset.linkDestination ?? null, target: rendered.getAttribute('target'), rel: rendered.getAttribute('rel'), markers: rendered.querySelectorAll('[data-link-marker]').length, title: rendered.getAttribute('title') } };
    }, rendererHtml);
    for (const row of results.snapshots) {
      assert.equal(row.sameNode, true, row.name); assert.equal(row.title, 'Author title'); assert.equal(row.label, 'Author label');
      assert.equal(row.emailTarget, ''); assert.equal(row.fragment, null);
    }
    for (const row of results.snapshots.slice(0, 3)) { assert.equal(row.externalMarkers, 2); assert.equal(row.emailMarkers, 1); assert.equal(row.externalTarget, '_blank'); }
    assert.equal(results.snapshots[1].outside, 'explore'); assert.equal(results.snapshots[1].outsideMarkers, 2);
    assert.equal(results.snapshots[1].insideHref, '?course=guide&note=Inside#part');
    for (const row of [results.snapshots[0], results.snapshots[2]]) { assert.equal(row.outside, null); assert.equal(row.outsideMarkers, 0); assert.equal(row.insideHref, './?note=Inside'); }
    assert.equal(results.snapshots[3].externalMarkers, 0); assert.equal(results.snapshots[3].externalTarget, ''); assert.equal(results.snapshots[3].emailMarkers, 0);
    assert.equal(results.renderedCount, 2, 'renderer + DOM decoration never duplicates suffixes');
    assert.deepEqual({ external: results.stale, email: results.staleMail }, { external: { destination: null, target: null, rel: null, markers: 0, title: null }, email: { destination: null, title: null, markers: 0 } }, 'mutated renderer href must not retain misleading external/email treatment');
  } finally { await context.close(); }
});

test('DOM ownership preserves authored targets, names and later edits through destination cleanup', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    const rendererHtml = createRenderer({ resolveNote: () => null, resolveAsset: () => null })({ id: 'Titles', body: '[Authored](https://example.test/title "External site, opens in a new tab") [Generated](https://example.test/generated)' });
    await page.evaluate(async rendererHtml => {
      const { decorateLinkDestinations: decorate } = await import('./link-treatment.js');
      const root = document.createElement('div');
      root.innerHTML = '<span id="author-name">Author named link</span><span id="author-description">Author description</span><span id="later-description">Later description</span><a href="https://example.test/self" target="_self" aria-label="Author label" aria-describedby="author-description"><strong>Nested <em>label</em></strong></a><a href="https://example.test/named" target="author-window" aria-labelledby="author-name" aria-describedby="author-description"><em>Named</em></a><a href="https://example.test/default">Default</a>' + rendererHtml;
      document.body.append(root);
      const [self, named, defaultLink, authored, generated] = root.querySelectorAll('a');
      const authorNode = self.firstChild;
      const nestedNode = authorNode.firstElementChild;
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      const refs = link => (link.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      const description = link => refs(link).map(id => document.getElementById(id)?.textContent || '').join(' ');
      check(!authored.getAttribute('data-link-owned').split(/\s+/).includes('title'), 'explicit Markdown title must not be claimed, even if equal to generated default');
      check(generated.getAttribute('data-link-owned').split(/\s+/).includes('title'), 'generated renderer title is owned');
      for (let pass = 0; pass < 3; pass++) {
        decorate(root);
        check(self.target === '_self' && named.target === 'author-window', 'authored targets survive repeated decoration');
        check(self.getAttribute('aria-label') === 'Author label' && named.getAttribute('aria-labelledby') === 'author-name', 'authored accessible names remain intact');
        check(self.firstChild === authorNode && authorNode.firstElementChild === nestedNode, 'nested author nodes retain identity');
        const ids = [];
        for (const link of [self, named]) {
          check(link.querySelectorAll('[data-link-marker]').length === 2, 'markers are rebuilt without duplicates');
          check(refs(link).includes('author-description') && refs(link).length === 2, 'own description augments author description exactly once');
          const suffix = link.querySelector('.visually-hidden[data-link-marker]');
          check(suffix.id && refs(link).includes(suffix.id), 'description references own SR suffix');
          ids.push(suffix.id);
          const newContext = link === named; // noopener prevents reuse of the named window.
          check(/external site/.test(description(link)) && /new tab/.test(description(link)) === newContext, 'announcement follows reserved target and noopener named-target behaviour');
          check(/example\.test/.test(link.title) && /new tab/.test(link.title) === newContext, 'title displays hostname with truthful action');
        }
        check(new Set(ids).size === ids.length, 'own suffix IDs are unique');
        check(defaultLink.target === '_blank' && /opens in a new tab/.test(defaultLink.textContent), 'absent target defaults to announced new tab');
      }
      // Later author edits win over both renderer-adopted and DOM-owned values.
      self.target = 'later-window'; self.title = 'Later author title'; self.setAttribute('rel', 'author');
      self.setAttribute('aria-label', 'Later author label');
      self.setAttribute('aria-describedby', `${self.getAttribute('aria-describedby')} later-description`);
      generated.title = 'Later renderer author title';
      decorate(root);
      check(self.target === 'later-window' && self.title === 'Later author title', 'later target and title survive redecorating');
      check(/new tab/.test(description(self)), 'later named target announces the new context caused by noopener');
      for (const link of [self, named, defaultLink, authored, generated]) link.href = 'mailto:a@example.test';
      decorate(root); decorate(root);
      check(self.target === 'later-window' && self.getAttribute('rel') === 'author', 'HTTPS to mail removes only owned target/rel additions');
      check(defaultLink.getAttribute('target') === null && defaultLink.getAttribute('rel') === null, 'default HTTPS attributes cleared for mail');
      check(defaultLink.title === 'Opens your email app', 'generated title follows mail destination');
      check(/opens your email app/.test(description(self)) && !/external site|new tab/.test(description(self)), 'named mail link receives correct SR description');
      for (const link of [self, named, defaultLink, authored, generated]) {
        check(link.querySelectorAll('[data-link-marker]').length === 1, 'mail has exactly one SR marker');
        link.href = './?note=Internal';
      }
      decorate(root); decorate(root);
      const clean = () => {
        for (const link of [self, named, defaultLink, authored, generated]) {
          check(!link.hasAttribute('data-link-owned') && !link.hasAttribute('data-link-destination'), 'ownership and destination flags cleared');
          check(!link.classList.contains('external-link') && !link.classList.contains('explore-link'), 'owned classes cleared');
          check(!link.querySelector('[data-link-marker]'), 'owned markers cleared');
        }
        check(refs(self).join(' ') === 'author-description later-description', 'cleanup preserves author description and later additions only');
        check(refs(named).join(' ') === 'author-description', 'labelledby author description preserved');
        check(self.getAttribute('aria-label') === 'Later author label' && named.getAttribute('aria-labelledby') === 'author-name', 'author names preserved after cleanup');
        check(self.title === 'Later author title' && generated.title === 'Later renderer author title', 'later author titles preserved after cleanup');
        check(authored.title === 'External site, opens in a new tab', 'explicit Markdown title equal to default survives adoption and cleanup');
        check(!defaultLink.hasAttribute('title') && !defaultLink.hasAttribute('target') && !defaultLink.hasAttribute('rel'), 'owned defaults cleared');
        check(self.firstChild === authorNode && authorNode.firstElementChild === nestedNode, 'author nodes unchanged after cleanup');
      };
      clean();
      for (const link of [self, named, defaultLink, authored, generated]) link.href = 'https://example.test/again';
      decorate(root);
      for (const link of [self, named, defaultLink, authored, generated]) link.removeAttribute('href');
      decorate(root); decorate(root); clean();
      root.remove();
    }, rendererHtml);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('375px dark links fit and concepts are reachable through search and backlinks', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Physical%20wellness', viewport: { width: 375, height: 812 }, initScript: () => localStorage.setItem('vitruvian.appearance', 'dark'), reducedMotion: 'reduce' });
  try {
    await settleCourse(page, 'Physical wellness');
    assert.equal(await page.locator('html').getAttribute('data-appearance'), 'dark');
    const overflow = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('#course:not([hidden]), #stack:not([hidden])')].every(node => node.scrollWidth <= node.clientWidth + 1));
    assert.equal(await overflow(), true);
    const link = courseLesson(page, 'Physical wellness').getByRole('link', { name: /questions.*Explore.*leaves the course/i }).first();
    assert.equal(await link.locator('.link-explore-mark').isVisible(), true);
    const contrast = await link.evaluate(node => {
      const luminance = color => {
        const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
          const s = value / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      };
      let surface = node;
      while (surface.parentElement && /rgba\([^)]*,\s*0\)$|transparent/.test(getComputedStyle(surface).backgroundColor)) surface = surface.parentElement;
      const background = luminance(getComputedStyle(surface).backgroundColor);
      const ratio = element => {
        const ink = luminance(getComputedStyle(element).color);
        return (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
      };
      return { label: ratio(node), marker: ratio(node.querySelector('.link-explore-mark')) };
    });
    assert.ok(contrast.label >= 4.5, `dark link contrast: ${contrast.label}`);
    assert.ok(contrast.marker >= 4.5, `dark Explore marker contrast: ${contrast.marker}`);
    await link.click(); await waitForNote(page, 'Questions');
    assert.ok(await lastPane(page).locator('a[data-note-id="Intillectual"]').count() > 0);
    assert.ok(await lastPane(page).locator('.backlinks a').count() > 0, 'concept backlinks remain discoverable');
    assert.equal(await overflow(), true);
    await page.locator('#search-input').fill('Uncertainty');
    const result = page.locator('#search-results').getByRole('option', { name: /Uncertainty/i }).first();
    await result.click(); await waitForNote(page, 'Uncertainty');
    assert.equal(await overflow(), true);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

const stack = (page) => page.locator('#stack');
const lastPane = (page) => page.locator('.stack > .pane').last();
/** The full-page account region and its content, never a `.pane`. */
const accountRegion = (page) => page.locator('#account');
const accountBody = (page) => page.locator('#account-content');
const paneCount = (page) => page.locator('.stack > .pane').count();

const currentView = (page) =>
  page.evaluate(() => new URL(location.href).searchParams.get('view') ?? 'reader');

async function waitForNote(page, title = null) {
  await page.waitForFunction((expected) => {
    const pane = document.querySelector('.stack > .pane:last-child');
    if (!pane) return false;
    const content = pane.querySelector('.note-content');
    if (!content || content.hasAttribute('aria-busy') || content.childElementCount === 0) return false;
    return expected ? (pane.getAttribute('aria-label') || '') === expected : true;
  }, title);
}

/** Wait for the account region, and for the named view's heading. */
async function waitForAccountView(page, view = 'account') {
  await accountRegion(page).waitFor();
  await page.waitForFunction((expected) => {
    const heading = document.querySelector('#account-content h1');
    return Boolean(heading) && heading.textContent.trim() === expected
      && !document.querySelector('#account-content .account-loading');
  }, ACCOUNT_TITLES[view] ?? view);
  return accountBody(page);
}

/** Open an account view through the header entry and the region's own nav. */
async function goToView(page, view = 'account') {
  if (!(await accountRegion(page).isVisible())) {
    // The gear is stable while a restored session loads asynchronously.
    // Account-specific tests cover the header's Me entry separately.
    await page.click('#settings-button');
    await accountRegion(page).waitFor();
  }
  if ((await currentView(page)) !== view) {
    await page.locator(`#account [data-account-view="${view}"]`).click();
  }
  await page.waitForFunction((expected) => {
    return (new URL(location.href).searchParams.get('view') ?? 'reader') === expected;
  }, view);
  return waitForAccountView(page, view);
}

/** The account view and the sign-in dialog share one form; this fills either. */
async function completeSignIn(scope, email) {
  await scope.locator('input[type="email"]').fill(email);
  await scope.getByRole('button', { name: 'Continue' }).click();
  await scope.locator('.demo-code-value').waitFor();
  await scope.locator('input[type="text"]').fill(DEMO_VERIFICATION_CODE);
  await scope.getByRole('button', { name: 'Sign in' }).click();
}

async function signInFromAccount(page, email) {
  const body = await goToView(page, 'account');
  await body.locator('.demo-signin').waitFor();
  await completeSignIn(body, email);
  await body.locator('.demo-facts').waitFor();
  return body;
}

/** Count vessel paths, not the decorative legend's SVG paths. */
async function assertCollection(page, count, { subject = null, format = null } = {}) {
  const collection = accountBody(page).locator('.activity-collection');
  await collection.locator(`.activity-collection-count[data-count="${count}"]`).waitFor();
  await page.waitForFunction((expected) =>
    document.querySelectorAll('#account-content .activity-collection-svg path').length === Math.min(expected, 160), count);
  assert.equal(await collection.locator('.activity-collection-count').textContent(), `${count} ${count === 1 ? 'activity' : 'activities'}`);
  if (subject) assert.equal(await collection.locator(`.activity-collection-legend-item[data-subject="${subject}"]`).getAttribute('data-count'), String(count));
  if (format) assert.equal(await collection.locator(`.activity-collection-format[data-format="${format}"]`).textContent(), `${format[0].toUpperCase()}${format.slice(1)} ${count}`);
  assert.doesNotMatch(await collection.textContent(), /%|score|goal|streak|ranking/i);
  return collection;
}

async function assertUserSkeleton(page) {
  const loading = accountBody(page).locator('.account-loading');
  await loading.waitFor();
  assert.equal(await loading.getAttribute('aria-busy'), 'true');
  assert.equal(await loading.locator('h1').textContent(), 'Me');
  assert.deepEqual(await loading.locator('h2').allTextContents(), [
    'Your collection', 'Activity history', 'Pinned portfolio', 'Your reading', 'Vitruvian scholarship',
  ]);
  assert.ok(await loading.locator('.account-loading-bar[aria-hidden="true"]').count() >= 8);
  assert.equal(await accountBody(page).locator('.demo-row, .activity-collection-count, .demo-facts').count(), 0,
    'no invented counts or stale private rows while loading');
}

async function openActivityDialog(page) {
  await page.locator('button.demo-log-activity').click();
  const dialog = page.locator('dialog.demo-dialog-activity');
  await dialog.waitFor();
  return dialog;
}

async function logActivity(page, { reflection = '', files = [] } = {}) {
  const dialog = await openActivityDialog(page);
  if (reflection) await dialog.locator('textarea').fill(reflection);
  if (files.length) await dialog.locator('input[type="file"]').setInputFiles(files);
  await dialog.getByRole('button', { name: 'Save as pending' }).click();
  return dialog;
}

/** Read the demo's own IndexedDB, so statistics can be asserted exactly. */
async function readDemoData(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('vitruvian-demo');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const readAll = (store) => new Promise((resolve, reject) => {
      const request = db.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const [accounts, stats] = await Promise.all([readAll('accounts'), readAll('stats')]);
    db.close();
    return { accounts, stats };
  });
}

async function statsFor(page, email) {
  const { accounts, stats } = await readDemoData(page);
  const account = accounts.find((record) => record.email === email);
  assert.ok(account, `the local account ${email} must exist`);
  return stats.find((record) => record.accountId === account.id) ?? { pages: {}, activeMs: 0 };
}

/** Every stored submission for one local account, read straight from IndexedDB. */
async function submissionsFor(page, email) {
  const { accounts } = await readDemoData(page);
  const account = accounts.find((record) => record.email === email);
  assert.ok(account, `the local account ${email} must exist`);
  return page.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('vitruvian-demo');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise((resolve, reject) => {
      const request = db.transaction('submissions', 'readonly').objectStore('submissions').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows.filter((row) => row.accountId === accountId);
  }, account.id);
}

/* ------------------------------------------------------- course workflows --- */
const courseLesson = (page, id) => page.locator(`#course .course-lesson[data-note-id="${id}"]`);
const courseToc = (page, id) => page.locator(`#course .course-toc a[data-note-id="${id}"]`);
const guestActivities = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities') ?? '[]'));
/** Query the public local-store API, without reaching into the app's state. */
async function courseAccountData(page, email) {
  return page.evaluate(async (email) => {
    const { createDemoStore } = await import(new URL('./demo-store.js', location.href).href);
    const store = createDemoStore();
    const account = (await store.listAccounts()).find(account => account.email === email);
    if (!account) throw new Error(`Missing test account: ${email}`);
    return {
      stats: await store.getStats(account.id),
      submissions: await store.listSubmissions({ accountId: account.id }),
    };
  }, email);
}
async function settleFrames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
}
async function settleCourse(page, id = null) {
  await page.locator('#course').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#course article.course-note').length === 12 && !document.querySelector('#course [aria-busy="true"]'));
  if (id) await page.waitForFunction(expected => document.querySelector('#course .course-toc [aria-current="location"]')?.dataset.noteId === expected && new URL(location.href).searchParams.get('note') === expected, id);
  await settleFrames(page);
}
async function assertMainRegion(page, expected) {
  for (const id of ['course', 'stack', 'account']) assert.equal(await page.locator(`#${id}`).isVisible(), id === expected, `only ${expected} is visible: ${id}`);
}

for (const prefix of ['', config.projectPath]) {
  test(`header Course resumes exact fragment and scrolled offset after Explore at ${prefix || '/'}`, { skip: !playwright }, async () => {
    const { context, page, errors } = await openPage({ url: `${prefix}/?course=guide&note=Orientation#what-brought-you-here`, reducedMotion: 'reduce' });
    try {
      await settleCourse(page, 'Orientation');
      const course = page.locator('#course');
      const fragmentOffset = await course.evaluate(node => node.scrollTop);
      await course.evaluate(node => { node.scrollTop += 80; });
      await settleCourse(page, 'Orientation');
      const position = await course.evaluate(node => node.scrollTop);
      const canonical = href => { const url = new URL(href, page.url()); url.searchParams.sort(); return url.href; };
      const route = canonical(page.url());
      assert.ok(position > fragmentOffset && position > 0, 'fixture moves past the fragment without leaving Orientation');
      assert.equal(new URL(route).hash, '#what-brought-you-here');
      await page.locator('#explore-link').click();
      await waitForNote(page, 'Orientation');
      const resume = page.locator('#course-link');
      assert.equal(canonical(await resume.getAttribute('href')), route, 'header href selects the saved Course fragment even when current Explore note is in Course');
      await resume.click();
      await settleCourse(page, 'Orientation');
      assert.equal(canonical(page.url()), route);
      assert.equal(await course.evaluate(node => node.scrollTop), position, 'header resumes the exact saved offset, not zero or the fragment heading');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test(`Course mounts source notes and navigates TOC/next/previous/fragments at ${prefix || '/'}`, { skip: !playwright }, async () => {
    const { context, page, errors } = await openPage({ url: `${prefix}/?course=guide&note=Orientation`, reducedMotion: 'reduce' });
    try {
      await settleCourse(page, 'Orientation');
      await assertMainRegion(page, 'course');
      const data = await page.evaluate(async () => (await fetch('./notes.json')).json());
      const chapters = data.bootstrap.curriculum.chapters;
      const ids = chapters.flatMap(chapter => chapter.notes.map(note => note.id));
      assert.equal(chapters.length, 8);
      assert.equal(ids.length, 12);
      assert.equal(ids[1], 'Finding support');
      for (const selector of ['article.course-note', '.course-toc a']) assert.deepEqual(await page.locator(`#course ${selector}`).evaluateAll(nodes => nodes.map(node => node.dataset.noteId)), ids);
      assert.equal(await page.locator('#course .course-chapter').count(), 8);
      assert.match(await page.locator('#course .course-introduction').innerText(), /browser contacts that external service/);
      const content = await page.evaluate(notes => [...document.querySelectorAll('#course article.course-note')].map(article => {
        const source = new DOMParser().parseFromString(notes[article.dataset.noteId].html, 'text/html').cloneNode(true);
        const actual = article.cloneNode(true);
        for (const root of [source, actual]) for (const marker of root.querySelectorAll('[data-link-marker]')) marker.remove();
        return { id: article.dataset.noteId, missing: [...source.querySelectorAll('p,li')].map(node => node.textContent.trim()).filter(text => text && !actual.textContent.includes(text)) };
      }), data.notes);
      for (const result of content) assert.deepEqual(result.missing, [], result.id);
      assert.equal(await page.locator('#course .chart-embed iframe').count(), 6);
      assert.equal(await page.locator('#course .chart-embed button').count(), 0);
      assert.equal(await page.locator('#explore-link').isVisible(), true);
      assert.deepEqual(await guestActivities(page), []);
      await courseLesson(page, 'Orientation').locator('.course-next').click();
      await settleCourse(page, 'Finding support');
      const support = courseLesson(page, 'Finding support');
      assert.match(await support.textContent(), /Optional private activity/);
      assert.match(await support.textContent(), /No response is collected/);
      assert.equal(await support.locator('form,textarea,.inline-activity,button.demo-log-activity').count(), 0);
      assert.equal(await support.getByRole('button', { name: /Log activity/i }).count(), 0);
      for (const href of ['https://childhelplineinternational.org/helplines/', 'https://learning.nspcc.org.uk/news/why-language-matters/safe-adults', 'https://www.unicef.org/documents/i-support-my-friends', 'https://www.unicef.org/youthledaction/mental-wellness-young-changemaker']) assert.equal(await support.locator(`a[href="${href}"]`).count(), 1);
      assert.deepEqual(await guestActivities(page), [], 'private reading creates no guest response');
      await support.locator('.course-previous').click();
      await settleCourse(page, 'Orientation');
      await courseToc(page, 'Finding support').click();
      await settleCourse(page, 'Finding support');
      assert.equal(await page.locator('#course .course-toc [aria-current]').count(), 1);
      await page.goto(`${prefix}/?course=guide&note=Orientation#what-brought-you-here`);
      const offset = () => page.locator('#course .inline-activity-title').evaluate(node => node.getBoundingClientRect().top - document.querySelector('#course').getBoundingClientRect().top);
      await settleCourse(page, 'Orientation');
      assert.ok(Math.abs(await offset() - 24) < 3, 'direct fragment positions actual heading');
      await page.reload();
      await settleCourse(page, 'Orientation');
      assert.ok(Math.abs(await offset() - 24) < 3, 'reload positions actual heading');
      assert.equal(new URL(page.url()).pathname, `${prefix}/`);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('Course/Explore preserve the current note, ordinary wiki links stay in book, outside links exit, and history works', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Orientation', reducedMotion: 'reduce' });
  try {
    await settleCourse(page, 'Orientation');
    await courseToc(page, 'Physical wellness').click();
    await settleCourse(page, 'Physical wellness');
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Physical wellness');
    await assertMainRegion(page, 'stack');
    assert.equal(new URL(page.url()).searchParams.has('course'), false);
    await page.locator('#course-link').click();
    await settleCourse(page, 'Physical wellness');
    await courseLesson(page, 'Physical wellness').locator('article a[data-note-id="Movement"]').first().click();
    await settleCourse(page, 'Movement');
    await page.goBack();
    await settleCourse(page, 'Physical wellness');
    await page.goForward();
    await settleCourse(page, 'Movement');
    await courseToc(page, 'Orientation').click();
    await settleCourse(page, 'Orientation');
    await courseLesson(page, 'Orientation').locator('article a[data-note-id="Base Note"]').first().click();
    await waitForNote(page);
    await assertMainRegion(page, 'stack');
    assert.equal(new URL(page.url()).searchParams.has('course'), false);
    assert.equal(new URL(page.url()).searchParams.getAll('stackedNotes').at(-1) ?? new URL(page.url()).searchParams.get('note'), 'Base Note');
    await page.goBack();
    await settleCourse(page, 'Orientation');
    await page.goForward();
    await waitForNote(page);
    await assertMainRegion(page, 'stack');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Course guest save and activity log preserve exact book position and stable cross-presentation identity', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Orientation#what-brought-you-here', reducedMotion: 'reduce' });
  try {
    await settleCourse(page, 'Orientation');
    const block = courseLesson(page, 'Orientation').locator('.inline-activity');
    await block.locator('textarea').fill('A course response.');
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    const [saved] = await guestActivities(page);
    assert.equal(saved.noteId, 'Orientation#what-brought-you-here');
    const log = block.locator('.activity-log-link');
    await log.scrollIntoViewIfNeeded();
    await settleFrames(page);
    const before = await page.locator('#course').evaluate(node => node.scrollTop);
    const readingUrl = page.url();
    await log.click();
    await waitForAccountView(page);
    await assertMainRegion(page, 'account');
    const route = new URL(page.url());
    assert.equal(route.searchParams.get('course'), 'guide');
    assert.equal(route.searchParams.get('section'), 'activity-history');
    assert.equal(route.hash, '#what-brought-you-here');
    await page.locator('#account #activity-history').waitFor();
    await page.locator('#account-back').click();
    await settleCourse(page, 'Orientation');
    const returned = new URL(page.url());
    const original = new URL(readingUrl);
    returned.searchParams.sort();
    original.searchParams.sort();
    assert.equal(returned.href, original.href, 'same reading route regardless of canonical query key order');
    assert.equal(await page.locator('#course').evaluate(node => node.scrollTop), before);
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Orientation');
    const explored = await waitForInlineForm(page);
    assert.equal(await explored.locator('textarea').inputValue(), 'A course response.');
    await explored.locator('textarea').fill('Edited in Explore.');
    await explored.getByRole('button', { name: 'Save response' }).click();
    await explored.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    await page.locator('#course-link').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), 'Edited in Explore.', 'a retained pristine Course field follows the Explore save');
    assert.match(await block.locator('.inline-activity-status').textContent(), /Saved on this device/);
    await block.locator('textarea').fill('Unsaved Course draft.');
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Orientation');
    const exploredAgain = await waitForInlineForm(page);
    assert.equal(await exploredAgain.locator('textarea').inputValue(), 'Edited in Explore.');
    await exploredAgain.locator('textarea').fill('A newer Explore save.');
    await exploredAgain.getByRole('button', { name: 'Save response' }).click();
    await exploredAgain.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    await page.locator('#course-link').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), 'Unsaved Course draft.', 'another presentation must not overwrite unsaved typing');
    assert.match(await block.locator('.inline-activity-status').textContent(), /Unsaved changes/);
    const rows = await guestActivities(page);
    assert.equal(rows[0].reflection, 'A newer Explore save.', 'the draft is not implicitly saved');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, saved.id);
    assert.equal(rows[0].noteId, 'Orientation#what-brought-you-here');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('signed-in Course/Explore saves refresh pristine retained forms, preserve drafts, and never cross accounts', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?view=account&course=guide&note=Orientation#what-brought-you-here', reducedMotion: 'reduce' });
  try {
    const email = 'retained-course@example.com';
    const body = await waitForAccountView(page);
    await completeSignIn(body, email);
    await body.locator('.demo-facts').waitFor();
    await page.locator('#account-back').click();
    await settleCourse(page, 'Orientation');
    const block = courseLesson(page, 'Orientation').locator('.inline-activity');
    const save = async (control, reflection) => {
      await control.locator('textarea').fill(reflection);
      await control.getByRole('button', { name: 'Save for review' }).click();
      await control.locator('.inline-activity-status').filter({ hasText: 'Saved to your account' }).waitFor();
    };
    await save(block, 'Account A Course save.');
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Orientation');
    const explored = await waitForInlineForm(page);
    // A newly mounted signed-in form does not load prior submissions. Once
    // both presentations are retained, own saves must sync between them.
    await save(explored, 'Account A Explore save.');
    await page.locator('#course-link').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), 'Account A Explore save.');
    assert.match(await block.locator('.inline-activity-status').textContent(), /Saved to your account/);
    await block.locator('textarea').fill('Account A unsaved Course draft.');
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Orientation');
    await save(await waitForInlineForm(page), 'Account A newer Explore save.');
    await page.locator('#course-link').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), 'Account A unsaved Course draft.');
    assert.match(await block.locator('.inline-activity-status').textContent(), /Unsaved changes/);
    const { submissions } = await courseAccountData(page, email);
    assert.ok(submissions.some(row => row.reflection === 'Account A newer Explore save.'));
    assert.ok(submissions.every(row => row.noteId === 'Orientation#what-brought-you-here'));
    assert.ok(!submissions.some(row => row.reflection === 'Account A unsaved Course draft.'));

    await goToView(page);
    await body.getByRole('button', { name: 'Sign out' }).click();
    await body.locator('.demo-signin').waitFor();
    for (const control of [block, inlineActivity(page)]) {
      assert.equal(await control.locator('textarea').inputValue(), '', 'sign-out clears both retained private fields, including drafts');
      assert.doesNotMatch(await control.locator('.inline-activity-status').textContent(), /Saved to your account|Pending review/);
    }
    const otherEmail = 'other-retained-course@example.com';
    await completeSignIn(body, otherEmail);
    await body.locator('.demo-facts').waitFor();
    await page.locator('#account-back').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), '');
    await page.locator('#explore-link').click();
    await waitForNote(page, 'Orientation');
    const otherExplore = await waitForInlineForm(page);
    assert.equal(await otherExplore.locator('textarea').inputValue(), '');
    await save(otherExplore, 'Account B only.');
    await page.locator('#course-link').click();
    await settleCourse(page, 'Orientation');
    assert.equal(await block.locator('textarea').inputValue(), 'Account B only.');
    const other = await courseAccountData(page, otherEmail);
    assert.ok(other.submissions.length > 0);
    assert.ok(other.submissions.every(row => row.reflection === 'Account B only.' && row.noteId === 'Orientation#what-brought-you-here'));
    assert.deepEqual((await courseAccountData(page, email)).submissions, submissions, 'another account cannot modify the first account’s submissions');
    assert.deepEqual(await guestActivities(page), []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('375px Course contents expands by keyboard and closes on selection without horizontal overflow', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?course=guide&note=Orientation', viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  try {
    // The introduction fills the initial phone viewport; no lesson is counted
    // as read until it is actually visible or selected.
    await settleCourse(page);
    const contents = page.locator('#course .course-contents');
    assert.equal(await contents.evaluate(node => node.open), false);
    await contents.locator('summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await contents.evaluate(node => node.open), true);
    await courseToc(page, 'Finding support').focus();
    await page.keyboard.press('Enter');
    await settleCourse(page, 'Finding support');
    assert.equal(await contents.evaluate(node => node.open), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.equal(await page.locator('#course').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await assertMainRegion(page, 'course');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const view of ['settings', 'account']) {
  test(`direct Course ${view} URL returns to book`, { skip: !playwright }, async () => {
    const { context, page, errors } = await openPage({ url: `/?course=guide&note=Orientation&view=${view}#what-brought-you-here`, reducedMotion: 'reduce' });
    try {
      await waitForAccountView(page, view);
      await assertMainRegion(page, 'account');
      await page.locator('#account-back').click();
      await settleCourse(page, 'Orientation');
      await assertMainRegion(page, 'course');
      assert.equal(new URL(page.url()).searchParams.get('course'), 'guide');
      assert.equal(new URL(page.url()).hash, '#what-brought-you-here');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('Course counts only read notes and resumes visits and time after Explore and account returns', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?view=account&course=guide&note=Orientation', reducedMotion: 'reduce' });
  try {
    await page.clock.install();
    const body = await waitForAccountView(page);
    await completeSignIn(body, 'course-reader@example.com');
    await body.locator('.demo-facts').waitFor();
    await page.locator('#account-back').click();
    await settleCourse(page, 'Orientation');
    await page.clock.runFor(1_200);
    await goToView(page);
    let { stats } = await courseAccountData(page, 'course-reader@example.com');
    assert.deepEqual(Object.keys(stats.pages), ['Orientation']);
    assert.ok(stats.pages.Orientation.count >= 1);
    assert.ok(stats.activeMs >= 1_200);
    for (const returnFrom of ['account', 'settings', 'explore']) {
      if (returnFrom === 'settings') await goToView(page, 'settings');
      const before = stats;
      await page.locator('#account-back').click();
      await settleCourse(page, 'Orientation');
      if (returnFrom === 'explore') {
        await page.locator('#explore-link').click();
        await waitForNote(page, 'Orientation');
        const inExplore = (await courseAccountData(page, 'course-reader@example.com')).stats;
        await page.locator('#course-link').click();
        await settleCourse(page, 'Orientation');
        await page.clock.runFor(1_200);
        await goToView(page);
        stats = (await courseAccountData(page, 'course-reader@example.com')).stats;
        assert.ok(stats.pages.Orientation.count > inExplore.pages.Orientation.count, 'returning from Explore to the same Course note starts a new visit');
        assert.ok(stats.activeMs > inExplore.activeMs, 'Course reading time resumes after Explore');
      } else {
        await page.clock.runFor(1_200);
        await goToView(page);
        stats = (await courseAccountData(page, 'course-reader@example.com')).stats;
      }
      assert.deepEqual(Object.keys(stats.pages), ['Orientation'], 'mounting all course lessons does not count unread notes');
      assert.ok(stats.pages.Orientation.count > before.pages.Orientation.count, `same-note return from ${returnFrom} counts a visit`);
      assert.ok(stats.activeMs >= before.activeMs + 1_200, `time resumes after ${returnFrom}`);
    }
    await page.locator('#account-back').click();
    await settleCourse(page, 'Orientation');
    await courseLesson(page, 'Orientation').locator('.course-next').click();
    await settleCourse(page, 'Finding support');
    await goToView(page);
    stats = (await courseAccountData(page, 'course-reader@example.com')).stats;
    assert.deepEqual(Object.keys(stats.pages).sort(), ['Finding support', 'Orientation']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('Course module namespaces cross-note IDs/ARIA, retries one failed section, and stops notifications when hidden/disposed', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    await page.evaluate(async () => {
      const { createCourseReader } = await import(new URL('./course-reader.js', location.href).href);
      const host = document.createElement('div');
      host.id = 'course-module-harness';
      host.style.cssText = 'position:fixed;inset:0;z-index:10000;overflow:auto;height:300px;background:white';
      document.body.append(host);
      const calls = [], active = [];
      let fail = true;
      const reader = createCourseReader(host, {
        curriculum: { title: 'Fixture book', chapters: [{ title: 'Chapter', notes: [{ id: 'A', title: 'A' }, { id: 'B', title: 'B' }] }] },
        hrefForNote: id => `?note=${id}`,
        loadNote: async id => {
          calls.push(id);
          if (id === 'B' && fail) { fail = false; throw new Error('Synthetic single-note failure'); }
          return { id, html: '<h1 id="same">Title</h1><section aria-labelledby="same" aria-describedby="description"><h2 id="description">Description</h2><label for="answer">Answer</label><input id="answer" aria-describedby="description"><a href="#same">Local heading</a><p style="height:500px">Source prose</p></section>' };
        },
        onActiveNote: id => active.push(id),
      });
      await reader.ready;
      window.__courseHarness = { host, reader, calls, active };
    });
    const host = page.locator('#course-module-harness');
    assert.equal(await host.locator('article').count(), 1);
    assert.equal(await host.locator('.course-error').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.__courseHarness.active), [], 'mount is not a read notification');
    await host.getByRole('button', { name: 'Retry B', exact: true }).click();
    await host.locator('article[data-note-id="B"]').waitFor();
    const refs = await host.evaluate(node => {
      const articles = [...node.querySelectorAll('article')];
      const allIds = [...node.querySelectorAll('[id]')].map(element => element.id);
      return { unique: new Set(allIds).size === allIds.length,
        valid: articles.every(article => [...article.querySelectorAll('[aria-labelledby],[aria-describedby],[for],a[href^="#"]')].every(element => {
          const references = ['aria-labelledby', 'aria-describedby', 'for'].flatMap(attr => (element.getAttribute(attr) || '').split(/\s+/).filter(Boolean));
          if (element.getAttribute('href')?.startsWith('#')) references.push(element.getAttribute('href').slice(1));
          return references.every(id => [...article.querySelectorAll('[id]')].some(target => target.id === id));
        })) };
    });
    assert.deepEqual(refs, { unique: true, valid: true });
    assert.deepEqual(await page.evaluate(() => window.__courseHarness.calls), ['A', 'B', 'B'], 'retry reloads only the failed note');
    await page.evaluate(() => {
      const h = window.__courseHarness;
      h.host.hidden = true;
      h.active.length = 0;
      h.reader.navigate('B');
      h.host.dispatchEvent(new Event('scroll'));
    });
    await settleFrames(page);
    assert.deepEqual(await page.evaluate(() => window.__courseHarness.active), []);
    await page.evaluate(() => {
      const h = window.__courseHarness;
      h.host.hidden = false;
      h.reader.dispose();
      h.host.dispatchEvent(new Event('scroll'));
    });
    await settleFrames(page);
    assert.equal(await host.locator('.course-layout').count(), 0);
    assert.equal(await page.evaluate(() => window.__courseHarness.reader.navigate('A')), false);
    assert.deepEqual(await page.evaluate(() => window.__courseHarness.active), []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* ------------------------------------------------------------------ tests --- */

test('User is a full-page account region, not a pane in the stack', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    assert.equal(await paneCount(page), 1);

    await page.click('#login-link');
    const body = await waitForAccountView(page, 'account');

    // The region is exposed; the reading stack is hidden but still mounted.
    assert.equal(await accountRegion(page).isVisible(), true);
    assert.equal(await stack(page).isVisible(), false);
    assert.equal(await paneCount(page), 1, 'the note pane is kept, not replaced');
    assert.equal(await page.locator('#account .pane').count(), 0, 'an account view is never a pane');
    assert.equal(await page.locator('.pane[data-note-id^="demo:"]').count(), 0);

    // The reading query parameters survive; `view` is the only addition.
    assert.equal(await currentView(page), 'account');
    assert.match(page.url(), /note=Base(%20|\+)Note/);
    assert.equal((await body.locator('h1.demo-title').textContent()).trim(), 'Me');
    assert.match(await body.textContent(), /Insecure local-only demo/);
    assert.match(await body.textContent(), /no server, no real authentication and no email/);

    // Settings and Admin live inside the region, never in global navigation.
    assert.equal(await page.locator('header button', { hasText: 'Admin' }).count(), 0);
    assert.equal(await page.locator('header a', { hasText: 'Settings' }).count(), 0);
    assert.equal(await page.locator('#account [data-account-view="settings"]').count(), 1);
    assert.equal(await page.locator('#account [data-account-view="admin"]').isVisible(), false,
      'the admin entry is hidden until an admin is signed in');

    // Signing in states the demo limits and keeps the reader working.
    await body.locator('input[type="email"]').fill('not-an-email');
    await body.getByRole('button', { name: 'Continue' }).click();
    assert.match(await body.locator('.demo-error:visible').textContent(), /does not look like an email/);

    await body.locator('input[type="email"]').fill('Ada@Example.com');
    await body.getByRole('button', { name: 'Continue' }).click();
    // The code is on screen because there is no email delivery.
    assert.equal((await body.locator('.demo-code-value').textContent()).trim(), DEMO_VERIFICATION_CODE);

    await body.locator('input[type="text"]').fill('000000');
    await body.getByRole('button', { name: 'Sign in' }).click();
    assert.match(await body.locator('.demo-error:visible').textContent(), /does not match/);

    await body.locator('input[type="text"]').fill(DEMO_VERIFICATION_CODE);
    await body.getByRole('button', { name: 'Sign in' }).click();
    await body.locator('.demo-facts').waitFor();

    assert.match(await body.textContent(), /Signed in as ada@example\.com/);
    assert.match(await body.textContent(), /Local estimate, measured in this browser only/);
    assert.match(await body.textContent(), /Nothing pinned yet\./);
    assert.match(await body.textContent(), /No activity logged yet\./);
    assert.equal(await body.locator('a.demo-evidence-download').count(), 0);
    assert.equal(await paneCount(page), 1, 'signing in adds no pane');

    // Visiting every region leaves the reading stack exactly as it was: an
    // account view never enters `state.stack` and never renders as a pane.
    await goToView(page, 'settings');
    assert.equal(await paneCount(page), 1);
    assert.equal(await lastPane(page).getAttribute('data-note-id'), 'Base Note');
    assert.match(page.url(), /note=Base(%20|\+)Note/);
    assert.equal(await page.locator('.pane[data-note-id^="demo:"]').count(), 0);
    await goToView(page, 'account');
    assert.equal(await paneCount(page), 1);
    assert.equal(await lastPane(page).getAttribute('data-note-id'), 'Base Note');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Settings offers the appearance presets with no account at all', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    const body = await goToView(page, 'settings');
    assert.equal((await body.locator('h1.demo-title').textContent()).trim(), 'Settings');
    assert.equal(await body.locator('.demo-signin').count(), 0, 'Settings needs no session');

    const layout = body.locator('#demo-reading-mode');
    await layout.waitFor();
    assert.deepEqual(await layout.locator('option').allTextContents(), ['Page', 'Stacked tabs (advanced)']);
    assert.equal(await layout.inputValue(), 'page');
    assert.equal(await body.locator('label[for="demo-reading-mode"]').count(), 1);

    const select = body.locator('#demo-appearance');
    await select.waitFor();
    assert.deepEqual(
      await select.locator('option').allTextContents(),
      ['Clear', 'Paper', 'Soft Lilac', 'Minimal', 'Things', 'Blue Topaz', 'Dark (dark mode)', 'Academy (light)', 'Editorial (serif)'],
    );
    assert.equal(await select.inputValue(), 'clear');
    assert.equal(await select.evaluate((element) => element.tagName), 'SELECT');
    // The control is labelled, and its hint is associated.
    assert.equal(await body.locator('label[for="demo-appearance"]').count(), 1);
    assert.equal(await select.getAttribute('aria-describedby'), 'demo-appearance-hint');
    assert.equal(await body.locator('#demo-appearance-hint').count(), 1);

    // Random is opt-in: hidden by default, shown from Settings.
    assert.equal(await page.locator('#random-button').isVisible(), false);
    const random = body.locator('#demo-random');
    assert.equal(await random.isChecked(), false);
    await random.check();
    await page.waitForFunction(() => !document.querySelector('#random-button').hidden);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('logging an activity needs a reflection or a file, and lands as pending', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Breath' });
  try {
    await waitForNote(page, 'Breath');
    const logButton = page.locator('button.demo-log-activity');
    assert.equal(await logButton.count(), 1);
    assert.equal((await logButton.textContent()).trim(), 'Log activity');

    // A signed-out reader is asked to sign in first, then the activity resumes.
    await logButton.click();
    const signInDialog = page.locator('dialog.demo-dialog-signin');
    await signInDialog.waitFor();
    await completeSignIn(signInDialog, 'reader@example.com');
    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    assert.match(await dialog.locator('.demo-dialog-title').textContent(), /Log activity — Breath/);
    assert.match(await dialog.textContent(), /2\.0 MB each/);
    assert.match(await dialog.textContent(), /never opened in the page/);

    // Neither a reflection nor a file: refused, with an associated error.
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.locator('.demo-error-summary').waitFor();
    assert.match(await dialog.locator('.demo-error-summary').textContent(), /Add a reflection or attach a file/);
    assert.equal(await dialog.locator('[aria-invalid="true"]').count(), 0, 'neither field is wrong on its own');

    await dialog.locator('textarea').fill('  Two slow breaths before the first meeting.  ');
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.match(await page.locator('#status').textContent(), /Activity logged and saved as pending review/);

    const savedLink = page.locator('a.activity-log-link');
    await savedLink.waitFor();
    assert.equal(await savedLink.textContent(), 'View activity log');
    await savedLink.click();
    const body = await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'physical', format: 'practice' });
    assert.deepEqual(await body.locator('#activity-history .activity-tag').allTextContents(), ['Physical', 'Practice']);
    await page.waitForFunction(() => document.activeElement === document.querySelector('#activity-history h2'));
    await body.locator('.demo-row').waitFor();
    assert.equal(await body.locator('.demo-row').count(), 1);
    assert.equal((await body.locator('.demo-status').first().textContent()).trim(), 'Pending');
    assert.match(await body.textContent(), /Two slow breaths before the first meeting\./);
    assert.match(await body.textContent(), /No review yet\./);
    assert.equal(await paneCount(page), 1);

    // A note without `activity: true` never grows the control.
    await page.goto('/?note=Base Note');
    await waitForNote(page);
    assert.equal(await page.locator('button.demo-log-activity').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a signed-out reader can save an activity locally, then merge it on sign-in', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Movement' });
  try {
    await waitForNote(page, 'Movement');
    await page.locator('button.demo-log-activity').click();
    const signIn = page.locator('dialog.demo-dialog-signin');
    await signIn.waitFor();
    await signIn.getByRole('button', { name: 'Save on this device' }).click();

    const guest = page.locator('dialog.demo-dialog-activity');
    await guest.waitFor();
    await guest.locator('textarea').fill('Walked around the block.');
    await guest.getByRole('button', { name: 'Save on this device' }).click();
    await guest.waitFor({ state: 'detached' });
    await page.locator('.demo-guest-marker').waitFor();
    const logLink = page.locator('a.activity-log-link');
    await logLink.waitFor();
    assert.equal(await logLink.textContent(), 'View activity log');
    await logLink.click();
    await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'physical', format: 'practice' });
    assert.deepEqual(await accountBody(page).locator('#activity-history .activity-tag').allTextContents(), ['Physical', 'Practice']);
    assert.equal(await accountBody(page).locator('#activity-history .demo-status').textContent(), 'Saved on this device');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Activity history');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('#activity-history').compareDocumentPosition(document.querySelector('.demo-signin')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    await page.locator('#account-back').click();

    await page.reload();
    await waitForNote(page, 'Movement');
    assert.equal(await page.locator('.demo-guest-marker').count(), 1);

    const body = await goToView(page, 'account');
    await body.getByText('Saved on this device', { exact: true }).waitFor();
    assert.match(await body.textContent(), /Walked around the block\./);

    await completeSignIn(body, 'guest@example.com');
    await body.locator('.demo-row .demo-status').filter({ hasText: /^Pending$/ }).waitFor();
    await assertCollection(page, 1, { subject: 'physical', format: 'practice' });
    assert.equal((await body.locator('.demo-status').first().textContent()).trim(), 'Pending');
    assert.match(await body.textContent(), /Walked around the block\./);
    assert.equal(await page.evaluate(() => localStorage.getItem('vitruvian.guest-activities')), '[]');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('evidence: images preview, other files download, uploaded markup never runs', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Movement' });
  try {
    await waitForNote(page, 'Movement');
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'evidence@example.com');

    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    await dialog.locator('input[type="file"]').setInputFiles([
      { name: 'walk.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'payload.html', mimeType: 'text/html', buffer: Buffer.from('<img src=x onerror="window.__pwned = true">') },
    ]);
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.waitFor({ state: 'detached' });

    const body = await goToView(page, 'account');
    await body.locator('.demo-evidence-image').waitFor();

    const preview = body.locator('.demo-evidence-image');
    assert.match(await preview.getAttribute('src'), /^blob:/);
    assert.equal(await body.locator('.demo-evidence').count(), 1);

    const download = body.locator('a.demo-evidence-download');
    assert.equal(await download.count(), 1);
    assert.match(await download.textContent(), /Download payload\.html/);
    assert.equal(await download.getAttribute('download'), 'payload.html');
    assert.match(await download.getAttribute('href'), /^blob:/);
    assert.equal(await body.locator('iframe').count(), 0, 'evidence is never framed');
    assert.equal(await page.evaluate(() => window.__pwned ?? null), null, 'uploaded markup never ran');

    // Leaving the region revokes the object URLs it created, so they cannot be
    // reused after the evidence is off screen.
    const previewSrc = await preview.getAttribute('src');
    await page.locator('#account-back').click();
    await waitForNote(page);
    const revoked = await page.evaluate(async (url) => {
      try {
        await fetch(url);
        return false;
      } catch {
        return true;
      }
    }, previewSrc);
    assert.equal(revoked, true, 'the evidence object URL must be revoked with its view');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the admin page reviews seeded participants and keeps a history', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    const account = await signInFromAccount(page, 'admin@vitruvian.demo');
    // The demo admin is an ordinary local account, and only it sees the entry.
    assert.match(await account.textContent(), /Local account in this browser/);
    assert.equal(await page.locator('#account [data-account-view="admin"]').isVisible(), true);
    await page.locator('#account [data-account-view="admin"]').click();

    const admin = await waitForAccountView(page, 'admin');
    assert.equal((await admin.locator('h1.demo-title').textContent()).trim(), 'Admin');
    assert.equal(await currentView(page), 'admin');
    assert.match(await admin.textContent(), /Local-only demo admin/);
    assert.match(await admin.textContent(), /Synthetic sample statistics/);
    assert.equal(await admin.locator('.demo-row').filter({ hasText: 'Ada — synthetic participant' }).count(), 1);

    // Verify a seeded pending submission.
    const row = admin.locator('.demo-row').filter({ hasText: 'Movement' }).first();
    assert.equal((await row.locator('.demo-status').textContent()).trim(), 'Pending');
    await row.locator('select').selectOption('verified');
    await row.getByRole('button', { name: 'Save review' }).click();
    await admin.locator('.demo-row').filter({ hasText: 'Movement' }).first()
      .locator('.demo-status').filter({ hasText: 'Verified' }).waitFor();
    assert.match(await page.locator('#status').textContent(), /Review saved: Verified/);

    // Requesting changes needs feedback, and then records it.
    const row2 = admin.locator('.demo-row').filter({ hasText: 'Movement' }).first();
    await row2.locator('select').selectOption('changes_requested');
    await row2.getByRole('button', { name: 'Save review' }).click();
    assert.match(await row2.locator('.demo-error').first().textContent(), /Add feedback when requesting changes/);
    await row2.locator('textarea').fill('Add one sentence about the walk.');
    await row2.getByRole('button', { name: 'Save review' }).click();
    await admin.locator('.demo-feedback').filter({ hasText: 'Add one sentence about the walk.' }).waitFor();

    const history = admin.locator('.demo-row').filter({ hasText: 'Movement' }).first().locator('.demo-history');
    await history.locator('summary').click();
    assert.equal(await history.locator('.demo-history-item').count(), 2);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a pinned portfolio and its history survive a reload, and accounts stay separate', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Money check-in' });
  try {
    await waitForNote(page, 'Money check-in');
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'owner@example.com');
    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    await dialog.locator('textarea').fill('Wrote three lines at the end of the day.');
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.waitFor({ state: 'detached' });

    let body = await goToView(page, 'account');
    await body.locator('.demo-row').waitFor();
    assert.equal(await body.locator('.demo-gallery-card').count(), 0);

    // Pin it, whatever its review status.
    const pin = body.getByRole('button', { name: /^Pin the/ });
    await pin.click();
    await body.locator('.demo-gallery-card').waitFor();
    assert.equal(await body.locator('.demo-gallery-card').count(), 1);
    assert.match(await body.locator('.demo-gallery-card').textContent(), /Wrote three lines/);
    // The pinned item is still in the history.
    assert.equal(await body.locator('.demo-row').count(), 1);

    await page.reload();
    body = await goToView(page, 'account');
    await body.locator('.demo-gallery-card').waitFor();
    assert.match(await body.textContent(), /Signed in as owner@example\.com/);
    assert.equal(await body.locator('.demo-gallery-card').count(), 1);
    assert.equal((await body.locator('.demo-fact-value').nth(1).textContent()).trim(), '1');

    // Account switching: another address sees nothing of the first account.
    await body.getByRole('button', { name: 'Sign out' }).click();
    await body.locator('.demo-signin').waitFor();
    await completeSignIn(body, 'someone-else@example.com');
    await body.locator('.demo-facts').waitFor();
    assert.match(await body.textContent(), /Signed in as someone-else@example\.com/);
    assert.match(await body.textContent(), /Nothing pinned yet\./);
    assert.match(await body.textContent(), /No activity logged yet\./);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('clearing local data asks for confirmation and restores the fixtures', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Money check-in' });
  try {
    await waitForNote(page, 'Money check-in');
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'temp@example.com');
    const activity = page.locator('dialog.demo-dialog-activity');
    await activity.waitFor();
    await activity.locator('textarea').fill('Temporary.');
    await activity.getByRole('button', { name: 'Save as pending' }).click();
    await activity.waitFor({ state: 'detached' });

    const body = await goToView(page, 'account');
    await body.getByRole('button', { name: 'Clear local demo data' }).click();
    const confirm = page.locator('dialog.demo-dialog-confirm');
    await confirm.waitFor();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await confirm.waitFor({ state: 'detached' });
    assert.equal(await body.locator('.demo-row').count(), 1, 'cancel keeps the data');

    await body.getByRole('button', { name: 'Clear local demo data' }).click();
    await page.locator('dialog.demo-dialog-confirm').getByRole('button', { name: 'Clear local data' }).click();
    await page.locator('dialog.demo-dialog-confirm').waitFor({ state: 'detached' });
    // Clearing also ends the local session, so the sign-in form comes back.
    await body.locator('.demo-signin').waitFor();
    assert.match(await page.locator('#status').textContent(), /Local demo data cleared/);
    assert.match(await page.locator('#status').textContent(), /Synthetic fixtures restored/);
    // The account really is gone: signing in again starts from nothing.
    await completeSignIn(body, 'temp@example.com');
    await body.locator('.demo-facts').waitFor();
    assert.match(await body.textContent(), /No activity logged yet\./);
    assert.match(await body.textContent(), /Nothing pinned yet\./);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('dialogs take focus, keep it, dismiss on Escape, and block reader shortcuts', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Money check-in' });
  try {
    await waitForNote(page, 'Money check-in');
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'keys@example.com');

    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute('aria-labelledby'), await dialog.locator('.demo-dialog-title').getAttribute('id'));
    // Initial focus is the first field.
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');

    // Keyboard containment: Tab never reaches the reader behind the modal.
    for (let index = 0; index < 8; index += 1) {
      await page.keyboard.press('Tab');
      const escaped = await page.evaluate(() => {
        const active = document.activeElement;
        // Focus may leave for the browser chrome, which reports as <body>.
        if (!active || active === document.body || active === document.documentElement) return false;
        return !active.closest('dialog');
      });
      assert.equal(escaped, false, 'focus must not reach the reader while the modal is open');
    }

    // The reader's global shortcut must not steal focus while the modal is open.
    await page.keyboard.press('ControlOrMeta+k');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'search-input');

    // Escape dismisses and focus goes back to the control that opened it.
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.className ?? ''), 'demo-button demo-button-primary demo-log-activity');

    // With the modal gone, the shortcut works again.
    await page.keyboard.press('ControlOrMeta+k');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'search-input');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('storage that is missing or full never stops the notes, and never loses input', { skip: !playwright }, async () => {
  // 1. No IndexedDB at all.
  const missing = await openPage({
    initScript: () => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    },
  });
  try {
    await waitForNote(missing.page);
    await missing.page.click('#login-link');
    const body = accountBody(missing.page);
    await body.locator('.demo-failure').waitFor();
    assert.match(await body.textContent(), /Account unavailable/);
    assert.match(await body.textContent(), /The notes themselves are unaffected\./);

    // Settings does not depend on the store, so it still works here.
    await missing.page.locator('#account [data-account-view="settings"]').click();
    await missing.page.waitForFunction(() =>
      document.querySelector('#account-content h1')?.textContent.trim() === 'Settings');
    await missing.page.locator('#account-content #demo-appearance').waitFor();

    // Notes keep working.
    await missing.page.click('#app-title');
    await waitForNote(missing.page);
    assert.deepEqual(missing.errors, []);
  } finally {
    await missing.context.close();
  }

  // 2. IndexedDB present, but the write fails as it would on a full disk.
  const full = await openPage({ url: '/?note=Breath' });
  try {
    await waitForNote(full.page, 'Breath');
    await full.page.locator('button.demo-log-activity').click();
    await full.page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(full.page.locator('dialog.demo-dialog-signin'), 'full@example.com');
    const dialog = full.page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();

    await full.page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function patchedPut(...args) {
        if (this.name === 'submissions') throw new DOMException('simulated quota', 'QuotaExceededError');
        return original.apply(this, args);
      };
    });

    await dialog.locator('textarea').fill('Keep this text.');
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.locator('.demo-error-summary').waitFor();
    assert.match(await dialog.locator('.demo-error-summary').textContent(), /no room left/);
    // The dialog stays open with the input preserved, and the save is usable again.
    assert.equal(await dialog.locator('textarea').inputValue(), 'Keep this text.');
    assert.equal(await dialog.getByRole('button', { name: 'Save as pending' }).isEnabled(), true);
    assert.deepEqual(full.errors, []);
  } finally {
    await full.context.close();
  }
});

test('reading statistics count distinct notes for the signed-in reader only', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    // Signed out: nothing is measured, and the account view says so.
    let body = await goToView(page, 'account');
    await body.locator('.demo-signin').waitFor();
    await completeSignIn(body, 'measured@example.com');
    await body.locator('.demo-facts').waitFor();
    assert.equal((await body.locator('.demo-fact-value').nth(1).textContent()).trim(), '0');

    // Two distinct notes, opened the way a reader would.
    await page.click('#app-title');
    await waitForNote(page);
    await page.locator('#search-input').fill('Movement');
    await page.locator('.search-result').first().click();
    await waitForNote(page, 'Movement');
    // Let the view write land before the account view reads the statistics.
    await page.waitForTimeout(200);

    // A preview is not a page, and neither is an account view.
    body = await goToView(page, 'account');
    await body.locator('.demo-facts').waitFor();
    assert.equal((await body.locator('.demo-fact-value').nth(1).textContent()).trim(), '2');
    assert.match(await body.locator('.demo-fact-value').first().textContent(), /^\d+[smh]/);
    assert.match(await body.textContent(), /Local estimate, measured in this browser only/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('account views accrue no reading time or pages, and a closed dialog cannot resume tracking', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Breath' });
  try {
    await waitForNote(page, 'Breath');
    const body = await signInFromAccount(page, 'quiet@example.com');
    // The account view settles the tracker before it reads the statistics.
    const before = await statsFor(page, 'quiet@example.com');
    assert.ok(before.activeMs >= 0);

    // Stay on the account page, including through a dialog open and close: the
    // reader is hidden, so nothing may accrue and no page may be counted.
    await page.waitForTimeout(1_200);
    await body.getByRole('button', { name: 'Clear local demo data' }).click();
    await page.locator('dialog.demo-dialog-confirm').waitFor();
    await page.waitForTimeout(1_200);
    await page.locator('dialog.demo-dialog-confirm').getByRole('button', { name: 'Cancel' }).click();
    await page.locator('dialog.demo-dialog-confirm').waitFor({ state: 'detached' });
    await page.waitForTimeout(2_000);

    const after = await statsFor(page, 'quiet@example.com');
    assert.equal(after.activeMs, before.activeMs, 'a hidden reader must not accrue time');
    assert.deepEqual(Object.keys(after.pages).sort(), Object.keys(before.pages).sort());
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Return to notes keeps the reading URL, stack, horizontal position and scroll offsets', { skip: !playwright }, async () => {
  // Reduced motion keeps this test about positions, not about how long a smooth
  // centring animation takes on a busy machine.
  const { context, page, errors } = await openPage({
    reading: 'stacked',
    reducedMotion: 'reduce',
    viewport: { width: 1000, height: 320 },
    url: '/?note=Orientation',
  });
  try {
    await waitForNote(page, 'Orientation');
    assert.equal(await paneCount(page), 1);

    const firstSheet = page.locator('.stack > .pane').first().locator('.pane-sheet');
    const offset = await firstSheet.evaluate((element) => {
      element.scrollTo(0, 10_000);
      return element.scrollTop;
    });
    assert.ok(offset > 20, 'the first pane must be scrollable for this test');

    await lastPane(page).locator('a[data-note-id="Base Note"]').first().click();
    await page.locator('.stack > .pane').nth(1).waitFor();
    const readingUrl = page.url();
    assert.equal(await paneCount(page), 2);

    // Mark the panes so a rebuild would be obvious, then move the row.
    await page.evaluate(() => {
      document.querySelectorAll('.stack > .pane').forEach((pane, index) => {
        pane.dataset.marker = String(index);
      });
    });
    // Read the row's position back after the geometry pass has settled: the
    // covered-pane classes nudge a sticky scroller, and the reader's place is
    // where it comes to rest, not the first value written.
    const stackLeft = await stack(page).evaluate(async (element) => {
      element.scrollLeft = Math.min(140, element.scrollWidth - element.clientWidth);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return element.scrollLeft;
    });
    assert.ok(stackLeft > 0, 'the row must be horizontally scrollable for this test');

    const body = await goToView(page, 'account');
    assert.match(page.url(), /view=account/);
    assert.equal(await stack(page).isVisible(), false);

    await page.locator('#account-back').click();
    await page.waitForFunction(() => !document.querySelector('#stack').hidden);
    await page.waitForFunction((expected) => location.href === expected, readingUrl);
    assert.equal(page.url(), readingUrl, 'Return removes only `view`');

    // The DOM was retained: the same panes, with no rebuild.
    assert.equal(await paneCount(page), 2);
    assert.equal(await page.locator('.stack > .pane[data-marker="0"]').count(), 1);
    assert.equal(await page.locator('.stack > .pane[data-marker="1"]').count(), 1);

    // The horizontal position and the note's scroll offset came back.
    assert.equal(await stack(page).evaluate((element) => element.scrollLeft), stackLeft);
    await page.waitForFunction((expected) => {
      const top = document.querySelector('.stack > .pane .pane-sheet')?.scrollTop ?? -1;
      return Math.abs(top - expected) <= 2;
    }, offset);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('account views work on direct load, reload, Back/Forward and a project subpath', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    reading: 'stacked',
    url: `${config.projectPath}/?note=Breath&stackedNotes=Movement&view=settings`,
  });
  try {
    const body = await waitForAccountView(page, 'settings');
    await body.locator('#demo-appearance').waitFor();
    // The reading parameters survived, under the prefix, and no note pane was built.
    assert.match(page.url(), /\/vitruvian\/\?note=Breath&stackedNotes=Movement&view=settings$/);
    assert.equal(await stack(page).isVisible(), false);
    assert.equal(await paneCount(page), 0, 'a direct account load does not build the reading stack');

    await page.reload();
    await waitForAccountView(page, 'settings');
    assert.match(page.url(), /view=settings$/);

    // Back/Forward describe the region that was on screen.
    await goToView(page, 'account');
    await page.locator('#account-content .demo-signin').waitFor();
    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'settings');
    await waitForAccountView(page, 'settings');
    await page.goForward();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'account');
    await waitForAccountView(page, 'account');

    // Return to notes, then Back comes back to the region.
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await waitForNote(page, 'Movement');
    assert.equal(await paneCount(page), 2, 'the reading stack is built on return');
    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('view') === 'account');
    await waitForAccountView(page, 'account');
    assert.equal(await page.locator('.stack > .pane').first().isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an account view works, and returning to the notes explains itself, when the notes index fails', { skip: !playwright }, async () => {
  // The account region never needs the notes index, so `?view=settings` must
  // open on its own; returning to the reader must then say the notes could not
  // be loaded rather than leaving a blank stack.
  const context = await browser.newContext({ viewport: config.viewport, baseURL: baseUrlFor() });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.route('**/notes.json', (route) => route.abort());
  try {
    await page.goto('/?view=settings');
    await page.locator('#account-content h1').waitFor();
    assert.equal((await page.locator('#account-content h1').textContent()).trim(), 'Settings');

    await page.locator('#account-back').click();
    await page.waitForFunction(() => !document.querySelector('#stack').hidden);
    assert.equal(await page.locator('#stack > .stack-message').count(), 1);
    assert.match(await page.locator('#stack').innerText(), /could not be loaded/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an incomplete Supabase config explains itself in the account region and leaves the notes usable', { skip: !playwright }, async () => {
  const context = await browser.newContext({ viewport: config.viewport, baseURL: baseUrlFor() });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  let configRequests = 0;
  // The runtime config is a real fetch, not the static notes adapter. A bad
  // config must not silently fall back to local storage, and must not call out.
  await page.route('**/supabase-config.json', (route) => {
    configRequests += 1;
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ mode: 'supabase', url: '', publishableKey: '' }),
    });
  });
  try {
    await page.goto('/');
    await waitForNote(page);
    assert.equal(configRequests, 1);

    await page.click('#login-link');
    await page.locator('#account-content h1').waitFor();
    assert.equal((await page.locator('#account-content h1').textContent()).trim(), 'Account unavailable');
    assert.match(await page.locator('#account-content').innerText(), /incomplete/i);
    assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a legacy demo pane URL is migrated to the full-page region, keeping the real notes', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    reading: 'stacked',
    url: '/?note=Breath&stackedNotes=demo%3Aaccount&stackedNotes=Movement',
  });
  try {
    const body = await waitForAccountView(page, 'account');
    await body.locator('.demo-signin').waitFor();
    // The reserved id is gone from the URL; the real notes stay, in order.
    assert.equal(await currentView(page), 'account');
    assert.doesNotMatch(page.url(), /demo/);
    assert.match(page.url(), /note=Breath&stackedNotes=Movement&view=account/);

    // Return to notes gives the reading stack the migration retained.
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await waitForNote(page, 'Movement');
    assert.equal(await paneCount(page), 2);
    assert.match(page.url(), /note=Breath&stackedNotes=Movement/);

    // The reserved ids cannot be opened as panes any more, even by hand.
    await page.goto('/?note=demo%3Aadmin');
    await waitForAccountView(page, 'admin');
    assert.equal(await paneCount(page), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Random and Search leave the account region and open notes', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    initScript: () => localStorage.setItem('vitruvian.random', 'on'),
  });
  try {
    await waitForNote(page);
    await goToView(page, 'settings');
    assert.equal(await stack(page).isVisible(), false);

    // Random works from an account view and comes back to the reader.
    await page.click('#random-button');
    await page.waitForFunction(() => !document.querySelector('#stack').hidden);
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await page.waitForFunction(() => document.querySelectorAll('.stack > .pane').length === 1);
    await waitForNote(page);

    // Search works from an account view too.
    await goToView(page, 'account');
    await page.locator('#search-input').fill('Money check-in');
    await page.locator('.search-result').filter({ hasText: 'Money check-in' }).first().click();
    await page.waitForFunction(() => !document.querySelector('#stack').hidden);
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await page.waitForFunction(() =>
      document.querySelector('.stack > .pane:last-child')?.dataset.noteId === 'Money check-in');
    await waitForNote(page, 'Money check-in');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('only the exposed region is focusable, and a view change moves focus to its heading', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ reading: 'stacked' });
  try {
    await waitForNote(page);
    // Two panes, so a pane-close control exists to test with.
    await lastPane(page).locator('a[data-note-id="Physical wellness"]').first().click();
    await page.locator('.stack > .pane').nth(1).waitFor();

    // In the reader, nothing in the account region is reachable or focusable.
    assert.equal(await accountRegion(page).isVisible(), false);
    assert.equal(await page.locator('#account-settings-link').isVisible(), false);
    assert.equal(await page.locator('#account-back').isVisible(), false);
    assert.equal(await page.locator('#account-content').isVisible(), false);

    // Opening a view moves focus to its heading.
    await page.click('#login-link');
    await page.waitForFunction(() =>
      document.activeElement?.tagName === 'H1' && document.activeElement.textContent.trim() === 'Me');

    // In the account region the reader's own controls are not focusable.
    assert.equal(await stack(page).isVisible(), false);
    assert.equal(await page.locator('.pane-close').first().isVisible(), false);
    assert.equal(await lastPane(page).isVisible(), false);

    await page.locator('#account [data-account-view="settings"]').click();
    await page.waitForFunction(() =>
      document.activeElement?.tagName === 'H1' && document.activeElement.textContent.trim() === 'Settings');

    // Returning to the notes focuses the reader's own pane again.
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !document.querySelector('#stack').hidden);
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.pane'))), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('appearance presets apply immediately, survive reload and stay light under an OS dark preference', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ colorScheme: 'dark' });
  try {
    await waitForNote(page);
    // The OS asks for dark; the reader is light anyway.
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), true);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.appearance), 'clear');
    const clearBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(clearBg, 'rgb(245, 246, 248)');

    const body = await goToView(page, 'settings');
    const select = body.locator('#demo-appearance');
    await select.waitFor();

    // A theme is a separate stylesheet, so the attribute can be set before the
    // file has loaded. Wait for the colour it produces, not the attribute.
    const waitForBackground = (expected) => page.waitForFunction(
      (value) => getComputedStyle(document.body).backgroundColor === value, expected);

    // A preset applies immediately, to the whole page.
    await select.selectOption('paper');
    await waitForBackground('rgb(246, 241, 232)');
    const paperBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(paperBg, clearBg);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');

    // The choice survives a reload, and the reader stays light.
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.appearance === 'paper');
    await waitForBackground(paperBg);

    await goToView(page, 'settings');
    await page.locator('#demo-appearance').selectOption('lilac');
    await waitForBackground('rgb(246, 245, 250)');

    // Back to the default.
    await page.locator('#demo-appearance').selectOption('clear');
    await waitForBackground(clearBg);

    // Every preset keeps the layout identical: only colour tokens change.
    const widths = [];
    for (const preset of ['clear', 'paper', 'lilac']) {
      await page.locator('#demo-appearance').selectOption(preset);
      await page.waitForFunction((expected) => document.documentElement.dataset.appearance === expected, preset);
      widths.push(await page.evaluate(() => {
        const heading = document.querySelector('#account-content h1');
        const nav = document.querySelector('.account-nav');
        return [heading.getBoundingClientRect().width, nav.getBoundingClientRect().height];
      }));
    }
    assert.deepEqual(widths[1], widths[0]);
    assert.deepEqual(widths[2], widths[0]);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a slow account render cannot overwrite a newer view', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Breath' });
  try {
    await waitForNote(page, 'Breath');
    const body = await signInFromAccount(page, 'race@example.com');
    await page.locator('#account-back').click();
    await waitForNote(page, 'Breath');
    const saved = await logActivity(page, { reflection: 'Private row must disappear during the next load.' });
    await saved.waitFor({ state: 'detached' });
    await goToView(page);
    await body.locator('.demo-row').waitFor();
    assert.match(await body.textContent(), /Private row must disappear/);

    // Hold the first submissions read of the account view open, so one render is
    // still in flight when a newer one has already committed.
    await page.evaluate(() => {
      const patch = (prototype) => {
        const original = prototype.getAll;
        let delayed = false;
        prototype.getAll = function patchedGetAll(...args) {
          const real = original.apply(this, args);
          const storeName = this.objectStore ? this.objectStore.name : this.name;
          if (delayed || storeName !== 'submissions') return real;
          delayed = true;
          window.__delayedRead = true;
          const fake = {};
          real.onsuccess = () => {
            setTimeout(() => {
              fake.result = real.result;
              fake.onsuccess?.({ target: fake });
            }, 1_200);
          };
          real.onerror = () => {
            fake.error = real.error;
            fake.onerror?.({ target: fake });
          };
          return fake;
        };
      };
      patch(IDBObjectStore.prototype);
      patch(IDBIndex.prototype);
    });

    // A slow render of the account view starts, then Settings replaces it.
    await page.locator('#account [data-account-view="settings"]').click();
    await waitForAccountView(page, 'settings');
    await page.locator('#account [data-account-view="account"]').click();
    await assertUserSkeleton(page);
    await page.waitForFunction(() => window.__delayedRead === true);
    await page.locator('#account [data-account-view="settings"]').click();
    await waitForAccountView(page, 'settings');

    // The delayed account render resolves now; it must not replace the newer view.
    await page.waitForTimeout(1_600);
    assert.equal((await page.locator('#account-content h1.demo-title').textContent()).trim(), 'Settings');
    assert.equal(await currentView(page), 'settings');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an admin review reaches the participant’s pinned portfolio and history', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Money check-in' });
  try {
    await waitForNote(page, 'Money check-in');
    // The participant logs and pins a submission.
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'reviewed@example.com');
    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    await dialog.locator('textarea').fill('Wrote three lines at the end of the day.');
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.waitFor({ state: 'detached' });

    await page.locator('a.activity-log-link').click();
    let body = await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'financial', format: 'writing' });
    assert.deepEqual(await body.locator('#activity-history .activity-tag').allTextContents(), ['Financial', 'Writing']);
    await body.locator('.demo-row').waitFor();
    await body.getByRole('button', { name: /^Pin the/ }).click();
    await body.locator('.demo-gallery-card').waitFor();
    assert.match(await body.locator('.demo-gallery-card .demo-status').textContent(), /Pending/);
    await assertCollection(page, 1, { subject: 'financial', format: 'writing' });

    // The demo admin verifies it.
    await body.getByRole('button', { name: 'Sign out' }).click();
    await body.locator('.demo-signin').waitFor();
    await completeSignIn(body, 'admin@vitruvian.demo');
    await body.locator('.demo-facts').waitFor();
    await page.locator('#account [data-account-view="admin"]').click();
    const admin = await waitForAccountView(page, 'admin');
    const submissions = admin.locator('.demo-section').nth(1);
    const row = submissions.locator('.demo-row').filter({ hasText: 'reviewed@example.com' }).first();
    await row.locator('.demo-status').filter({ hasText: 'Pending' }).waitFor();
    await row.locator('select').selectOption('verified');
    await row.getByRole('button', { name: 'Save review' }).click();
    await row.locator('.demo-status').filter({ hasText: 'Verified' }).waitFor();

    // Back to User info, sign out, and sign back in as the participant.
    await page.locator('#account [data-account-view="account"]').click();
    body = await waitForAccountView(page, 'account');
    await body.getByRole('button', { name: 'Sign out' }).click();
    await body.locator('.demo-signin').waitFor();
    await completeSignIn(body, 'reviewed@example.com');

    // The pinned card and the history row agree with the review.
    await body.locator('.demo-gallery-card').waitFor();
    assert.match(await body.locator('.demo-gallery-card .demo-status').textContent(), /Verified/);
    assert.equal((await body.locator('.demo-row .demo-status').first().textContent()).trim(), 'Verified');
    await assertCollection(page, 1, { subject: 'financial', format: 'writing' });
    assert.deepEqual(await body.locator('#activity-history .activity-tag').allTextContents(), ['Financial', 'Writing']);
    await page.reload();
    await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'financial', format: 'writing' });
    assert.equal(await body.locator('#activity-history .demo-row').count(), 1);
    assert.equal(await body.locator('.demo-gallery-card').count(), 1);
    assert.equal(await body.locator('#activity-history .demo-status').textContent(), 'Verified');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('clearing local data discards pending reading time and leaves no orphan statistics', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Breath' });
  try {
    await waitForNote(page, 'Breath');
    const body = await signInFromAccount(page, 'orphan@example.com');

    // Read a real note for a few seconds: below the 20s flush threshold.
    await page.click('#app-title');
    await waitForNote(page);
    await page.waitForTimeout(3_000);

    // Clear everything, including that unflushed stretch.
    await goToView(page, 'account');
    await body.getByRole('button', { name: 'Clear local demo data' }).click();
    await page.locator('dialog.demo-dialog-confirm').getByRole('button', { name: 'Clear local data' }).click();
    await page.locator('dialog.demo-dialog-confirm').waitFor({ state: 'detached' });
    await page.waitForTimeout(600);

    const { accounts, stats } = await readDemoData(page);

    assert.equal(accounts.some((account) => account.email === 'orphan@example.com'), false);
    const accountIds = new Set(accounts.map((account) => account.id));
    assert.ok(stats.every((record) => accountIds.has(record.accountId)),
      'no statistics row may outlive the account it belongs to');
    assert.ok(stats.every((record) => record.synthetic === true));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a reflection and its file survive a reload together', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Movement' });
  try {
    await waitForNote(page, 'Movement');
    await page.locator('button.demo-log-activity').click();
    await page.locator('dialog.demo-dialog-signin').waitFor();
    await completeSignIn(page.locator('dialog.demo-dialog-signin'), 'reload@example.com');
    const dialog = page.locator('dialog.demo-dialog-activity');
    await dialog.waitFor();
    await dialog.locator('textarea').fill('Walked at lunch and wrote it down.');
    await dialog.locator('input[type="file"]').setInputFiles([
      { name: 'walk.png', mimeType: 'image/png', buffer: TINY_PNG },
    ]);
    await dialog.getByRole('button', { name: 'Save as pending' }).click();
    await dialog.waitFor({ state: 'detached' });

    await page.reload();
    const body = await goToView(page, 'account');
    await body.locator('.demo-row').waitFor();
    assert.match(await body.textContent(), /Walked at lunch and wrote it down\./);
    await body.locator('.demo-evidence-image').waitFor();
    assert.equal(await body.locator('.demo-evidence-image').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the activity control never appears in a preview or in the Markdown', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Activities' });
  try {
    await waitForNote(page, 'Activities');
    assert.equal(await page.locator('button.demo-log-activity').count(), 0);

    // Hovering the link to an activity note previews the note, not the control.
    const link = lastPane(page).locator('a[data-note-id="Breath"]').first();
    await link.hover();
    await page.locator('#preview:not([hidden])').waitFor();
    await page.locator('#preview-content .note-content, #preview-content').first().waitFor();
    assert.equal(await page.locator('#preview button.demo-log-activity').count(), 0);
    assert.equal(await page.locator('#preview').getAttribute('aria-hidden'), 'true');

    // An embedded activity previews its static prompt, never a field or a form.
    await lastPane(page).locator('a[data-note-id="Orientation"]').first().hover();
    await page.waitForFunction(() =>
      /what led you to open this guide/.test(document.querySelector('#preview-content')?.textContent ?? ''));
    assert.equal(await page.locator('#preview .inline-activity').count(), 1);
    assert.match(await page.locator('#preview .inline-activity-prompt').textContent(), /what led you to open this guide/);
    assert.equal(await page.locator('#preview .inline-activity-form').count(), 0);
    assert.equal(await page.locator('#preview textarea, #preview .inline-activity-save, #preview .inline-activity-login').count(), 0);

    // And the published source of the notes has no trace of either control.
    const notes = JSON.parse(await readFile(join(repoRoot, 'dist', 'notes.json'), 'utf8'));
    assert.doesNotMatch(notes.notes.Breath.html, /log-activity|Log activity/);
    assert.equal(notes.notes.Breath.activity, true);
    assert.match(notes.notes.Orientation.html, /class="inline-activity"/);
    assert.doesNotMatch(notes.notes.Orientation.html, /<form|<textarea|<button|log-activity/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

/* ------------------------------------------------------- chart embeds --- */

test('a chart card loads its chart with the note, and a hover preview does not', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=World%20data' });
  try {
    await waitForNote(page, 'World data');
    const pane = lastPane(page);
    const cards = pane.locator('figure.chart-embed');
    assert.equal(await cards.count(), 6);
    assert.equal(await pane.locator('[data-chart-unsupported]').count(), 0);
    // Every card carries its own frame: no button, no placeholder.
    assert.equal(await pane.locator('.chart-embed iframe').count(), 6);
    assert.equal(await pane.locator('.chart-embed button').count(), 0);
    assert.equal(await pane.locator('.chart-embed-body:empty').count(), 0);

    const first = cards.first();
    assert.equal(await first.locator('.chart-embed-title').textContent(), 'How many people live in the world');
    assert.match(await first.locator('.chart-embed-text').textContent(), /United Nations estimates the population/);
    const frame = first.locator('iframe.chart-embed-frame');
    assert.equal(await frame.getAttribute('title'), 'How many people live in the world');
    assert.equal(await frame.getAttribute('referrerpolicy'), 'no-referrer');
    assert.equal(await frame.getAttribute('loading'), 'lazy');
    assert.match(await frame.getAttribute('sandbox'), /allow-scripts/);
    assert.match(await frame.getAttribute('src'), /^https:\/\/ourworldindata\.org\/grapher\/population-and-demography\?tab=map&/);
    const source = first.locator('.chart-embed-source a');
    assert.equal(await source.textContent(), 'Our World in Data↗ (external site, opens in a new tab)');
    assert.equal(await source.getAttribute('data-link-destination'), 'external');
    assert.equal(await source.locator('.link-external-mark[aria-hidden="true"]').count(), 1);
    assert.equal(await source.getAttribute('target'), '_blank');
    assert.deepEqual(new Set((await source.getAttribute('rel')).split(/\s+/)), new Set(['noreferrer', 'noopener']));
    assert.match(await source.getAttribute('href'), /^https:\/\/ourworldindata\.org\/grapher\/population-and-demography\?tab=map&/);

    // Opening the note is what asks for the charts. Each frame defers its own
    // request until it is near the view, as Our World in Data's embed snippet
    // does, so every card has asked for its chart by the time it is reached.
    const requests = [];
    const chartRequested = async (expected) => {
      for (let attempt = 0; attempt < 40 && requests.length < expected; attempt += 1) {
        await page.waitForTimeout(100);
      }
      assert.ok(requests.length >= expected, `expected ${expected} chart requests, saw ${requests.length}`);
    };
    page.on('request', (request) => {
      if (request.url().includes('ourworldindata.org')) requests.push(request.url());
    });
    await page.route((url) => url.hostname.endsWith('ourworldindata.org'), (route) => route.abort());
    await page.reload();
    await waitForNote(page, 'World data');
    await page.waitForFunction(() => document.querySelectorAll('.chart-embed iframe').length === 6);
    await chartRequested(1);
    for (let index = 0; index < 6; index += 1) {
      await cards.nth(index).scrollIntoViewIfNeeded();
      await chartRequested(index + 1);
    }
    assert.equal(requests.length, 6, 'each card asks for exactly its own chart');
    assert.ok(requests.every((url) => url.startsWith('https://ourworldindata.org/grapher/')), requests.join(' '));

    // A card cannot be mounted twice, and a source that is not an allowed
    // grapher link is refused in the browser as well as at build time.
    const guard = await page.evaluate(async () => {
      const { loadChartEmbed, mountChartEmbeds, chartEmbedTarget } = await import('./chart-embed.js');
      const figure = document.querySelector('figure.chart-embed[data-chart-loaded="true"]');
      const mountedAgain = loadChartEmbed(figure);
      const frames = figure.querySelectorAll('iframe').length;
      const copy = figure.cloneNode(true);
      copy.querySelector('iframe')?.remove();
      delete copy.dataset.chartLoaded;
      copy.dataset.chartSrc = 'https://example.com/grapher/not-ours';
      document.body.append(copy);
      const tampered = loadChartEmbed(copy);
      const tamperedFrames = copy.querySelectorAll('iframe').length;
      mountChartEmbeds(copy);
      const mountedByWalk = copy.querySelectorAll('iframe').length;
      copy.remove();
      return {
        mountedAgain,
        frames,
        tampered,
        tamperedFrames,
        mountedByWalk,
        rejectsPort: chartEmbedTarget('https://ourworldindata.org:8443/grapher/life-expectancy') === null,
        rejectsSuffix: chartEmbedTarget('https://ourworldindata.org.evil.example/grapher/life-expectancy') === null,
        rejectsArchiveWithoutTimestamp: chartEmbedTarget('https://archive.ourworldindata.org/grapher/life-expectancy.html') === null,
        accepts: chartEmbedTarget('https://ourworldindata.org/grapher/life-expectancy')?.hostname ?? null,
      };
    });
    assert.deepEqual(guard, {
      mountedAgain: false,
      frames: 1,
      tampered: false,
      tamperedFrames: 0,
      mountedByWalk: 0,
      rejectsPort: true,
      rejectsSuffix: true,
      rejectsArchiveWithoutTimestamp: true,
      accepts: 'ourworldindata.org',
    });

    // A hover preview shows the card's words and mounts nothing, so it fetches
    // nothing. The reader dismisses a preview on any scroll, including its own
    // post-render restoration, so ask again until the card is really on screen.
    await page.goto('/?note=Base%20Note');
    await waitForNote(page, 'Vitruvian');
    const preview = page.locator('#preview');
    const link = lastPane(page).locator('a[data-note-id="World data"]').first();
    for (let attempt = 0; attempt < 10 && !(await preview.isVisible()); attempt += 1) {
      await page.mouse.move(4, 4);
      await link.hover();
      await page.waitForTimeout(200);
    }
    await preview.waitFor();
    await page.waitForFunction(() => /World data/.test(document.querySelector('#preview-content')?.textContent ?? ''));
    assert.equal(await page.locator('#preview .chart-embed').count(), 6, 'the preview shows every card in the note');
    assert.equal(await page.locator('#preview .chart-embed iframe').count(), 0, 'a preview mounts no chart');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a chart card and its frame fit a phone', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=World%20data', viewport: config.mobileViewport });
  try {
    await waitForNote(page, 'World data');
    const card = lastPane(page).locator('figure.chart-embed').first();
    const cardBox = await card.boundingBox();
    assert.ok(cardBox.x >= 0 && cardBox.x + cardBox.width <= config.mobileViewport.width + 0.5);
    assert.equal(await card.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    const frame = card.locator('iframe.chart-embed-frame');
    await frame.waitFor();
    const frameBox = await frame.boundingBox();
    assert.ok(frameBox.x >= 0 && frameBox.x + frameBox.width <= config.mobileViewport.width + 0.5);
    assert.ok(frameBox.height >= 300, `the chart gets real height, got ${frameBox.height}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

/* ------------------------------------------------------ inline activities --- */

/** The one inline activity the vault currently embeds, in the newest pane. */
const inlineActivity = (page) => lastPane(page).locator('.inline-activity');

/** Wait for the reader to hydrate the embedded activity's form. */
async function waitForInlineForm(page) {
  const block = inlineActivity(page);
  await block.locator('.inline-activity-form').waitFor();
  return block;
}

/* ------------------------------------------- mocked-store session races --- */

/**
 * Mount an isolated copy of the demo UI over a deterministic fake store.
 *
 * The session/merge races below are hard to time through the real reader and a
 * real database, so the harness appends its own `article` with a single
 * embedded activity to the home page and leaves the real app untouched. Every
 * store call that needs to be held open is exposed as a gate on
 * `window.__mock.gates`, so a test can block it and release it without sleeping.
 * `window.__mount()` rebuilds the UI over the same `window.__mock` state, which
 * simulates a reload: the stored rows and the claimed localStorage entries
 * persist while the UI does not.
 *
 * These are mocked-store tests. The local demo workflows around them keep
 * exercising the real IndexedDB store and never use this harness.
 */
async function mountMockedInline(page, { session = null, rows = [], guests = [] } = {}) {
  await page.evaluate(async ({ session, rows }) => {
    const { createDemoUi } = await import(new URL('./demo-ui.js', location.href).href);

    const deferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };

    const state = {
      session,
      rows: rows.map((row) => ({ evidence: [], ...row })),
      creates: [],
      listCalls: 0,
      readSessionCalls: 0,
      changeCount: 0,
      gates: {},
    };
    window.__mock = state;
    window.__setGate = (name) => { state.gates[name] = deferred(); };
    window.__releaseGate = (name, value) => {
      const gate = state.gates[name];
      delete state.gates[name];
      gate.resolve(value);
    };

    window.__mount = () => {
      document.querySelector('[data-test-inline]')?.remove();
      const article = document.createElement('article');
      article.className = 'note-content';
      article.dataset.testInline = '';
      article.innerHTML = '<section class="inline-activity" '
        + 'data-activity-title="What brought you here?" data-activity-id="what-brought-you-here">'
        + '<h2 class="inline-activity-title" id="what-brought-you-here">What brought you here?</h2>'
        + '<div class="inline-activity-prompt">Why did you open this guide?</div></section>';
      document.body.append(article);

      const store = {
        remote: false,
        disclosure: 'Deterministic test store.',
        async open() {},
        async seedIfNeeded() { return { seeded: false }; },
        async readSession() {
          state.readSessionCalls += 1;
          return state.gates.readSession ? state.gates.readSession.promise : state.session;
        },
        async writeSession(accountId) { state.session = accountId ? state.session : null; },
        async listSubmissions({ accountId } = {}) {
          state.listCalls += 1;
          if (state.gates.listSubmissions) return state.gates.listSubmissions.promise;
          return state.rows.filter((row) => !accountId || row.accountId === accountId);
        },
        async createSubmission(input) {
          state.creates.push({ ...input });
          if (state.gates.createSubmission) await state.gates.createSubmission.promise;
          const submission = {
            id: `mock-submission-${state.rows.length + 1}`,
            status: 'pending',
            pinned: false,
            createdAt: '2026-11-22T10:00:00.000Z',
            evidence: [],
            ...input,
          };
          state.rows.push(submission);
          return { submission, evidence: [] };
        },
        async listEvidence() { return []; },
        async listReviewEvents() { return []; },
        async getStats(accountId) { return { accountId, pages: {}, activeMs: 0 }; },
        async listAccounts() { return []; },
        async listStats() { return []; },
        async resetAll() { state.rows = []; },
        async signIn(email) { return { account: { id: `account-${email}`, email }, created: true }; },
        async sendCode() { return { sent: false }; },
        async reviewSubmission() {},
        async setPin() {},
      };

      const ui = createDemoUi({ store });
      ui.onChange(() => { state.changeCount += 1; });
      ui.decorateArticle(article, { id: 'Orientation', title: 'Orientation' });
      window.__ui = ui;
      window.__article = article;
      return true;
    };
  }, { session, rows });

  await page.evaluate((entries) => {
    localStorage.setItem('vitruvian.guest-activities', JSON.stringify(entries));
  }, guests);
  await page.evaluate(() => window.__mount());
}

for (const prefix of ['/', `${config.projectPath.replace(/\/$/, '')}/`]) {
  test(`inline save links to history and returns the exact reading place under ${prefix}`, { skip: !playwright }, async () => {
    const { context, page, errors } = await openPage({
      reading: 'stacked', reducedMotion: 'reduce', viewport: { width: 900, height: 360 },
      url: `${prefix}?note=Breath&stackedNotes=Orientation#what-brought-you-here`,
    });
    try {
      await waitForNote(page, 'Orientation');
      const block = await waitForInlineForm(page);
      await block.locator('textarea').fill('Synthetic opening reflection.');
      await block.getByRole('button', { name: 'Save response' }).click();
      const link = block.locator('a.activity-log-link');
      await link.waitFor();
      assert.equal(await link.textContent(), 'View activity log');
      assert.equal(await link.getAttribute('data-account-view'), 'account');
      assert.equal(await link.getAttribute('data-account-section'), 'activity-history');
      const readingUrl = page.url();
      const destination = new URL(await link.getAttribute('href'), readingUrl);
      const reading = new URL(readingUrl);
      assert.equal(destination.pathname, reading.pathname);
      assert.equal(destination.hash, reading.hash);
      assert.equal(destination.searchParams.get('note'), 'Breath');
      assert.deepEqual(destination.searchParams.getAll('stackedNotes'), ['Orientation']);
      assert.equal(destination.searchParams.get('view'), 'account');
      assert.equal(destination.searchParams.get('section'), 'activity-history');
      // Clicking an offscreen link scrolls the sheet before navigation captures
      // it, so measure the reading place with the actual link already in view.
      await link.scrollIntoViewIfNeeded();
      const sheet = lastPane(page).locator('.pane-sheet');
      const scroll = await sheet.evaluate(async (node) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return node.scrollTop;
      });
      assert.ok(scroll > 0, 'fragment opens a scrolled reading position');
      await link.click();
      await waitForAccountView(page);
      await assertCollection(page, 1, { subject: 'general', format: 'reflection' });
      assert.deepEqual(await accountBody(page).locator('#activity-history .activity-tag').allTextContents(), ['General', 'Reflection']);
      assert.match(await accountBody(page).locator('#activity-history').textContent(), /Synthetic opening reflection\./);
      await page.waitForFunction(() => document.activeElement === document.querySelector('#activity-history h2'));
      const heading = await accountBody(page).locator('#activity-history h2').boundingBox();
      const region = await accountRegion(page).boundingBox();
      assert.ok(heading.y >= region.y && heading.y < region.y + region.height, 'history is scrolled into view');
      const logUrl = page.url();
      await page.goBack();
      await page.waitForURL(readingUrl);
      await waitForNote(page, 'Orientation');
      const backScroll = await sheet.evaluate(async (node) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return node.scrollTop;
      });
      await page.goForward();
      await waitForAccountView(page);
      assert.equal(page.url(), logUrl);
      await page.locator('#account-back').click();
      await page.waitForURL(readingUrl);
      await waitForNote(page, 'Orientation');
      const returnedScroll = await sheet.evaluate(async (node) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return node.scrollTop;
      });
      await page.goBack();
      await waitForAccountView(page);
      assert.equal(page.url(), logUrl);
      await assertCollection(page, 1);
      await page.reload();
      await waitForAccountView(page);
      assert.equal(page.url(), logUrl);
      await assertCollection(page, 1);
      // Ordinary href navigation in a new tab, not the app's click handler.
      const direct = await context.newPage();
      await direct.goto(destination.href);
      await waitForAccountView(direct);
      await assertCollection(direct, 1);
      await direct.reload();
      await waitForAccountView(direct);
      await direct.locator('#account-back').click();
      await direct.waitForURL(readingUrl);
      await waitForNote(direct, 'Orientation');
      assert.equal(await accountRegion(direct).isVisible(), false);
      await direct.close();
      assert.deepEqual(errors, []);
      assert.deepEqual({ returnScroll: returnedScroll, backScroll }, { returnScroll: scroll, backScroll: scroll },
        'Return and Back must preserve the reader scroll, not re-anchor the retained hash');
    } finally { await context.close(); }
  });
}

test('User outline paints while runtime config is pending and a stale load cannot replace Settings', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    let requested = false;
    await page.route('**/supabase-config.json', async (route) => {
      requested = true;
      await gate;
      await route.fulfill({ json: { mode: 'local' } });
    });
    await page.goto('/?note=Orientation&view=account', { waitUntil: 'domcontentloaded' });
    await assertUserSkeleton(page);
    assert.equal(requested, true);
    await page.locator('#account [data-account-view="settings"]').click();
    release();
    await waitForAccountView(page, 'settings');
    await page.locator('#account-content #demo-appearance').waitFor();
    assert.equal(await accountBody(page).locator('.demo-row, .activity-collection').count(), 0);
    await page.locator('#account [data-account-view="account"]').click();
    await waitForAccountView(page);
    await assertCollection(page, 0);
    assert.deepEqual(errors, []);
  } finally { release(); await context.close(); }
});

test('User outline waits for database init but Settings does not', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    url: '/?note=Orientation&view=account',
    initScript: () => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (...args) {
        const request = open.apply(this, args);
        request.addEventListener('success', (event) => {
          event.stopImmediatePropagation();
          window.__releaseDatabase = () => request.onsuccess?.call(request, event);
        }, { once: true });
        return request;
      };
    },
  });
  try {
    await assertUserSkeleton(page);
    await page.waitForFunction(() => typeof window.__releaseDatabase === 'function');
    await page.locator('#account [data-account-view="settings"]').click();
    await waitForAccountView(page, 'settings');
    await page.locator('#account-content #demo-appearance').selectOption('dark');
    assert.equal(await page.locator('html').getAttribute('data-appearance'), 'dark');
    await page.evaluate(() => window.__releaseDatabase());
    await page.locator('#account [data-account-view="account"]').click();
    await waitForAccountView(page);
    await assertCollection(page, 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('public portfolio and scholarship are genuinely disabled for guests and signed-in readers', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    const requests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!['127.0.0.1', 'localhost'].includes(url.hostname) || /public|share|scholar|portfolio|apply/i.test(url.pathname)) requests.push(request.url());
    });
    for (const signedIn of [false, true]) {
      if (signedIn) await signInFromAccount(page, 'disabled-actions@example.com');
      else await goToView(page);
      const scholarship = accountBody(page).locator('[data-account-section="scholarship"]');
      assert.equal(await scholarship.locator('h2').textContent(), 'Vitruvian scholarship');
      assert.equal(await scholarship.getByRole('button', { name: 'Learn more' }).isDisabled(), true);
      assert.equal(await scholarship.getByRole('button', { name: 'Learn more' }).getAttribute('aria-disabled'), 'true');
      assert.match(await scholarship.textContent(), /Coming soon/);
      assert.equal(await scholarship.locator('a, button:enabled, input, form').count(), 0);
      // Native DOM activation of a disabled button must not run an action.
      await scholarship.locator('button').evaluate((node) => node.click());
      await goToView(page, 'settings');
      const portfolio = accountBody(page).locator('[data-account-section="portfolio"]');
      assert.match(await portfolio.textContent(), /Public portfolio.*Private.*Make public.*Coming soon/s);
      assert.equal(await portfolio.getByRole('button', { name: 'Make public' }).isDisabled(), true);
      assert.equal(await portfolio.getByRole('button', { name: 'Make public' }).getAttribute('aria-disabled'), 'true');
      assert.equal(await portfolio.locator('a, button:enabled, input, form').count(), 0);
      const url = page.url();
      await portfolio.locator('button').evaluate((node) => node.click());
      assert.equal(page.url(), url);
      assert.equal(context.pages().length, 1);
    }
    assert.deepEqual(requests, [], 'no sharing, application or external network actions');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('mobile dark collection caps at 160 pebbles with exact accessible counts and no idle animation', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    url: '/?note=Orientation&view=account', viewport: config.mobileViewport,
    reducedMotion: 'reduce', colorScheme: 'dark',
    initScript: () => {
      localStorage.setItem('vitruvian.appearance', 'dark');
      // Synthetic read fixture deliberately exceeds the normal guest write cap.
      localStorage.setItem('vitruvian.guest-activities', JSON.stringify(Array.from({ length: 173 }, (_, index) => ({
        id: `synthetic-${index}`, noteId: 'Movement', noteTitle: 'Synthetic movement',
        reflection: `Test reflection ${index}`, at: '2026-01-01T12:00:00.000Z',
      }))));
      const request = window.requestAnimationFrame.bind(window);
      window.__frameRequests = 0;
      window.requestAnimationFrame = (callback) => { window.__frameRequests += 1; return request(callback); };
    },
  });
  try {
    await waitForAccountView(page);
    const collection = await assertCollection(page, 173, { subject: 'physical', format: 'practice' });
    assert.equal(await page.locator('html').getAttribute('data-appearance'), 'dark');
    assert.equal(await collection.locator('.activity-collection-more').textContent(), '+13 more');
    assert.equal(await collection.locator('.activity-collection-svg').getAttribute('aria-hidden'), 'true');
    assert.equal(await collection.locator('.activity-collection-count').getAttribute('aria-hidden'), null);
    assert.equal(await accountBody(page).locator('#activity-history .demo-row').count(), 173);
    const text = await collection.ariaSnapshot();
    assert.match(text, /173 activities/);
    assert.match(text, /\+13 more/);
    assert.match(text, /Physical/);
    const bounds = await collection.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= config.mobileViewport.width);
    assert.equal(await collection.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await accountRegion(page).evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    const geometry = () => collection.locator('.activity-collection-svg path').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('d'), node.getAttribute('transform')]));
    const first = await geometry();
    assert.equal(first.length, 160);
    assert.ok(first.every(([path, transform]) => path.startsWith('M ') && /translate\(.+\) scale\(/.test(transform)));
    // Let all reader layout work settle, then observe an idle window. Counting
    // requested frames detects loops even if they keep writing the same geometry.
    await page.waitForTimeout(150);
    const frames = await page.evaluate(() => window.__frameRequests);
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => window.__frameRequests), frames);
    assert.deepEqual(await geometry(), first);

    // A remount may reuse the same visible prefix, but its overflow count must
    // come from the current records, not the cached pile.
    await page.evaluate(() => {
      const key = 'vitruvian.guest-activities';
      const entries = JSON.parse(localStorage.getItem(key));
      entries.push({ ...entries[0], id: 'zz-overflow-174', reflection: 'One more synthetic activity.' });
      localStorage.setItem(key, JSON.stringify(entries));
    });
    await goToView(page, 'settings');
    await goToView(page);
    await assertCollection(page, 174, { subject: 'physical', format: 'practice' });
    assert.equal(await collection.locator('.activity-collection-more').textContent(), '+14 more');
    assert.deepEqual(await geometry(), first, 'an offscreen addition does not rearrange the visible pile');

    await page.reload();
    await waitForAccountView(page);
    await assertCollection(page, 173);
    assert.deepEqual(await geometry(), first, 'reduced-motion settled geometry survives reload');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('an embedded activity answers in place: validation, guest save, reload and upsert', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    const block = await waitForInlineForm(page);

    // One section, with the static prompt, and none of the legacy dialog flow.
    assert.equal(await page.locator('.stack > .pane .inline-activity').count(), 1);
    assert.equal(await page.locator('button.demo-log-activity').count(), 0, 'no legacy log control');
    assert.equal(await page.locator('dialog.demo-dialog-activity').count(), 0, 'no dialog');
    assert.equal((await block.locator('h2.inline-activity-title').textContent()).trim(), 'What brought you here?');
    assert.equal(await block.locator('h2.inline-activity-title').getAttribute('id'), 'what-brought-you-here');
    assert.match(await block.locator('.inline-activity-prompt').textContent(), /what led you to open this guide/);
    assert.equal((await block.locator('label').textContent()).trim(), 'Your response');
    assert.equal(await block.locator('.inline-activity-login').isVisible(), false, 'no log-in nudge before a response exists');

    // Empty: refused next to the field, with the field marked invalid.
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.demo-error:visible').waitFor();
    assert.match(await block.locator('.demo-error:visible').textContent(), /Add a short reflection/);
    assert.equal(await block.locator('textarea').getAttribute('aria-invalid'), 'true');

    // A guest answer is stored in this browser, in place.
    await block.locator('textarea').fill('  I want to understand my money better.  ');
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    assert.equal(await block.locator('.inline-activity-login').isVisible(), true);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].reflection, 'I want to understand my money better.');
    assert.equal(stored[0].noteId, 'Orientation#what-brought-you-here');
    assert.equal(stored[0].noteTitle, 'What brought you here?');
    const firstId = stored[0].id;

    // Reload: the saved answer comes back, still exactly one entry.
    await page.reload();
    await waitForNote(page, 'Orientation');
    const reloaded = await waitForInlineForm(page);
    assert.equal(await reloaded.locator('textarea').inputValue(), 'I want to understand my money better.');
    assert.equal((await reloaded.locator('.inline-activity-status').textContent()).trim(), 'Saved on this device.');
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')))).length, 1);

    // Editing and saving again updates that entry instead of appending one.
    await reloaded.locator('textarea').fill('');
    assert.equal(await reloaded.locator('textarea').inputValue(), '', 'editing must not restore the old response');
    assert.equal((await reloaded.locator('.inline-activity-status').textContent()).trim(), 'Unsaved changes.');
    await reloaded.locator('textarea').fill('A different answer.');
    assert.equal((await reloaded.locator('.inline-activity-status').textContent()).trim(), 'Unsaved changes.');
    await reloaded.getByRole('button', { name: 'Save response' }).click();
    await page.waitForFunction(() => {
      const entries = JSON.parse(localStorage.getItem('vitruvian.guest-activities') ?? '[]');
      return entries.length === 1 && entries[0].reflection === 'A different answer.';
    });
    const updated = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(updated.length, 1, 'an edit must not duplicate the entry');
    assert.equal(updated[0].id, firstId, 'an edit keeps the stored id');
    assert.equal(await page.locator('.stack > .pane .inline-activity-form').count(), 1, 'one form, not two');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an embedded activity keeps its text when storage is blocked, and still saves without IndexedDB', { skip: !playwright }, async () => {
  // 1. localStorage refuses the guest key: the reader says so and keeps the text.
  const blocked = await openPage({
    url: '/?note=Orientation',
    initScript: () => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function patchedSetItem(key, value) {
        if (key === 'vitruvian.guest-activities') throw new DOMException('blocked', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    },
  });
  try {
    await waitForNote(blocked.page, 'Orientation');
    const block = await waitForInlineForm(blocked.page);
    await block.locator('textarea').fill('Keep this text.');
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.demo-error:visible').waitFor();
    assert.match(await block.locator('.demo-error:visible').textContent(), /would not store the response/);
    assert.equal(await block.locator('textarea').inputValue(), 'Keep this text.', 'refused storage must not lose the input');
    assert.equal(await blocked.page.evaluate(() => localStorage.getItem('vitruvian.guest-activities')), null);
    // The notes are unaffected.
    await blocked.page.click('#app-title');
    await waitForNote(blocked.page);
    assert.deepEqual(blocked.errors, []);
  } finally {
    await blocked.context.close();
  }

  // 2. No IndexedDB at all: the account store is unavailable, but a local
  //    response needs only localStorage and still works.
  const missing = await openPage({
    url: '/?note=Orientation',
    initScript: () => {
      Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    },
  });
  try {
    await waitForNote(missing.page, 'Orientation');
    const block = await waitForInlineForm(missing.page);
    await block.locator('textarea').fill('Saved without a database.');
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    const stored = await missing.page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].reflection, 'Saved without a database.');
    await block.locator('a.activity-log-link').click();
    await waitForAccountView(missing.page);
    await assertCollection(missing.page, 1, { subject: 'general', format: 'reflection' });
    assert.match(await accountBody(missing.page).locator('#activity-history').textContent(), /Saved without a database\./);
    assert.equal(await missing.page.evaluate(() => document.activeElement?.textContent), 'Activity history');
    await missing.page.reload();
    await waitForAccountView(missing.page);
    await assertCollection(missing.page, 1);
    assert.deepEqual(missing.errors, []);
  } finally {
    await missing.context.close();
  }
});

test('an embedded guest response merges into the account once, and resaving adds nothing', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    const block = await waitForInlineForm(page);
    await block.locator('textarea').fill('What brought me here is a question about money.');
    await block.getByRole('button', { name: 'Save response' }).click();
    await block.locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();

    // The inline control offers the sign-in that keeps it in a portfolio.
    await block.locator('.inline-activity-login').click();
    const dialog = page.locator('dialog.demo-dialog-signin');
    await dialog.waitFor();
    await completeSignIn(dialog, 'inline@example.com');
    await dialog.waitFor({ state: 'detached' });

    // The browser entry moved into the account, exactly once.
    await page.waitForFunction(() => localStorage.getItem('vitruvian.guest-activities') === '[]');
    const refreshed = await waitForInlineForm(page);
    assert.equal((await refreshed.locator('.inline-activity-save').textContent()).trim(), 'Save for review');
    assert.match(await refreshed.locator('.inline-activity-privacy').textContent(), /visible to reviewers/);
    await page.waitForFunction(() =>
      /Pending review/.test(document.querySelector('.inline-activity-status')?.textContent ?? ''));
    assert.equal((await submissionsFor(page, 'inline@example.com')).length, 1);

    // Re-saving the unchanged response must not create a second submission.
    await refreshed.locator('.inline-activity-save').click();
    await page.waitForFunction(() => {
      const save = document.querySelector('.inline-activity-save');
      const status = document.querySelector('.inline-activity-status');
      return Boolean(save) && !save.disabled && !/Saving/.test(status?.textContent ?? '');
    });
    assert.equal((await submissionsFor(page, 'inline@example.com')).length, 1, 'an unchanged resave must be idempotent');

    const body = await goToView(page, 'account');
    await body.locator('.demo-row').waitFor();
    assert.equal(await body.locator('.demo-row').count(), 1);
    assert.match(await body.textContent(), /What brought me here is a question about money\./);
    await assertCollection(page, 1, { subject: 'general', format: 'reflection' });
    assert.deepEqual(await body.locator('#activity-history .activity-tag').allTextContents(), ['General', 'Reflection']);
    await body.getByRole('button', { name: /^Pin the/ }).click();
    await body.locator('.demo-gallery-card').waitFor();
    await assertCollection(page, 1, { subject: 'general', format: 'reflection' });
    await page.reload();
    await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'general', format: 'reflection' });
    assert.equal(await body.locator('#activity-history .demo-row').count(), 1);
    assert.equal(await body.locator('.demo-gallery-card').count(), 1);
    assert.equal((await submissionsFor(page, 'inline@example.com')).length, 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a signed-in embedded save reaches User, states reviewer access, and clears on sign out', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    const body = await signInFromAccount(page, 'inline-signed@example.com');
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await waitForNote(page, 'Orientation');

    const block = await waitForInlineForm(page);
    assert.equal((await block.locator('.inline-activity-save').textContent()).trim(), 'Save for review');
    assert.match(await block.locator('.inline-activity-privacy').textContent(), /visible to reviewers/);
    assert.equal(await block.locator('.inline-activity-login').isVisible(), false);

    await block.locator('textarea').fill('Saved while signed in.');
    await block.locator('.inline-activity-save').click();
    await page.waitForFunction(() =>
      /Pending review/.test(document.querySelector('.inline-activity-status')?.textContent ?? ''));

    // The post-save link reaches the actual account history.
    await block.locator('a.activity-log-link').click();
    await waitForAccountView(page);
    await assertCollection(page, 1, { subject: 'general', format: 'reflection' });
    await body.locator('.demo-row').waitFor();
    assert.equal(await body.locator('.demo-row').count(), 1);
    assert.match(await body.locator('.demo-status').first().textContent(), /Pending/);
    assert.match(await body.textContent(), /Saved while signed in\./);

    // Signing out clears the account's words from the reader's field.
    await body.getByRole('button', { name: 'Sign out' }).click();
    await body.locator('.demo-signin').waitFor();
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await waitForNote(page, 'Orientation');
    await page.waitForFunction(() => document.querySelector('.inline-activity textarea')?.value === '');
    const after = await waitForInlineForm(page);
    assert.equal(await after.locator('textarea').inputValue(), '');
    assert.equal((await after.locator('.inline-activity-save').textContent()).trim(), 'Save response');
    assert.match(await after.locator('.inline-activity-privacy').textContent(), /only in this browser/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a delayed restored session refuses a browser-only save until the reader submits again', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    await mountMockedInline(page, {
      session: { id: 'account-a', email: 'a@example.com' },
      rows: [],
      guests: [],
    });
    const block = page.locator('[data-test-inline] .inline-activity');
    await block.locator('.inline-activity-form').waitFor();
    assert.equal((await block.locator('.inline-activity-save').textContent()).trim(), 'Save response');

    // Hold the initial session restore open, then submit while the control still
    // believes the reader is signed out.
    await page.evaluate(() => window.__setGate('readSession'));
    await block.locator('textarea').fill('A browser-only answer.');
    await block.locator('.inline-activity-save').click();
    await page.waitForFunction(() => window.__mock.readSessionCalls === 1);

    // The save is blocked on init and has written nothing yet.
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 0);
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 0);

    // The session restores now. The save must refuse, explain itself, and show
    // the account's privacy line, without writing to the account.
    await page.evaluate(() => window.__releaseGate('readSession', { id: 'account-a', email: 'a@example.com' }));
    await block.locator('.demo-error:visible').waitFor();
    assert.match(await block.locator('.demo-error:visible').textContent(), /sign-in changed/i);
    assert.equal((await block.locator('.inline-activity-save').textContent()).trim(), 'Save for review');
    assert.match(await block.locator('.inline-activity-privacy').textContent(), /visible to reviewers/);
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 0, 'a browser-only save makes no account write');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 0);
    assert.equal(await block.locator('textarea').inputValue(), 'A browser-only answer.',
      'the words are kept for the second submit');

    // An explicit second submit, now that the account is known, writes once.
    await block.locator('.inline-activity-save').click();
    await block.locator('.inline-activity-status').filter({ hasText: 'Pending review' }).waitFor();
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1);
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1);
    assert.equal(await page.evaluate(() => window.__mock.rows[0].reflection), 'A browser-only answer.');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a restored guest import racing an inline save still leaves one submission', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    await mountMockedInline(page, {
      session: { id: 'account-a', email: 'a@example.com' },
      rows: [],
      guests: [{
        id: 'guest-1',
        noteId: 'Orientation#what-brought-you-here',
        noteTitle: 'What brought you here?',
        reflection: 'Why I am here.',
        at: '2026-11-22T10:00:00.000Z',
      }],
    });
    const block = page.locator('[data-test-inline] .inline-activity');
    await block.locator('.inline-activity-form').waitFor();

    // Hold the restored import's first read open, then let the reader save the
    // same words while the import is still in flight.
    await page.evaluate(() => window.__setGate('listSubmissions'));
    await page.evaluate(() => { window.__initPromise = window.__ui.init(); });
    await page.waitForFunction(() => window.__mock.listCalls === 1);
    await block.locator('textarea').fill('Why I am here.');
    await block.locator('.inline-activity-save').click();
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 0, 'the save waits for the import');

    // Release the import: it writes the row, and the racing save settles on it.
    await page.evaluate(() => window.__releaseGate('listSubmissions', []));
    await block.locator('.inline-activity-status').filter({ hasText: 'Pending review' }).waitFor();
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1, 'the race creates one row, not two');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')).length), 0,
      'the imported entry left the browser');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a failed local cleanup retries without duplicating and never imports into another account', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    // The account write succeeds; the follow-up localStorage cleanup is refused,
    // so the bound entry has to stay behind for a retry.
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function patchedSetItem(key, value) {
        if (key === 'vitruvian.guest-activities' && JSON.parse(value).length === 0) {
          throw new DOMException('blocked', 'QuotaExceededError');
        }
        return original.call(this, key, value);
      };
    });

    await mountMockedInline(page, {
      session: { id: 'account-a', email: 'a@example.com' },
      rows: [],
      guests: [{
        id: 'guest-1',
        noteId: 'Orientation#what-brought-you-here',
        noteTitle: 'What brought you here?',
        reflection: 'Bound to account A.',
        at: '2026-11-22T10:00:00.000Z',
      }],
    });
    await page.evaluate(() => window.__setGate('createSubmission'));
    await page.evaluate(() => { window.__initPromise = window.__ui.init(); });
    await page.waitForFunction(() => window.__mock.creates.length === 1);
    await page.evaluate(() => window.__releaseGate('createSubmission'));
    await page.waitForFunction(() => window.__mock.changeCount === 1);

    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored.length, 1, 'the cleanup failure keeps the entry');
    assert.equal(stored[0].accountId, 'account-a', 'the entry stays bound to the account that wrote it');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1);
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1);

    // Recreate the UI over the same state: a reload. The same account must
    // recover the earlier write instead of importing the entry a second time.
    await page.evaluate(() => window.__mount());
    await page.evaluate(() => window.__ui.init());
    await page.waitForFunction(() => window.__mock.changeCount === 2);
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1, 'the retry does not duplicate the row');
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1);

    // Another account cannot import an entry bound to the first.
    await page.evaluate(() => { window.__mock.session = { id: 'account-b', email: 'b@example.com' }; });
    await page.evaluate(() => window.__mount());
    await page.evaluate(() => window.__ui.init());
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1, 'account B imports nothing');
    assert.equal(
      await page.evaluate(() => window.__mock.rows.filter((row) => row.accountId === 'account-b').length),
      0,
    );
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(after[0].accountId, 'account-a', 'the bound entry still belongs to account A');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('a manual account save claims a browser response before writing, and cleans up only on a match', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page);
    await mountMockedInline(page, {
      session: { id: 'account-a', email: 'a@example.com' },
      rows: [],
      guests: [{
        id: 'guest-1',
        noteId: 'Orientation#what-brought-you-here',
        noteTitle: 'What brought you here?',
        reflection: 'Why I am here.',
        at: '2026-11-22T10:00:00.000Z',
      }],
    });
    const block = page.locator('[data-test-inline] .inline-activity');
    await block.locator('.inline-activity-form').waitFor();

    // Storage refuses the guest key, so the restored session's automatic import
    // cannot bind the entry. Nothing may reach the account.
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      window.__restoreGuestStorage = () => { Storage.prototype.setItem = original; };
      Storage.prototype.setItem = function patchedSetItem(key, value) {
        if (key === 'vitruvian.guest-activities') throw new DOMException('blocked', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await page.evaluate(() => { window.__initPromise = window.__ui.init(); });
    await page.waitForFunction(() => window.__mock.changeCount === 1);
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 0, 'a refused import writes no row');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 0);
    let stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].accountId, undefined, 'the refused import leaves the entry anonymous');
    assert.equal((await block.locator('.inline-activity-save').textContent()).trim(), 'Save for review');

    // The reader edits the response and saves it to the account. The typed text
    // differs from the browser-saved one, but the claim still applies first, and
    // its refusal must stop the account write and keep the words.
    await block.locator('textarea').fill('A revised answer.');
    await block.locator('.inline-activity-save').click();
    await block.locator('.demo-error:visible').waitFor();
    assert.match(await block.locator('.demo-error:visible').textContent(), /could not prepare/);
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 0, 'a refused claim makes no account write');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 0);
    assert.equal(await block.locator('textarea').inputValue(), 'A revised answer.', 'the words are kept for the retry');
    stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored[0].accountId, undefined, 'the refused claim leaves the entry anonymous');

    // Permit writes, then save again: the claim must be bound before the row is
    // sent, and the mismatched local copy must survive the successful write.
    await page.evaluate(() => window.__restoreGuestStorage());
    await page.evaluate(() => window.__setGate('createSubmission'));
    await block.locator('.inline-activity-save').click();
    await page.waitForFunction(() => window.__mock.creates.length === 1);
    stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored[0].accountId, 'account-a', 'the entry is bound before the account write');
    assert.equal(stored[0].reflection, 'Why I am here.', 'binding does not rewrite the browser-saved response');
    await page.evaluate(() => window.__releaseGate('createSubmission'));
    await block.locator('.inline-activity-status').filter({ hasText: 'Pending review' }).waitFor();
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1);
    assert.equal(await page.evaluate(() => window.__mock.rows[0].reflection), 'A revised answer.');
    stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored.length, 1, 'a mismatched response keeps the local copy');
    assert.equal(stored[0].accountId, 'account-a');

    // A second anonymous copy whose text matches what the account already holds
    // is removed after the save, and adds no duplicate row.
    await page.evaluate(() => {
      const entries = JSON.parse(localStorage.getItem('vitruvian.guest-activities'));
      entries.push({
        id: 'guest-2',
        noteId: 'Orientation#what-brought-you-here',
        noteTitle: 'What brought you here?',
        reflection: 'A revised answer.',
        at: '2026-11-22T10:05:00.000Z',
      });
      localStorage.setItem('vitruvian.guest-activities', JSON.stringify(entries));
    });
    await block.locator('textarea').fill('A revised answer.');
    await block.locator('.inline-activity-save').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')).length === 1);
    assert.equal(await page.evaluate(() => window.__mock.creates.length), 1, 'a matching save reuses the stored row');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), 1);
    stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored[0].id, 'guest-1', 'only the matching anonymous copy is removed');
    assert.equal(stored[0].accountId, 'account-a');

    // A later account cannot inherit the entry bound to account A, even when the
    // harness recreates the UI over the same browser storage.
    const before = await page.evaluate(() => ({
      creates: window.__mock.creates.length,
      rows: window.__mock.rows.length,
      listCalls: window.__mock.listCalls,
    }));
    await page.evaluate(() => { window.__mock.session = { id: 'account-b', email: 'b@example.com' }; });
    await page.evaluate(() => window.__mount());
    await page.evaluate(() => window.__ui.init());
    assert.equal(await page.evaluate(() => window.__mock.creates.length), before.creates, 'account B imports nothing');
    assert.equal(await page.evaluate(() => window.__mock.rows.length), before.rows);
    assert.equal(await page.evaluate(() => window.__mock.listCalls), before.listCalls,
      'account B does not even read submissions for an A-bound entry');
    assert.equal(
      await page.evaluate(() => window.__mock.rows.filter((row) => row.accountId === 'account-b').length),
      0,
    );
    stored = await page.evaluate(() => JSON.parse(localStorage.getItem('vitruvian.guest-activities')));
    assert.equal(stored[0].accountId, 'account-a', 'the entry still belongs to account A');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('an unchanged account save after a reload stays one submission', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    const body = await signInFromAccount(page, 'reload-inline@example.com');
    await page.locator('#account-back').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('view'));
    await waitForNote(page, 'Orientation');

    const first = await waitForInlineForm(page);
    await page.waitForFunction(() =>
      document.querySelector('.inline-activity-save')?.textContent.trim() === 'Save for review');
    await first.locator('textarea').fill('Kept across a reload.');
    await first.locator('.inline-activity-save').click();
    await page.waitForFunction(() =>
      /Pending review/.test(document.querySelector('.inline-activity-status')?.textContent ?? ''));
    assert.equal((await submissionsFor(page, 'reload-inline@example.com')).length, 1);

    await page.reload();
    await waitForNote(page, 'Orientation');
    const second = await waitForInlineForm(page);
    await page.waitForFunction(() =>
      document.querySelector('.inline-activity-save')?.textContent.trim() === 'Save for review');
    await second.locator('textarea').fill('Kept across a reload.');
    await second.locator('.inline-activity-save').click();
    await page.waitForFunction(() =>
      /Pending review/.test(document.querySelector('.inline-activity-status')?.textContent ?? ''));
    assert.equal((await submissionsFor(page, 'reload-inline@example.com')).length, 1,
      'an unchanged save after reload must not add a second submission');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the home activity link opens Orientation at its heading, and subjects show display titles', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ reading: 'stacked', viewport: { width: 1100, height: 420 } });
  try {
    await waitForNote(page, 'Vitruvian');
    const home = lastPane(page);
    const activity = home.locator('a[data-note-id="Orientation"][data-heading="what-brought-you-here"]');
    assert.equal(await activity.count(), 1);
    assert.equal((await activity.textContent()).trim(), 'What brought you here?');
    await activity.click();
    await page.locator('.stack > .pane').nth(1).waitFor();
    await waitForNote(page, 'Orientation');

    const orientation = lastPane(page);
    const heading = orientation.locator('#what-brought-you-here');
    await heading.waitFor();
    assert.equal(await heading.evaluate((element) => element.tagName), 'H2');
    assert.equal((await heading.textContent()).trim(), 'What brought you here?');
    assert.equal(await heading.locator('xpath=ancestor::section[contains(@class, "inline-activity")]').count(), 1);
    // The anchor really brought the activity into view.
    await page.waitForFunction(() => {
      const pane = document.querySelector('.stack > .pane:last-child');
      const sheet = pane?.querySelector('.pane-sheet');
      const target = pane?.querySelector('#what-brought-you-here');
      if (!sheet || !target) return false;
      const offset = target.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
      return offset > -40 && offset < 140;
    });

    // Orientation now introduces private support and the course outline too.
    const bodyLinks = orientation.locator('.note-content p a[data-note-id]');
    assert.deepEqual(await bodyLinks.evaluateAll((nodes) => nodes.map((node) => node.dataset.noteId)), ['Questions', 'Finding support', 'Asking for help', 'Course', 'Base Note', 'Observation and interpretation', 'Privacy and sharing']);

    // A subject keeps its id but shows its H1 title.
    await page.goto('/?note=Base Note');
    await waitForNote(page, 'Vitruvian');
    const aliases = await lastPane(page).locator('.note-content a[data-note-id]').evaluateAll((nodes) =>
      nodes.map((node) => [node.dataset.noteId, node.textContent.trim()]));
    assert.ok(aliases.some(([id, label]) => id === 'Intillectual' && label === 'Intellectual'));
    assert.ok(aliases.some(([id, label]) => id === 'financial wellness' && label === 'Financial wellness'));
    assert.ok(aliases.some(([id, label]) => id === 'social skills' && label === 'Social skills'));
    await lastPane(page).locator('a[data-note-id="Intillectual"]').click();
    await page.locator('.stack > .pane').nth(1).waitFor();
    await waitForNote(page, 'Intellectual');
    assert.equal(await lastPane(page).getAttribute('data-note-id'), 'Intillectual');
    assert.equal((await lastPane(page).locator('.note-content h1').textContent()).trim(), 'Intellectual');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the header title goes home, not to Orientation', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Movement' });
  try {
    await waitForNote(page, 'Movement');
    assert.equal(await page.locator('#app-title').getAttribute('title'), 'Home');
    await page.click('#app-title');
    await page.waitForFunction(() => new URL(location.href).searchParams.get('note') === 'Base Note');
    await waitForNote(page, 'Vitruvian');
    assert.equal(await lastPane(page).getAttribute('data-note-id'), 'Base Note');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the embedded activity form fits a phone and stays usable', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    reading: 'stacked', viewport: config.mobileViewport, reducedMotion: 'reduce', url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    const form = inlineActivity(page).locator('.inline-activity-form');
    await form.waitFor();

    for (const width of [430, 390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        true,
        `the inline activity does not overflow at ${width}px`,
      );
      for (const [name, box] of [
        ['title', await inlineActivity(page).locator('.inline-activity-title').boundingBox()],
        ['response', await form.locator('textarea').boundingBox()],
        ['save', await form.locator('.inline-activity-save').boundingBox()],
      ]) {
        assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5, `the ${name} control fits at ${width}px`);
      }
    }

    // The form is still usable at the phone width.
    await page.setViewportSize(config.mobileViewport);
    await form.locator('textarea').fill('Typed on a phone.');
    await form.locator('.inline-activity-save').click();
    await inlineActivity(page).locator('.inline-activity-status').filter({ hasText: 'Saved on this device' }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

/* ------------------------------------------------------ reader regressions --- */

test('breadcrumbs show the curated path and can be turned off', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Movement' });
  try {
    await waitForNote(page, 'Movement');
    const crumbs = lastPane(page).locator('.breadcrumbs');
    await crumbs.waitFor();
    assert.deepEqual(await crumbs.locator('.breadcrumb-link').allTextContents(), ['Vitruvian', 'Physical wellness']);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.breadcrumbs), 'on');

    await crumbs.locator('a[data-note-id="Physical wellness"]').click();
    await waitForNote(page, 'Physical wellness');
    assert.deepEqual(await lastPane(page).locator('.breadcrumb-link').allTextContents(), ['Vitruvian']);

    await goToView(page, 'settings');
    await page.locator('#demo-breadcrumbs').uncheck();
    await page.locator('#account-back').click();
    await waitForNote(page);
    assert.equal(await lastPane(page).locator('.breadcrumbs').isVisible(), false);
    await page.reload();
    await waitForNote(page);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.breadcrumbs), 'off');
    assert.equal(await lastPane(page).locator('.breadcrumbs').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('page mode follows ordinary links, with browser Back as the path', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await waitForNote(page, 'Vitruvian');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.reading), 'page');
    assert.equal(await paneCount(page), 1);
    assert.equal(await page.locator('.pane-spine').isVisible(), false);
    assert.equal(await page.locator('.pane-close').count(), 0);

    await lastPane(page).locator('a[data-note-id="Physical wellness"]').first().click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('note') === 'Physical wellness');
    await waitForNote(page, 'Physical wellness');
    assert.equal(await paneCount(page), 1);
    assert.equal(new URL(page.url()).searchParams.has('stackedNotes'), false);

    await page.goBack();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('note') === 'Base Note');
    await waitForNote(page, 'Vitruvian');
    assert.equal(await paneCount(page), 1);

    // The advanced layout is a preference, and switching back closes the row.
    await goToView(page, 'settings');
    await page.locator('#demo-reading-mode').selectOption('stacked');
    await page.waitForFunction(() => document.documentElement.dataset.reading === 'stacked');
    await page.locator('#account-back').click();
    await waitForNote(page);
    await lastPane(page).locator('a[data-note-id="Physical wellness"]').first().click();
    await page.waitForFunction(() => document.querySelectorAll('.stack > .pane').length === 2);
    await page.locator('#settings-button').click();
    await page.locator('#account-back').click();
    await waitForNote(page);
    await goToView(page, 'settings');
    await page.locator('#demo-reading-mode').selectOption('page');
    await page.waitForFunction(() => document.documentElement.dataset.reading === 'page');
    await page.locator('#account-back').click();
    await page.waitForFunction(() => document.querySelectorAll('.stack > .pane').length === 1);
    await waitForNote(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('stacked navigation, Back/Forward, scroll restoration and previews still work', { skip: !playwright }, async () => {
  // The vault notes are short, so a short window is what makes a pane scrollable.
  const { context, page, errors } = await openPage({
    reading: 'stacked', reducedMotion: 'reduce', viewport: { width: 1280, height: 300 }, url: '/?note=Orientation' });
  try {
    await waitForNote(page, 'Orientation');
    assert.equal(await paneCount(page), 1);

    const firstSheet = page.locator('.stack > .pane').first().locator('.pane-sheet');
    const offset = await firstSheet.evaluate((element) => {
      element.scrollTo(0, 10_000);
      return element.scrollTop;
    });
    assert.ok(offset > 20, 'the first pane must be scrollable for this test');

    await lastPane(page).locator('a[data-note-id="Base Note"]').first().click();
    await page.locator('.stack > .pane').nth(1).waitFor();
    assert.equal(await paneCount(page), 2);
    assert.match(page.url(), /note=Orientation&stackedNotes=Base(%20|\+)Note/);

    await page.goBack();
    await page.locator('.stack > .pane').nth(1).waitFor({ state: 'detached' });
    assert.equal(await paneCount(page), 1);
    await page.goForward();
    await page.locator('.stack > .pane').nth(1).waitFor();
    assert.equal(await paneCount(page), 2);

    // Closing the covering pane rebuilds the row; the reader's place comes back.
    await page.locator('.pane-close').last().click();
    await page.locator('.stack > .pane').nth(1).waitFor({ state: 'detached' });
    await page.waitForFunction((expected) => {
      const top = document.querySelector('.stack > .pane .pane-sheet')?.scrollTop ?? -1;
      return Math.abs(top - expected) <= 2;
    }, offset);

    // Hover previews still need a window tall enough for the card. Preview
    // the home link (Orientation also links to support and the course outline).
    // Return the pane to the top first: Playwright's own scroll would race the
    // preview, which dismisses itself on any scroll.
    await page.setViewportSize(config.viewport);
    await firstSheet.evaluate((element) => element.scrollTo({ top: 0 }));
    await page.waitForFunction(() => (document.querySelector('.stack > .pane .pane-sheet')?.scrollTop ?? -1) === 0);
    // The new support/course introduction moves this link below the fold.
    // Finish the scroll before hovering: scroll intentionally dismisses previews.
    const homePreviewLink = lastPane(page).locator('a.note-link[data-note-id="Base Note"]').first();
    await homePreviewLink.scrollIntoViewIfNeeded();
    await settleFrames(page);
    await homePreviewLink.hover();
    await page.waitForFunction(() => /guide to looking after yourself/.test(document.querySelector('#preview-content')?.textContent ?? ''));
    assert.ok((await page.locator('#preview-content a[data-note-id]').count()) >= 1);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('search, backlinks and the subpath build still work', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({
    reading: 'stacked', url: `${config.projectPath}/` });
  try {
    // GitHub Pages project path: the default note loads, and the reader keeps
    // writing its own relative URLs under the prefix.
    await waitForNote(page);
    assert.match(page.url(), /\/vitruvian\/\?note=Base(%20|\+)Note/);

    await lastPane(page).locator('a[data-note-id="Physical wellness"]').first().click();
    await page.locator('.stack > .pane').nth(1).waitFor();
    assert.match(page.url(), /\/vitruvian\/\?note=Base(%20|\+)Note&stackedNotes=Physical(%20|\+)wellness/);

    // Backlinks are collapsed by default; open the disclosure, then read cards.
    await lastPane(page).locator('.backlinks-summary').click();
    await lastPane(page).locator('.backlink-card').first().waitFor();
    assert.ok((await lastPane(page).locator('.backlink-card').count()) >= 1);

    // Search opens a result in a new pane, from the prefix.
    await page.locator('#search-input').fill('breath');
    await page.locator('.search-result').first().waitFor();
    await page.locator('.search-result').first().click();
    await page.locator('.stack > .pane').nth(2).waitFor();

    // Reload keeps the whole stack, still under the prefix.
    const stacked = page.url();
    await page.reload();
    await page.locator('.stack > .pane').nth(2).waitFor();
    assert.equal(page.url(), stacked);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the mobile layout keeps the header and both regions usable', { skip: !playwright }, async () => {
  // Reduced motion turns the search field's width transition off, so each
  // breakpoint can be measured the moment the viewport changes.
  const { context, page, errors } = await openPage({
    reading: 'stacked', viewport: config.mobileViewport, reducedMotion: 'reduce' });
  try {
    await waitForNote(page);
    await lastPane(page).locator('a[data-note-id="Physical wellness"]').first().click();
    await page.locator('.stack > .pane').nth(1).waitFor();

    assert.equal(await page.locator('.stack > .pane').first().isVisible(), false);
    assert.equal(await lastPane(page).isVisible(), true);

    // Every existing mobile breakpoint, plus the two edges around them.
    for (const width of [800, 700, 560, 430, 390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      const button = await page.locator('#settings-button').boundingBox();
      assert.ok(button.x >= 0 && button.x + button.width <= width + 0.5, `the User info control fits at ${width}px`);
      const search = await page.locator('#search-input').boundingBox();
      assert.ok(search.width >= 30, `the search field is usable at ${width}px`);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        true,
        `the header does not overflow at ${width}px`,
      );
    }
    await page.setViewportSize(config.mobileViewport);

    // The account region fits this width, and its own navigation stays usable.
    const body = await goToView(page, 'account');
    await body.locator('.demo-signin').waitFor();
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        true,
        `the account region does not overflow at ${width}px`,
      );
      const back = await page.locator('#account-back').boundingBox();
      assert.ok(back.x >= 0 && back.x + back.width <= width + 0.5, `Return to notes fits at ${width}px`);
    }
    await page.setViewportSize(config.mobileViewport);

    // Settings is usable at this width too, and the demo still works.
    const settings = await goToView(page, 'settings');
    const select = await settings.locator('#demo-appearance').boundingBox();
    assert.ok(select.width > 60 && select.x + select.width <= config.mobileViewport.width + 0.5);

    await goToView(page, 'account');
    await completeSignIn(body, 'phone@example.com');
    await body.locator('.demo-facts').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

/* -------------------------------------------- learning platform workflows --- */
const activitiesRegion = page => page.locator('#activities-region');
const activitiesBody = page => page.locator('#activities-content');
const organizeBody = page => page.locator('#organize-content');

async function goToSection(page, section) {
  await page.locator(`[data-section="${section}"]:visible`).first().click();
  await page.waitForFunction(expected => (new URL(location.href).searchParams.get('view') ?? 'reader') === expected, section);
}
async function waitForActivities(page) {
  await activitiesRegion(page).waitFor();
  await page.waitForFunction(() => {
    const root = document.querySelector('#activities-content .activity-page');
    const params = new URL(location.href).searchParams;
    return root?.querySelector('h1') && root.dataset.activity === (params.get('activity') ?? '') && root.dataset.instance === (params.get('instance') ?? '');
  });
  return activitiesBody(page);
}
async function waitForOrganize(page) {
  await page.locator('#organize-region').waitFor();
  await organizeBody(page).getByRole('heading', { name: 'Organize', exact: true }).waitFor();
  return organizeBody(page);
}
async function enableOrganizer(page, email) {
  const account = await signInFromAccount(page, email);
  await account.locator('.me-profile-editor > summary').click();
  await account.locator('#me-account-type-educator-organizer').check();
  await account.getByRole('button', { name: 'Save account type and roles', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Account type and roles saved.');
  await page.waitForFunction(() => document.activeElement?.matches('.me-profile-editor > summary'));
  await goToSection(page, 'organize'); await waitForOrganize(page);
  await organizeBody(page).locator('#organize-definition').waitFor();
}
async function signOutLearning(page) {
  const account = await goToView(page, 'account');
  await account.getByRole('button', { name: 'Sign out', exact: true }).click();
  await account.locator('.demo-signin').waitFor();
}
async function createOrganizedSession(page) {
  const body = organizeBody(page);
  await body.locator('#organize-definition').selectOption('listening-exchange');
  await body.locator('#organize-instance-title').fill('Synthetic listening session');
  await body.locator('#organize-instance-planned').fill('2027-04-01T10:00');
  await body.locator('#organize-instance-notes').fill('Bring a timer.');
  await body.getByRole('button', { name: 'Create instance', exact: true }).click();
  await body.locator('#organize-invitation').waitFor();
  await body.locator('#organize-instance-title').fill('Updated synthetic listening session');
  await body.locator('#organize-instance-notes').fill('Bring a timer and one ordinary topic.');
  await body.getByRole('button', { name: 'Save instance', exact: true }).click();
  await body.getByRole('heading', { name: 'Updated synthetic listening session' }).waitFor();
  await body.getByLabel('Change state', { exact: true }).selectOption('active');
  await body.getByRole('button', { name: 'Update state', exact: true }).click();
  await body.getByText('Active', { exact: true }).waitFor();
  return body.locator('#organize-invitation').inputValue();
}

test('catalog, taxonomy filters and every substantial preview are public, including templates', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/vitruvian/?view=activities' });
  try {
    const body = await waitForActivities(page);
    assert.equal(await body.locator('.activity-card').count(), 8);
    assert.equal(await page.locator('main:visible').count(), 1);
    await body.getByRole('searchbox', { name: 'Search activities' }).fill('listening');
    assert.equal(await body.locator('.activity-card').count(), 1);
    await body.getByRole('searchbox', { name: 'Search activities' }).fill('');
    await body.getByRole('combobox', { name: 'Participation', exact: true }).selectOption('group');
    assert.equal(await body.locator('.activity-card').count(), 2);
    await body.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await body.locator('.activity-card').count(), 8);
    const ids = ['Breath', 'Movement', 'Money check-in', 'Orientation#what-brought-you-here', 'listening-exchange', 'community-observation-project', 'community-workshop', 'vitruvian-field-visit'];
    for (const id of ids) {
      await page.goto(`/vitruvian/?view=activities&activity=${encodeURIComponent(id)}`); await waitForActivities(page);
      for (const heading of ['Purpose', 'Objectives', 'What to expect', 'Materials', 'Instructions', 'Completion']) {
        assert.equal(await body.locator('.activity-preview-body').getByRole('heading', { name: heading, exact: true }).count(), 1, `${id}: ${heading}`);
      }
      assert.equal(await body.getByRole('button', { name: 'Start now', exact: true }).count(), id.includes('workshop') || id.includes('field-visit') ? 0 : 1);
      assert.equal(await body.locator('.activity-preview-body a.note-link.missing').count(), 0);
    }
    await page.goto('/vitruvian/?view=activities&activity=missing-activity'); await waitForActivities(page);
    assert.match(await body.innerText(), /Activity not found/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('public catalog, previews and guest saves work before account configuration settles', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/supabase-config.json', async route => { await blocked; await route.fulfill({ json: { mode: 'local' } }); });
  try {
    await page.goto('/?view=activities'); await waitForActivities(page);
    assert.equal(await activitiesBody(page).locator('.activity-card').count(), 8);
    await activitiesBody(page).getByRole('link', { name: 'Breath', exact: true }).click(); await waitForActivities(page);
    assert.match(await activitiesBody(page).locator('.activity-preview-body').innerText(), /Instructions/);
    await activitiesBody(page).getByRole('button', { name: 'Start now' }).click();
    await activitiesBody(page).getByRole('button', { name: 'Begin activity' }).click();
    await activitiesBody(page).locator('#activity-reflection').waitFor();
    assert.equal(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('vitruvian.learning.guest')).instances).length), 1);
    assert.deepEqual(errors, []);
  } finally { release(); await context.close(); }
});

test('guest planning, working notes, completion and explicit account import survive reloads', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?view=activities&activity=Movement' });
  try {
    const body = await waitForActivities(page);
    await body.getByRole('button', { name: 'Plan for later', exact: true }).click();
    assert.match(await body.locator('.activity-start').innerText(), /Recommendation/);
    assert.match(await body.locator('.activity-start').innerText(), /only in this browser/);
    await body.locator('#activity-plan-date').fill('2027-02-10T09:00');
    await body.getByRole('button', { name: 'Save plan', exact: true }).click(); await waitForActivities(page);
    await body.locator('details:has(#activity-working-notes) > summary').click();
    await body.locator('#activity-working-notes').fill('A short seated movement break.');
    await body.getByRole('button', { name: 'Save notes and plan' }).click();
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Plan and notes saved.');
    const url = page.url(); await page.reload(); await waitForActivities(page);
    await body.locator('details:has(#activity-working-notes) > summary').click();
    assert.equal(await body.locator('#activity-working-notes').inputValue(), 'A short seated movement break.');
    await body.locator('#activity-reflection').fill('Noticed a change in attention.');
    await body.getByRole('button', { name: 'Save completion', exact: true }).click();
    await body.getByText('Self-reported completion. Added to your credentials.', { exact: true }).waitFor();
    assert.equal(page.url(), url);
    assert.equal(await body.getByRole('button', { name: 'Save completion', exact: true }).count(), 0, 'no duplicate completion');
    await goToSection(page, 'activities'); await waitForActivities(page);
    await body.getByRole('button', { name: 'My activities', exact: true }).click(); await waitForActivities(page);
    assert.match(page.url(), /section=my-activities/);
    await body.locator('.activity-instance').waitFor();
    assert.match(await body.locator('.activity-instance').innerText(), /Completed/);
    const guestBefore = await page.evaluate(() => localStorage.getItem('vitruvian.learning.guest'));
    await signInFromAccount(page, 'importer@example.test');
    await accountBody(page).getByRole('button', { name: 'Import browser activities' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('vitruvian.learning.guest')), guestBefore, 'no implicit import');
    await accountBody(page).getByRole('button', { name: 'Import browser activities' }).click();
    await accountBody(page).locator('.me-credentials').getByText('Movement', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('vitruvian.learning.guest')).instances).length), 0);
    await page.reload(); await waitForAccountView(page);
    await accountBody(page).locator('.me-credentials').getByText('Movement', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a curriculum activity link preserves Course or Explore reading position and browser history', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?note=Activities' });
  try {
    await waitForNote(page, 'Activities');
    const before = await lastPane(page).locator('.pane-sheet').evaluate(node => { node.scrollTop = 150; return node.scrollTop; });
    await lastPane(page).locator('a[href*="view=activities"]').first().click(); await waitForActivities(page);
    assert.match(page.url(), /activity=Orientation/);
    await page.goBack(); await waitForNote(page, 'Activities');
    assert.equal(await lastPane(page).locator('.pane-sheet').evaluate(node => node.scrollTop), before);
    await page.goForward(); await waitForActivities(page);
    assert.equal(await page.locator('main:visible').count(), 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('an organizer invites a participant, reviews uploaded evidence, requests changes and verifies resubmission', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?view=organize' });
  try {
    await waitForOrganize(page);
    assert.equal(await organizeBody(page).locator('#organize-definition').count(), 0);
    assert.match(await organizeBody(page).innerText(), /read-only templates/);
    await enableOrganizer(page, 'organizer@example.test');
    const invitation = await createOrganizedSession(page);
    const instance = new URL(invitation).searchParams.get('instance');
    await signOutLearning(page); await signInFromAccount(page, 'participant@example.test');
    await page.goto(invitation); await waitForActivities(page);
    assert.equal(await activitiesBody(page).locator('#activity-reflection').count(), 0, 'not joined yet');
    await activitiesBody(page).getByRole('button', { name: 'Join activity', exact: true }).click();
    await activitiesBody(page).locator('#activity-reflection').waitFor();
    await activitiesBody(page).locator('#activity-reflection').fill('Took turns and compared observations.');
    await activitiesBody(page).getByRole('radio', { name: 'Submit evidence', exact: true }).check();
    await activitiesBody(page).locator('#activity-artifact').fill('https://example.test/project');
    await activitiesBody(page).locator('#activity-evidence').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: TINY_PNG });
    await activitiesBody(page).getByRole('button', { name: 'Save completion', exact: true }).click();
    await activitiesBody(page).getByText('Your submission is saved and awaits verification.', { exact: true }).waitFor();
    assert.equal(await activitiesBody(page).getByRole('link', { name: 'Manage in Organize', exact: true }).count(), 0);
    await signOutLearning(page); await signInFromAccount(page, 'organizer@example.test');
    await page.goto(`/?view=organize&instance=${encodeURIComponent(instance)}`); await waitForOrganize(page);
    await organizeBody(page).getByRole('button', { name: 'View evidence files' }).click();
    const download = organizeBody(page).getByRole('link', { name: 'Download synthetic.png', exact: true });
    await download.waitFor(); assert.match(await download.getAttribute('href'), /^blob:/);
    const downloadUrl = await download.getAttribute('href');
    const bytes = await download.evaluate(async node => {
      const response = await fetch(node.href);
      return { type: response.headers.get('content-type'), size: (await response.arrayBuffer()).byteLength };
    });
    assert.deepEqual(bytes, { type: 'application/octet-stream', size: TINY_PNG.length });
    await organizeBody(page).getByRole('combobox', { name: 'Verification decision' }).selectOption('changes_requested');
    await organizeBody(page).getByRole('textbox', { name: 'Feedback', exact: true }).fill('Add the comparison.');
    await organizeBody(page).getByRole('button', { name: 'Save decision', exact: true }).click();
    await organizeBody(page).getByText('Changes requested', { exact: true }).waitFor();
    assert.equal(await page.evaluate(url => fetch(url).then(() => false, () => true), downloadUrl), true, 'stale evidence URL revoked on refresh');
    await signOutLearning(page); await signInFromAccount(page, 'participant@example.test');
    await page.goto(invitation); await waitForActivities(page);
    await activitiesBody(page).getByRole('button', { name: 'Resubmit completion', exact: true }).waitFor();
    assert.match(await activitiesBody(page).innerText(), /Add the comparison/);
    await activitiesBody(page).locator('#activity-reflection').fill('Added the comparison after taking both roles.');
    await activitiesBody(page).getByRole('button', { name: 'Resubmit completion', exact: true }).click();
    await activitiesBody(page).getByText('Your submission is saved and awaits verification.', { exact: true }).waitFor();
    await signOutLearning(page); await signInFromAccount(page, 'organizer@example.test');
    await page.goto(`/?view=organize&instance=${encodeURIComponent(instance)}`); await waitForOrganize(page);
    await organizeBody(page).getByRole('button', { name: 'Save decision', exact: true }).click();
    await organizeBody(page).getByText('Verified participation', { exact: true }).waitFor();
    assert.equal(await organizeBody(page).getByText('Active', { exact: true }).count(), 1, 'verification does not finish the organizer-controlled instance');
    await signOutLearning(page); await signInFromAccount(page, 'participant@example.test');
    await accountBody(page).locator('.me-credentials').getByText('Listening exchange', { exact: true }).waitFor();
    assert.match(await accountBody(page).locator('.me-credentials').innerText(), /Verified participation/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('independent evidence reaches the issued reviewer queue without granting staff privileges to organizers', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await signInFromAccount(page, 'independent@example.test');
    await page.goto('/?view=activities&activity=community-observation-project'); await waitForActivities(page);
    await activitiesBody(page).getByRole('button', { name: 'Start now' }).click();
    await activitiesBody(page).getByRole('button', { name: 'Begin activity' }).click();
    await activitiesBody(page).locator('#activity-reflection').waitFor();
    await activitiesBody(page).getByRole('radio', { name: 'Submit evidence', exact: true }).check();
    await activitiesBody(page).locator('#activity-artifact').fill('https://example.test/synthetic-observations');
    await activitiesBody(page).getByRole('button', { name: 'Save completion', exact: true }).click();
    await activitiesBody(page).getByText('Your submission is saved and awaits verification.', { exact: true }).waitFor();
    await signOutLearning(page); await signInFromAccount(page, 'admin@vitruvian.demo');
    await goToSection(page, 'organize'); await waitForOrganize(page);
    const queue = organizeBody(page).locator('.organize-review-queue');
    await queue.getByRole('button', { name: 'Save decision', exact: true }).click();
    await queue.getByText('No participation is awaiting review.', { exact: true }).waitFor();
    await signOutLearning(page); await signInFromAccount(page, 'independent@example.test');
    await accountBody(page).locator('.me-credentials').getByText('Community observation project', { exact: true }).waitFor();
    assert.match(await accountBody(page).locator('.me-credentials').innerText(), /Verified participation/);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('withdrawing a definition preserves saved notes, participation and credentials', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await signInFromAccount(page, 'historical@example.test');
    await page.goto('/?view=activities&activity=Breath'); await waitForActivities(page);
    await activitiesBody(page).getByRole('button', { name: 'Start now' }).click();
    await activitiesBody(page).getByRole('button', { name: 'Begin activity' }).click();
    await activitiesBody(page).locator('#activity-reflection').waitFor();
    await activitiesBody(page).locator('details:has(#activity-working-notes) > summary').click();
    await activitiesBody(page).locator('#activity-working-notes').fill('Saved working notes from the earlier activity.');
    await activitiesBody(page).getByRole('button', { name: 'Save notes and plan' }).click();
    await page.waitForFunction(() => document.querySelector('#status').textContent === 'Plan and notes saved.');
    await activitiesBody(page).locator('#activity-reflection').fill('Saved reflection from the earlier activity.');
    await activitiesBody(page).getByRole('button', { name: 'Save completion', exact: true }).click();
    await activitiesBody(page).getByText('Self-reported completion. Added to your credentials.', { exact: true }).waitFor();
    const data = JSON.parse(await readFile(join(repoRoot, 'dist', 'notes.json'), 'utf8'));
    data.bootstrap.activities = data.bootstrap.activities.filter(d => d.id !== 'Breath');
    await page.route('**/notes.json', route => route.fulfill({ json: data }));
    await page.reload(); await waitForActivities(page);
    assert.match(await activitiesBody(page).innerText(), /This activity is archived/);
    assert.match(await activitiesBody(page).innerText(), /Saved working notes from the earlier activity/);
    assert.match(await activitiesBody(page).innerText(), /Saved reflection from the earlier activity/);
    assert.equal(await activitiesBody(page).getByRole('button', { name: 'Save completion', exact: true }).count(), 0);
    await page.locator('#login-link').click(); await waitForAccountView(page);
    await accountBody(page).locator('.me-credentials').getByText('Breath', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('public browsing needs no writable storage and mobile controls remain within the viewport', { skip: !playwright }, async () => {
  const { context, page, errors } = await openPage({ url: '/?view=activities', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', initScript: () => {
    Storage.prototype.setItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
  } });
  try {
    await waitForActivities(page);
    await activitiesBody(page).getByRole('link', { name: 'Breath', exact: true }).click(); await waitForActivities(page);
    await activitiesBody(page).getByRole('button', { name: 'Start now', exact: true }).click();
    await activitiesBody(page).getByRole('button', { name: 'Begin activity', exact: true }).click();
    await page.waitForFunction(() => /could not be saved|refused local storage/i.test(document.querySelector('.activity-start .page-error')?.textContent ?? ''));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('[data-section="organize"]:visible').click(); await waitForOrganize(page);
    assert.equal(await page.evaluate(() => document.querySelector('#organize-region').scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
