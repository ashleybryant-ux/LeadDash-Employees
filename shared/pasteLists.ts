/**
 * A list copied from a page loses its numbers when it is pasted as plain
 * text: the browser gives "Go to Insurance" where the page showed
 * "1. Go to Insurance". When what was copied holds a numbered or bulleted
 * list, this writes it out as text with the numbers and dashes typed in, the
 * way the message box's own list buttons write them. Anything else returns
 * null and pastes as it always did.
 */
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === "#") {
      const n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITY[k] ?? m;
  });
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "tr", "table", "section", "article"]);

export function listsFromHtml(html: string): string | null {
  if (!/<(ol|ul)[\s>]/i.test(html)) return null;
  const src = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, "");
  const lists: { ol: boolean; n: number }[] = [];
  let out = "";
  let inItem = 0;
  const line = (blank = false) => {
    out = out.replace(/[ \t]+$/, "");
    if (!out) return;
    if (!out.endsWith("\n")) out += "\n";
    if (blank && !out.endsWith("\n\n")) out += "\n";
  };
  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[4] !== undefined) {
      const t = decode(m[4]).replace(/\s+/g, " ");
      if (t.trim() || (out && !/\s$/.test(out))) out += out.endsWith("\n") || !out ? t.replace(/^ /, "") : t;
      continue;
    }
    const close = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (tag === "ol" || tag === "ul") {
      if (close) {
        lists.pop();
        if (!lists.length) line(true);
      } else {
        if (!lists.length) line(true);
        const start = /\bstart\s*=\s*["']?(\d+)/i.exec(m[3]);
        lists.push({ ol: tag === "ol", n: start ? Number(start[1]) - 1 : 0 });
      }
    } else if (tag === "li") {
      if (close) {
        inItem = Math.max(0, inItem - 1);
        continue;
      }
      inItem++;
      line();
      const cur = lists[lists.length - 1];
      const pad = "  ".repeat(Math.max(0, lists.length - 1));
      if (cur?.ol) out += `${pad}${++cur.n}. `;
      else out += `${pad}- `;
    } else if (tag === "br") {
      line();
    } else if (BLOCK.has(tag)) {
      // A paragraph inside a list item stays on the item's line.
      if (!inItem) line(true);
    }
  }
  const text = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text || null;
}
