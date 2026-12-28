// Tiny bridge between the "Feedback" buttons (footer, quick settings) and FeedbackHost.
export const OPEN_FEEDBACK_EVENT = 'hcmc-open-feedback';

export function openFeedback(returnFocus = null) {
  window.dispatchEvent(new CustomEvent(OPEN_FEEDBACK_EVENT, { detail: { returnFocus } }));
}
