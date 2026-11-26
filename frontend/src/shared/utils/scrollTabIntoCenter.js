/**
 * Smoothly scrolls a horizontally overflowing tab strip so the selected tab
 * sits centered horizontally (keeping neighbouring tabs visible on both sides)
 * without altering vertical page scroll.
 */
export function scrollTabIntoCenter(container, activeTab, { instant = false } = {}) {
  if (!container || !activeTab) return;
  if (container.scrollWidth <= container.clientWidth) return;

  const containerRect = container.getBoundingClientRect();
  const tabRect = activeTab.getBoundingClientRect();
  const delta =
    (tabRect.left + tabRect.width / 2) -
    (containerRect.left + containerRect.width / 2);
  const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
  const nextLeft = Math.max(0, Math.min(container.scrollLeft + delta, maxScroll));

  if (Math.abs(nextLeft - container.scrollLeft) < 1) return;

  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (typeof container.scrollTo === 'function') {
    container.scrollTo({
      left: nextLeft,
      behavior: instant || reducedMotion ? 'auto' : 'smooth',
    });
  } else {
    container.scrollLeft = nextLeft;
  }
}
