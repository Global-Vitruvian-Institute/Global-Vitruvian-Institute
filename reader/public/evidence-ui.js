/** Lazy, authorized downloads. Evidence is never interpreted as page markup. */
import { el, button, caption } from './ui-kit.js';

export function createEvidenceViewer({ learning, accountId, isCurrent = () => true }) {
  const urls = new Set();
  let released = false;
  function buttonFor(record) {
    const host = el('div', 'participation-evidence');
    if (!record.submissionId) return host;
    const load = button('View evidence files', 'page-button-secondary');
    const status = caption(''); status.setAttribute('role', 'status');
    load.addEventListener('click', async () => {
      if (load.disabled || released || !isCurrent()) return;
      load.disabled = true; status.textContent = 'Loading evidence…';
      try {
        const files = await learning.listEvidenceForParticipation(record.id, { accountId });
        if (released || !isCurrent()) return;
        const list = el('ul', 'evidence-downloads');
        for (const file of files) {
          // Always download inert bytes, including HTML, SVG and PDFs. A file's
          // declared MIME type can never execute in this application's origin.
          const url = URL.createObjectURL(new Blob([file.bytes], { type: 'application/octet-stream' }));
          urls.add(url);
          const link = el('a', '', `Download ${file.name}`);
          link.href = url; link.download = file.name;
          const item = el('li'); item.append(link); list.append(item);
        }
        host.replaceChildren(list, caption(files.length ? 'Files are downloaded, not opened inside this page.' : 'No files are attached.'));
      } catch (error) {
        if (!released && isCurrent()) { status.textContent = error?.message ?? 'Evidence could not be loaded.'; load.disabled = false; }
      }
    });
    host.append(load, status); return host;
  }
  function release() { released = true; for (const url of urls) URL.revokeObjectURL(url); urls.clear(); }
  return { buttonFor, release };
}
