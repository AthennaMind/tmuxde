/**
 * Scroll `target` into view inside its nearest scrolling ancestor only.
 * `scrollIntoView` moves every ancestor, a box that clips with
 * `overflow: hidden` too, and such a box cannot be scrolled back by touch
 * or wheel. `block` puts the target at the top or the middle of the box.
 * At the top it keeps the target's scroll margin, as `scrollIntoView` does.
 */
export function scrollWithin(
  target: HTMLElement,
  block: "start" | "center",
  behavior: ScrollBehavior = "auto",
): void {
  let box = target.parentElement;
  while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  if (!box) return;
  const offset =
    target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  const room =
    block === "center"
      ? (box.clientHeight - target.offsetHeight) / 2
      : Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  box.scrollTo({ top: Math.max(0, offset - room), behavior });
}
