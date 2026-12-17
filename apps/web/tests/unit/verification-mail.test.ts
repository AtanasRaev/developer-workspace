import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateMailEnv } from "@/lib/env/mail";
import { captureFile } from "@/modules/identity/mail-capture";
import { getVerificationMailer, sendAuthLink } from "@/modules/identity/verification-mail";

vi.mock("@/lib/env/server", () => ({
  getAuthEnv: () => ({ BETTER_AUTH_URL: "http://localhost:3000" }),
  getDatabaseEnv: () => ({ DATABASE_URL: "postgresql://localhost/app_test" }),
}));

const fetchMock = vi.fn<typeof fetch>();
const key = "re_fixture_key";
const sender = "verification@auth.example.com";
const endpoint = "https://api.resend.com/emails";
const message = { to: "fixture@example.com", code: "synthetic-verification-code" };

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", "resend");
  vi.stubEnv("RESEND_API_KEY", key);
  vi.stubEnv("EMAIL_VERIFICATION_FROM", sender);
  vi.stubEnv("EMAIL_VERIFICATION_MAILPIT_URL", "http://127.0.0.1:8025");
  vi.stubEnv("VERCEL", "1");
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("email verification transport", () => {
  it("sends a single text email to the fixed Resend endpoint", async () => {
    fetchMock.mockResolvedValue(Response.json({ id: "fixture-email-id" }));
    await getVerificationMailer()(message);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe(endpoint);
    expect(options).toMatchObject({
      method: "POST",
      headers: {
        authorization: "Bearer " + key,
        "content-type": "application/json",
        "user-agent": "Developer-Workspace",
      },
      cache: "no-store",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      from: sender,
      to: [message.to],
      subject: "Verify your Developer Workspace email",
      text:
        "Enter this code on the Team invitations page. It expires in 15 minutes.\n\n" +
        message.code,
    });
  });

  it.each([
    ["RESEND_API_KEY", undefined],
    ["RESEND_API_KEY", "wrong-secret-format"],
    ["RESEND_API_KEY", key + "\n"],
    ["EMAIL_VERIFICATION_FROM", undefined],
    ["EMAIL_VERIFICATION_FROM", "invalid sender"],
    ["EMAIL_VERIFICATION_FROM", sender + "\r\n"],
    ["EMAIL_VERIFICATION_TRANSPORT", "unknown"],
    ["EMAIL_VERIFICATION_TRANSPORT", undefined],
  ] as const)("fails closed with an invalid or missing %s", (name, value) => {
    vi.stubEnv(name, value);
    expect(() => getVerificationMailer()).toThrow(
      expect.objectContaining({
        code: "SERVICE_UNAVAILABLE",
        details: [{ path: [], code: "email_verification_transport_unavailable" }],
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not fall back to Mailpit when Resend is selected", () => {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("RESEND_API_KEY", undefined);
    expect(() => getVerificationMailer()).toThrow("The service is not available.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps explicitly configured loopback Mailpit available outside Vercel", async () => {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", undefined);
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

    await getVerificationMailer()(message);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      new URL("http://127.0.0.1:8025/api/v1/send"),
      expect.objectContaining({ headers: { "content-type": "application/json" } }),
    );
  });

  it.each([302, 401, 403, 429, 503])(
    "does not expose a Resend response with status %i",
    async (status) => {
      fetchMock.mockResolvedValue(
        new Response([key, message.to, message.code].join(" "), { status }),
      );
      const delivery = getVerificationMailer()(message);
      await expect(delivery).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
        message: "The service is not available.",
      });
      await expect(delivery).rejects.not.toHaveProperty("cause");
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("does not attach a transport exception with secret data to the API error", async () => {
    fetchMock.mockRejectedValue(new Error([key, message.to, message.code].join(" ")));
    const delivery = getVerificationMailer()(message);
    await expect(delivery).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: "The service is not available.",
    });
    await expect(delivery).rejects.not.toHaveProperty("cause");
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

it("captures the last link for an address without opening a network connection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "devws-capture-test-"));
  try {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", "");
    vi.stubEnv("EMAIL_CAPTURE_DIR", directory);
    const first = "http://localhost:3000/reset-password#token=first";
    const last = "http://localhost:3000/reset-password#token=last";
    await sendAuthLink(message.to, "reset", first);
    await sendAuthLink(message.to, "reset", last);
    const filename = captureFile(directory, "reset", message.to);
    expect(await readFile(filename, "utf8")).toBe(last);
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["DEVWS_DEPLOYMENT", "VERCEL_ENV"])(
  "rejects capture at production startup for %s",
  (name) => {
    expect(() =>
      validateMailEnv({ [name]: "production", EMAIL_CAPTURE_DIR: "/tmp/synthetic-capture" }),
    ).toThrow(/EMAIL_CAPTURE_DIR/);
    expect(() => validateMailEnv({ [name]: "production" })).toThrow(/EMAIL_VERIFICATION_TRANSPORT/);
  },
);

it("sends authentication links through Resend and redacts delivery errors", async () => {
  const link = "http://localhost:3000/verify-email#token=synthetic-link";
  fetchMock.mockRejectedValue(new Error(`${key} ${sender} ${message.to} ${link}`));
  await expect(sendAuthLink(message.to, "verify", link)).rejects.toMatchObject({
    message: "The service is not available.",
  });
  const [url, options] = fetchMock.mock.calls[0]!;
  expect(url).toBe(endpoint);
  expect(JSON.parse(String(options?.body))).toMatchObject({
    from: sender,
    to: [message.to],
    text: expect.stringContaining(link),
  });
});
