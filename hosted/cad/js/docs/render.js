// Renders a docs article (the small Markdown subset the articles use) as DOM nodes. Every piece of
// article text goes in through text nodes, never innerHTML, so an article can hold no markup.
//
// Supported: `#`-`###` headings, paragraphs, `-`/`*` and `1.` lists, ``` fences, `inline code`,
// **bold**, and bare article ids with a hyphen (e.g. lint-out_of_bounds) as links to that article.

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\b[a-z0-9]+(?:[-_][a-z0-9]+)*-[a-z0-9_]+\b)/g;

/**
 * @param {string} text
 * @param {{ ids: Set<string>, open: (id: string) => void }} o
 * @returns {Node[]}
 */
function inline(text, o) {
  /** @type {Node[]} */
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const s = m[0];
    const at = m.index ?? 0;
    let node = null;
    if (s.startsWith('`')) {
      node = document.createElement('code');
      node.textContent = s.slice(1, -1);
    } else if (s.startsWith('**')) {
      node = document.createElement('strong');
      node.textContent = s.slice(2, -2);
    } else if (o.ids.has(s)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cad-gc-doclink';
      b.textContent = s;
      b.addEventListener('click', () => o.open(s));
      node = b;
    }
    if (!node) continue;
    if (at > last) out.push(document.createTextNode(text.slice(last, at)));
    out.push(node);
    last = at + s.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

/**
 * @param {string} body Markdown text of the article (front matter already removed)
 * @param {{ ids: Set<string>, open: (id: string) => void }} o known article ids and how to open one
 * @returns {DocumentFragment}
 */
export function renderArticle(body, o) {
  const frag = document.createDocumentFragment();
  const lines = String(body ?? '').split(/\r?\n/);
  /** @type {HTMLElement | null} */
  let list = null;
  /** @type {string[]} */
  let para = [];
  const flush = () => {
    if (para.length) {
      const p = document.createElement('p');
      p.append(...inline(para.join(' '), o));
      frag.append(p);
    }
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      flush();
      list = null;
      const code = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++]);
      const pre = document.createElement('pre');
      const c = document.createElement('code');
      c.textContent = code.join('\n');
      pre.append(c);
      frag.append(pre);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      list = null;
      // The article title is the panel's h3; headings inside go one and two levels below.
      const e = document.createElement(h[1].length === 1 ? 'h4' : h[1].length === 2 ? 'h4' : 'h5');
      e.append(...inline(h[2].trim(), o));
      frag.append(e);
      continue;
    }
    const li = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const ordered = /^\s*\d+\./.test(line);
      const tag = ordered ? 'OL' : 'UL';
      if (!list || list.tagName !== tag) {
        list = document.createElement(tag.toLowerCase());
        frag.append(list);
      }
      const item = document.createElement('li');
      item.append(...inline(li[1], o));
      list.append(item);
      continue;
    }
    if (!line.trim()) {
      flush();
      list = null;
      continue;
    }
    list = null;
    para.push(line.trim());
  }
  flush();
  return frag;
}
