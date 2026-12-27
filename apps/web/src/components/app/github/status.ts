export const status = {
  verified: "Connected",
  disconnected: "Not connected",
  access_lost: "Access lost",
  binding_changed: "Installation unavailable",
};
export const loss = {
  installation_removed: "The installation was removed.",
  installation_suspended: "GitHub suspended the installation.",
  repository_removed: "The installation no longer has access to this repository.",
  repository_deleted: "The repository was deleted.",
  repository_transferred: "The repository moved to a different account.",
  visibility_changed: "The repository visibility changed. A new access check is required.",
  role_lost: "The GitHub role no longer permits access.",
  owner_changed:
    "The Team Owner changed. The new Owner must disconnect and reconnect the repository.",
  access_denied: "GitHub did not confirm repository access.",
};
export const reason = {
  denied: "Authorization was denied.",
  authorization: "GitHub authorization failed. Start again.",
  provider: "GitHub could not complete the lookup. Try again.",
  limit: "The lookup reached its limit. Check the selection of repositories and installations.",
  permissions: "Check the GitHub App permissions.",
  suspended: "GitHub suspended an installation. Ask the installation owner to check it.",
  below_write: "Ask the repository owner to check your GitHub role.",
};
export const branchWarning =
  "If someone deletes the branch and creates it again with the same name, the link can point to other work.";
