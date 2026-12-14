/** Replace a container's markup but keep bars, markers and rings animating from
 *  where they were: elements are matched by position, the previous inline
 *  width/height/left (and ring dash) are restored, then the new values are set
 *  next frame so the CSS transition fills them up or down. */
const PROPS = ["width", "height", "left"] as const;

export function setHtml(container: HTMLElement, markup: string): void {
  const before = Array.from(container.querySelectorAll<HTMLElement | SVGElement>("[style*='width'],[style*='height'],[style*='left'],[stroke-dasharray].ringfill"));
  const old = before.map((node) => ({
    tag: node.tagName, cls: node.getAttribute("class") ?? "",
    props: PROPS.map((p) => (node as HTMLElement).style?.getPropertyValue(p) ?? ""),
    dash: node.classList.contains("ringfill") ? node.getAttribute("stroke-dasharray") : null,
  }));
  container.innerHTML = markup;
  if (matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const after = Array.from(container.querySelectorAll<HTMLElement | SVGElement>("[style*='width'],[style*='height'],[style*='left'],[stroke-dasharray].ringfill"));
  const target: { node: Element; props: string[]; dash: string | null }[] = [];
  after.forEach((node, index) => {
    const prev = old[index];
    if (!prev) {
      // First render: grow in from empty.
      const e = node as HTMLElement;
      const w = e.style.getPropertyValue("width"), h = e.style.getPropertyValue("height");
      if (w || h) {
        target.push({ node, props: PROPS.map((p) => e.style.getPropertyValue(p)), dash: null });
        if (w) e.style.setProperty("width", "0"); if (h) e.style.setProperty("height", "0");
      } else if (node.classList.contains("ringfill")) {
        target.push({ node, props: ["", "", ""], dash: node.getAttribute("stroke-dasharray") });
        node.setAttribute("stroke-dasharray", "0 1000");
      }
      return;
    }
    if (prev.tag !== node.tagName || prev.cls !== (node.getAttribute("class") ?? "")) return;
    const now = { props: PROPS.map((p) => (node as HTMLElement).style.getPropertyValue(p)), dash: node.getAttribute("stroke-dasharray") };
    target.push({ node, ...now });
    PROPS.forEach((p, i) => { if (prev.props[i]) (node as HTMLElement).style.setProperty(p, prev.props[i]); });
    const gauge = node.closest(".gauge");
    if (gauge && node.classList.contains("gfill")) {
      const a = parseFloat(prev.props[0]), b = parseFloat(now.props[0]);
      if (Math.abs(a - b) > 0.05) { gauge.setAttribute("data-dir", b > a ? "up" : "down"); window.setTimeout(() => gauge.removeAttribute("data-dir"), 2200); }
    }
    if (prev.dash && node.classList.contains("ringfill")) node.setAttribute("stroke-dasharray", prev.dash);
  });
  void container.offsetWidth;
  requestAnimationFrame(() => {
    for (const t of target) {
      PROPS.forEach((p, i) => { if (t.props[i]) (t.node as HTMLElement).style.setProperty(p, t.props[i]); });
      if (t.dash) t.node.setAttribute("stroke-dasharray", t.dash);
    }
  });
}
