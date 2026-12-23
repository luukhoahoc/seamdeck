// Scope the stylesheet for a host page that is not ours (Hermes): every rule applies only under
// `.sd-scope`, the page-level rules (`:root`, `html`, `body`) land on `.sd-scope` itself, and the
// narrow-screen rules follow the width of the surface, not of the window.

const SCOPE = ".sd-scope";

/** Split at `sep` outside parentheses and brackets. */
function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  out.push(s.slice(from));
  return out;
}

function scopeSelector(sel) {
  const s = sel.trim();
  const page = /^(:root|html|body)\b/.exec(s);
  if (page) return SCOPE + s.slice(page[0].length);
  if (s === "*") return `${SCOPE}, ${SCOPE} *`;
  return `${SCOPE} ${s}`;
}

/** Top-level rules of `css` as [prelude, body] pairs (body without its braces). */
function rules(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    let depth = 0;
    let j = open;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}" && --depth === 0) break;
    }
    out.push([css.slice(i, open).trim(), css.slice(open + 1, j)]);
    i = j + 1;
  }
  return out;
}

function scopeBlock(css) {
  return rules(css)
    .map(([prelude, body]) => {
      if (prelude.startsWith("@keyframes") || prelude.startsWith("@font-face")) return `${prelude} {${body}}`;
      if (prelude.startsWith("@media") || prelude.startsWith("@supports") || prelude.startsWith("@container")) {
        const at = prelude.replace(/^@media\s*\((max|min)-width/, "@container sd ($1-width");
        return `${at} {\n${scopeBlock(body)}\n}`;
      }
      return `${splitTop(prelude, ",").map(scopeSelector).join(", ")} {${body}}`;
    })
    .join("\n");
}

export function scopeCss(css) {
  return `${SCOPE} { container: sd / inline-size; height: 100%; overflow: auto; }
${scopeBlock(css.replace(/\/\*[\s\S]*?\*\//g, ""))}
${SCOPE} .sd-app { height: 100%; }
`;
}
