import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  TASK_WRITE_MAX_BODY_BYTES,
  TaskDescription,
  TaskRevision,
  TaskStatus,
  TaskTitle,
} from "@devws/contracts/task-values";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { readBodyBytes } from "@/lib/api/mutation-body";
import { reportProjectFromEnv, reportProjectSchema } from "./report-binding";

const bindingSchema = reportProjectSchema.extend({
  secret: z.string().regex(/^[a-f0-9]{64}$/),
});

const externalId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const reportSchema = z.strictObject({
  externalId,
  title: TaskTitle,
  description: TaskDescription.transform((description) => description || null),
});

const reportStatusSchema = z.strictObject({
  externalId,
  sentAt: z.int().nonnegative(),
  known: z.strictObject({ status: TaskStatus, revision: TaskRevision }).optional(),
});
const statusOwnerId = z.uuid();
const statusRequestMaxAgeSeconds = 300;

export type ReportInput = z.infer<typeof reportSchema>;
export type ReportStatusInput = z.infer<typeof reportStatusSchema>;

async function readSignedRequest<T>(
  request: Request,
  purpose: "report.v1" | `report.status.v1\n${string}`,
  schema: z.ZodType<T>,
  maxBodyBytes: number,
) {
  const binding = bindingSchema.safeParse({
    ...reportProjectFromEnv(process.env),
    secret: process.env.REPORT_INTAKE_SECRET,
  });
  if (!binding.success) throw new ApiError("NOT_FOUND");
  const { workspaceId, projectId, secret } = binding.data;

  const signature = request.headers.get("x-report-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
    throw new ApiError("UNAUTHENTICATED");
  }
  const contentType = request.headers.get("content-type");
  if (
    !contentType ||
    !/^application\/json(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i.test(contentType) ||
    request.headers.has("content-encoding") ||
    new URL(request.url).search
  ) {
    throw new ApiError("VALIDATION_ERROR");
  }
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBodyBytes)) {
    throw new ApiError("VALIDATION_ERROR");
  }
  const bytes = await readBodyBytes(request, maxBodyBytes, 2_500);
  const expected = createHmac("sha256", Buffer.from(secret, "hex"))
    .update(`${purpose}\n${workspaceId}\n${projectId}\n`)
    .update(bytes)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) {
    throw new ApiError("UNAUTHENTICATED");
  }

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
  const input = schema.safeParse(value);
  if (!input.success) throw new ApiError("VALIDATION_ERROR");
  return { target: { workspaceId, projectId }, input: input.data };
}

export async function readReportRequest(request: Request) {
  const { target, input } = await readSignedRequest(
    request,
    "report.v1",
    reportSchema,
    TASK_WRITE_MAX_BODY_BYTES,
  );
  return { target, report: input };
}

export async function readReportStatusRequest(request: Request) {
  const ownerId = statusOwnerId.safeParse(process.env.REPORT_STATUS_SYNC_OWNER_ID);
  if (!ownerId.success) throw new ApiError("NOT_FOUND");
  const owner = ownerId.data.toLowerCase();
  const { target, input } = await readSignedRequest(
    request,
    `report.status.v1\n${owner}`,
    reportStatusSchema,
    1024,
  );
  if (Math.abs(Math.floor(Date.now() / 1000) - input.sentAt) > statusRequestMaxAgeSeconds) {
    throw new ApiError("UNAUTHENTICATED");
  }
  return { target, ownerId: owner, input };
}
