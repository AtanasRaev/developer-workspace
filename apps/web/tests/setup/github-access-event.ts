import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createAppWebhookHandler } from "../../../github-webhook/src/vercel";
import type { Recheck, SaveMerge } from "../../../github-webhook/src/receiver";

export function signedAccessEvent(
  recheck: Recheck,
  saveMerge: SaveMerge = async () => {
    throw new Error("unexpected merge");
  },
) {
  const secret = randomBytes(32);
  const handle = createAppWebhookHandler({ secret, appId: "11", recheck, saveMerge });
  return (event = "installation", action = "suspend", fields = {}, id = randomUUID()) => {
    const body = JSON.stringify({
      action,
      installation: { id: 22, app_id: 11, account: { id: 33 } },
      ...fields,
    });
    return handle(
      new Request("https://receiver.example/api/github/app-webhook", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": id,
          "x-hub-signature-256":
            "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
        },
      }),
    );
  };
}
