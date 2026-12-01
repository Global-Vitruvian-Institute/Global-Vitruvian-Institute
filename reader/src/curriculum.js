import MarkdownIt from 'markdown-it';
import GithubSlugger from 'github-slugger';

/**
 * Course.md is a public, readable outline, not a second copy of the lessons.
 * Introduction is Markdown; all titles are plain strings. Missing/private and
 * repeated references are omitted with build warnings; malformed outlines fail.
 * No Course.md (including a private one) means no course presentation.
 */
export function buildCurriculum(vault) {
  const course = vault.notes.get('Course');
  if (!course) return null;
  const tokens = new MarkdownIt({ html: false }).parse(course.body, {});
  const lines = course.body.split('\n');
  const slugger = new GithubSlugger();
  const chapters = [];
  const seen = new Set();
  let title;
  let introStart;
  let introEnd = lines.length;
  let chapter;
  const fail = (message) => { throw new Error(`Course.md: ${message}`); };
  const warn = (message) => vault.warnings.push(`Course.md: ${message}`);
  const plain = (inline) => (inline.children ?? [])
    .filter(token => !['html_inline', 'image'].includes(token.type))
    .map(token => token.type === 'softbreak' ? ' ' : token.content).join('').trim();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === 'heading_open' && token.level === 0) {
      const inline = tokens[index + 1];
      const heading = plain(inline);
      const id = slugger.slug(inline.content.trim());
      if (token.tag === 'h1') {
        if (title || chapters.length) fail('use one H1 title before the chapters');
        if (!heading) fail('the title cannot be empty');
        title = heading;
        introStart = token.map[1];
      } else if (token.tag === 'h2') {
        if (!title) fail('add an H1 title before the chapters');
        if (!heading || !id) fail('chapter headings must have a nonempty title and slug');
        if (!chapters.length) introEnd = token.map[0];
        chapter = { id, title: heading, notes: [] };
        chapters.push(chapter);
      } else {
        fail('use H2 headings for chapters, not deeper headings');
      }
    }
    if (token.type !== 'list_item_open') continue;
    if (!chapter) fail('put note bullets under an H2 chapter heading');
    // A flat bullet containing exactly one wikilink keeps the outline unambiguous.
    const paragraph = tokens[index + 1];
    const inline = tokens[index + 2];
    const match = inline?.type === 'inline'
      && /^\[\[([^\]|#\n]+)(?:\|([^\]\n]+))?\]\]$/.exec(inline.content.trim());
    if (token.level !== 1 || tokens[index - 1]?.type === 'ordered_list_open'
      || paragraph?.type !== 'paragraph_open' || !match
      || tokens[index + 3]?.type !== 'paragraph_close'
      || tokens[index + 4]?.type !== 'list_item_close') {
      fail('each course bullet must contain only [[noteId|optional label]]');
    }
    const target = match[1].trim();
    const alias = match[2]?.trim();
    if (!target || (match[2] !== undefined && !alias)) fail('note targets and explicit labels cannot be empty');
    const note = vault.resolveNote(target, course.id);
    if (!note || !vault.notes.has(note.id)) {
      warn(`omitted unavailable reference: ${target}`);
      continue;
    }
    if (note.id === 'Base Note' || note.id === course.id) {
      warn(`omitted navigation note: ${note.id}`);
      continue;
    }
    if (seen.has(note.id)) {
      warn(`omitted duplicate note: ${note.id}`);
      continue;
    }
    seen.add(note.id);
    chapter.notes.push({ id: note.id, title: alias || note.title });
  }
  if (!title) fail('add an H1 title');
  const introduction = lines.slice(introStart, introEnd).join('\n').trim();
  return { title, ...(introduction ? { introduction } : {}), chapters };
}
