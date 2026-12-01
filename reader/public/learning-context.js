/**
 * learning-context.js — one place where the published catalog meets persistence.
 *
 * The definitions a reader sees come from the build (`bootstrap.activities`),
 * which is rendered from `activities/*.md`. When a build publishes no catalog
 * (a fixture vault, or a deployment without activity Markdown) the built-in
 * catalog from `learning-model.js` keeps the page meaningful.
 *
 * The learning store is created over whatever account store boot chose. A
 * signed-out guest needs no account store at all, so the catalog still works
 * when Supabase is unavailable.
 */
import { createLearningStore } from './learning-store.js';
import { LEARNING_DEFINITIONS } from './learning-model.js';

/** The catalog to publish: the built Markdown catalog, else the built-in one. */
export function publishedDefinitions(bootstrap) {
  const activities = bootstrap?.activities;
  if (Array.isArray(activities) && activities.length > 0) return activities;
  return LEARNING_DEFINITIONS;
}

/** Local storage, or null when the browser refuses it. */
function safeLocalStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Build the learning store for this page.
 *
 * `store` is the runtime account store (demo or Supabase), or null when boot
 * could not choose one; guest learning works either way.
 */
export function createLearningContext({ store = null, bootstrap = null, storage = safeLocalStorage() } = {}) {
  const definitions = publishedDefinitions(bootstrap);
  const learning = createLearningStore({ store, definitions, storage });
  return { definitions, learning };
}
