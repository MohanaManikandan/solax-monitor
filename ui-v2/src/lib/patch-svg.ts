/**
 * Shows new chart markup by changing only what differs from what is on the page.
 *
 * A live chart gets a new reading every few seconds. Swapping the whole drawing
 * for each one makes it flash and loses anything the page did to it, so the
 * existing elements are kept: their attributes and text are brought up to date,
 * elements that are no longer needed are removed and new ones are added at the
 * end. The result is always the markup that was asked for.
 *
 * The hover cursor (`[data-cursor]`) is the one exception to matching by
 * position. The page holds on to that element and sets its `transform` and
 * `visibility` itself, so it is kept whatever else appears or goes, and those
 * two attributes are left as the page set them.
 */

/** Attributes the page sets on the hover cursor itself, which a redraw must not undo. */
const CURSOR_OWN = ["transform", "visibility"];

export function patchSvg(box: HTMLElement, markup: string): void {
  const text = markup.trim();
  const template = document.createElement("template");
  template.innerHTML = text;
  const next = template.content.firstElementChild;
  const current = box.firstElementChild;
  if (!next || !current || box.childNodes.length !== 1 || current.tagName !== next.tagName) {
    box.innerHTML = text;
    return;
  }
  // Take the cursor out of both drawings so the labels around it can come and go without moving it.
  const keep = current.querySelector(":scope > [data-cursor]");
  const fresh = next.querySelector(":scope > [data-cursor]");
  keep?.remove();
  fresh?.remove();
  patch(current, next);
  if (keep && fresh) {
    patch(keep, fresh);
    current.appendChild(keep);
  } else if (fresh) {
    current.appendChild(fresh);
  }
}

function patch(from: Element, to: Element): void {
  const cursor = from.hasAttribute("data-cursor") && to.hasAttribute("data-cursor");
  for (const { name, value } of Array.from(to.attributes)) {
    if (cursor && CURSOR_OWN.includes(name)) continue;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
  for (const { name } of Array.from(from.attributes)) {
    if (cursor && CURSOR_OWN.includes(name)) continue;
    if (!to.hasAttribute(name)) from.removeAttribute(name);
  }
  const old = Array.from(from.childNodes);
  const wanted = Array.from(to.childNodes);
  wanted.forEach((node, index) => {
    const have = old[index];
    if (!have) {
      from.appendChild(node);
    } else if (have.nodeType === Node.TEXT_NODE && node.nodeType === Node.TEXT_NODE) {
      if (have.textContent !== node.textContent) have.textContent = node.textContent;
    } else if (have.nodeType === Node.ELEMENT_NODE && node.nodeType === Node.ELEMENT_NODE && (have as Element).tagName === (node as Element).tagName) {
      patch(have as Element, node as Element);
    } else {
      from.replaceChild(node, have);
    }
  });
  for (const extra of old.slice(wanted.length)) from.removeChild(extra);
}
