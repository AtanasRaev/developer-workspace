import { createHostedConfiguration, createVercelWebhookHandler } from "../../src/vercel.ts";

export default {
  fetch: createVercelWebhookHandler(createHostedConfiguration(process.env)),
};
