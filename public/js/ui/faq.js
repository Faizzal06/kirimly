/**
 * FAQ — IntersectionObserver scroll reveal + accordion polish.
 * (Accordion behavior is native <details>; this just wires reveal.)
 */
export function initFaq() {
  if (!('IntersectionObserver' in window)) return;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          observer.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12 }
  );

  // Observe all animate-in elements on the page
  document.querySelectorAll('.animate-in').forEach((el) => observer.observe(el));
}

// Auto-init on landing pages
if (document.body?.dataset.page === 'landing') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFaq);
  } else {
    initFaq();
  }
}
