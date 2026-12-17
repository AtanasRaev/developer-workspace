export const FEEDBACK_CATEGORIES = ["BUG", "IDEA", "OTHER"] as const;
export const FEEDBACK_STATUSES = ["NEW", "TRIAGED", "CLOSED"] as const;

export const MAX_FEEDBACK_MESSAGE_LENGTH = 2000;
export const MAX_FEEDBACK_PATH_LENGTH = 2048;
export const MAX_FEEDBACK_NOTE_LENGTH = 1000;
export const EXPECTED_FEEDBACK_UPDATED_AT_HEADER = "X-Feedback-Updated-At";
