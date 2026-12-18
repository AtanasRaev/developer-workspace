export function billingErrorMessage(status: number) {
  switch (status) {
    case 409:
      return "You already have Pro. Refresh the page to see your current plan.";
    case 429:
      return "Too many billing requests. Wait a minute and try again.";
    case 502:
      return "We could not connect to Stripe. Try again later.";
    case 503:
      return "Billing is unavailable right now. Try again later.";
    default:
      return "We could not open billing. Try again.";
  }
}

const subscriptionStatusLabels: Readonly<Record<string, string>> = {
  active: "Active",
  trialing: "Trialing",
  past_due: "Past due",
  canceled: "Canceled",
  incomplete: "Incomplete",
  incomplete_expired: "Incomplete (expired)",
  unpaid: "Unpaid",
  paused: "Paused",
};

export function subscriptionStatusLabel(status: string | null) {
  return status && Object.hasOwn(subscriptionStatusLabels, status)
    ? subscriptionStatusLabels[status]
    : "Unavailable";
}
