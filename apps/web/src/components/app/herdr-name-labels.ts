export const roles: Record<string, string> = {
  UNSPECIFIED: "Unspecified",
  WORKER: "Worker",
  REVIEWER: "Reviewer",
  ORCHESTRATOR: "Orchestrator",
};

export function nameRefusal(code: string, status: number, details = false) {
  const refusals: Record<string, string> = {
    profile_name_taken: "This name is taken. Enter another name or rename the active entry.",
    active_profile_limit: details
      ? "You have 100 active profiles. Archive a profile or choose one from the list."
      : "You have 100 active names. Archive a name before you try again.",
    profile_limit: "You have 500 names. Delete an unused name before you try again.",
    profile_archived: "This name is archived. Choose another name.",
    profile_has_sessions: "You can only archive a name with history. Keep it in the archived list.",
    durable_session_required: "This run is unavailable. Choose a different run.",
    profile_busy_try_again: "The name is busy. Select the same button again.",
    profile_in_use: "Another agent uses this name. Open the agent to check the assignment.",
    stale_suggestion: "The data changed. Check the latest suggestions and try again.",
    stale_profile: details
      ? "The data changed. Check the latest details and try again."
      : "This name changed. Check the list and try again.",
    VALIDATION_ERROR: "Enter a visible name with up to 60 characters.",
  };
  return (
    refusals[code] ??
    (status === 400
      ? refusals.VALIDATION_ERROR!
      : details
        ? "The data changed. Check the latest details and try again."
        : "The data changed. Check the list and try again.")
  );
}
