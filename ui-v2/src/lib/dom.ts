/** Builds one element from markup. */
export function html<Element extends HTMLElement = HTMLElement>(markup: string): Element {
  const template = document.createElement("template");
  template.innerHTML = markup.trim();
  return template.content.firstElementChild as Element;
}

/** The element inside `root` that carries `data-b="name"`. */
export function bound<Element extends HTMLElement = HTMLElement>(root: ParentNode, name: string): Element {
  const found = root.querySelector<Element>(`[data-b="${name}"]`);
  if (!found) throw new Error(`no element bound as ${name}`);
  return found;
}

/** The page's rem in pixels, 16 on a laptop and growing on large screens. */
export function remPixels(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A convenience only; the page works without it.
  }
}

export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
