/**
 * learning-context.js — one place where the published catalog meets persistence.
 *
 * The definitions a reader sees come from the build (`bootstrap.activities`),
 * which is rendered from `activities/*.md`. An empty catalog stays empty;
 * neither the browser nor the database invents a second set of definitions.
 *
 * The learning store is created over whatever account store boot chose. A
 * signed-out guest needs no account store at all, so the catalog still works
 * when Supabase is unavailable.
 */
import { createLearningStore } from './learning-store.js';

/** The only catalog is the validated, build-published Markdown catalog. */
export function publishedDefinitions(bootstrap) {
  const activities = bootstrap?.activities;
  return Array.isArray(activities) ? activities : [];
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
