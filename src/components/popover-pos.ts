/** Places a fixed-position popover just under its trigger, kept inside the viewport (8px margin). Call when it opens. */
export function placeUnder(trigger: HTMLElement, panel: HTMLElement, gap = 6) {
  const t = trigger.getBoundingClientRect();
  const w = Math.min(panel.offsetWidth || 320, innerWidth - 16);
  const h = panel.offsetHeight;
  const left = Math.min(Math.max(8, t.left), innerWidth - w - 8);
  const below = t.bottom + gap;
  const top = below + h > innerHeight - 8 && t.top - gap - h > 8 ? t.top - gap - h : below;
  Object.assign(panel.style, { position: "fixed", margin: "0", left: `${left}px`, top: `${top}px`, maxWidth: `${innerWidth - 16}px` });
}
