import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateMailEnv } from "@/lib/env/mail";
import { captureDirectory, captureFile, captureMail } from "@/modules/identity/mail-capture";
import { getVerificationMailer, sendAuthLink } from "@/modules/identity/verification-mail";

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
  vi.stubEnv("MAIL_TRANSPORT", undefined);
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
      subject: "Verify your DevAxis email",
      text:
        "Enter this code on the DevAxis Team invitations page. It expires in 15 minutes.\n\n" +
        message.code +
        "\n\nIf you did not request this code, ignore this email.",
    });
  });

  it.each([
    [
      "verify",
      "Verify your DevAxis email",
      "Use this link to verify your DevAxis email and set your password. It expires in 24 hours.",
    ],
    [
      "reset",
      "Reset your DevAxis password",
      "Use this link to reset your DevAxis password. It expires in 30 minutes.",
    ],
  ] as const)(
    "sends one %s link with its lifetime and safety advice",
    async (kind, subject, instruction) => {
      const link =
        "https://app.example.test/" +
        (kind === "verify" ? "verify-email" : "reset-password") +
        "#token=example";
      fetchMock.mockResolvedValue(Response.json({ id: "fixture-email-id" }));
      await sendAuthLink(message.to, kind, link);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
        from: sender,
        to: [message.to],
        subject,
        text:
          instruction + "\n\n" + link + "\n\nIf you did not request this link, ignore this email.",
      });
    },
  );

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

it("uses the server port for the capture directory", () => {
  const prefix = `/tmp/devws-mail-${process.getuid!()}`;
  const server = "http://localhost:3200";
  expect(captureDirectory(server)).toBe(`${prefix}-3200`);
  expect(captureDirectory("http://localhost:3300")).toBe(`${prefix}-3300`);
  expect(captureDirectory(server)).toBe(`${prefix}-3200`);
  expect(captureDirectory("http://localhost")).toBe(`${prefix}-80`);
  expect(captureDirectory("https://localhost")).toBe(`${prefix}-443`);
});

it("captures the last link for an address without opening a network connection", async () => {
  const address = "http://localhost:3000";
  const filename = captureFile(captureDirectory(address), "reset", message.to);
  try {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("DEVWS_DEPLOYMENT", undefined);
    vi.stubEnv("AUTH_TRUSTED_PROXY", "none");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    vi.stubEnv("BETTER_AUTH_URL", address);
    vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", undefined);
    vi.stubEnv("MAIL_TRANSPORT", "capture");
    await sendAuthLink(message.to, "reset", "first");
    await sendAuthLink(message.to, "reset", "last");
    expect(await readFile(filename, "utf8")).toBe("last");
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
    expect((await stat(captureDirectory(address))).mode & 0o777).toBe(0o700);
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    await rm(filename, { force: true });
  }
});

it("rejects links in any directory component and unsafe capture permissions", async () => {
  const parent = await mkdtemp(join(tmpdir(), "devws-capture-test-"));
  const target = join(parent, "target");
  const link = join(parent, "link");
  try {
    await mkdir(target, { mode: 0o700 });
    await symlink(target, link, "dir");
    for (const directory of [link, join(link, "mail")]) {
      await expect(captureMail(directory, "verify", message.to, "synthetic")).rejects.toThrow(
        "Unsafe mail capture directory",
      );
      expect(await readdir(target)).toEqual([]);
    }
    await chmod(target, 0o755);
    await expect(captureMail(target, "verify", message.to, "synthetic")).rejects.toThrow(
      "Unsafe mail capture directory",
    );
    expect(await readdir(target)).toEqual([]);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it.each([
  { DEVWS_DEPLOYMENT: "production" },
  { VERCEL_ENV: "production" },
  { VERCEL: "1" },
  { AUTH_TRUSTED_PROXY: "vercel" },
  { TRUSTED_PROXY_HOPS: "1" },
  { BETTER_AUTH_URL: "https://public.example.invalid" },
])("rejects explicit capture with incompatible settings %j", (override) => {
  expect(() =>
    validateMailEnv({
      MAIL_TRANSPORT: "capture",
      BETTER_AUTH_URL: "http://localhost:3000",
      ...override,
    }),
  ).toThrow(/MAIL_TRANSPORT=capture/);
});

it.each(["localhost", "127.0.0.1", "[::1]"])(
  "requires an explicit capture setting on %s",
  (host) => {
    const BETTER_AUTH_URL = `http://${host}:3000`;
    expect(() => validateMailEnv({ BETTER_AUTH_URL, EMAIL_CAPTURE_DIR: "/tmp/unused" })).toThrow(
      /must be resend/,
    );
    expect(() => validateMailEnv({ BETTER_AUTH_URL, MAIL_TRANSPORT: "capture" })).not.toThrow();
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
