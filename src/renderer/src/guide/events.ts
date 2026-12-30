// The practice document has its own module graph, window and event listeners.
export const practicing = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-practice');
export const practiceChapter = practicing ? Number(new URLSearchParams(location.search).get('chapter')) : 0;
export const mobile = import.meta.env.MODE === 'android' || practiceChapter >= 11;

// Only report outcomes, never form values, terminal data or connection IDs.
export const actionEvent = 'nohop:guide-action';
export function guideAction(name: string) {
  document.dispatchEvent(new CustomEvent(actionEvent, { detail: name }));
}
