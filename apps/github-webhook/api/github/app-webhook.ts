import { createAppWebhookHandler, hostedAppRoute } from "../../src/vercel.ts";

export default {
  fetch: createAppWebhookHandler(hostedAppRoute(process.env)),
};
