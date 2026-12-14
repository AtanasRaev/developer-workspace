import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  TASK_WRITE_MAX_BODY_BYTES,
  TaskDescription,
  TaskTitle,
} from "@devws/contracts/task-values";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { readBodyBytes } from "@/lib/api/mutation-body";

const bindingSchema = z.object({
  workspaceId: z.uuid().transform((id) => id.toLowerCase()),
  projectId: z.uuid().transform((id) => id.toLowerCase()),
  secret: z.string().regex(/^[a-f0-9]{64}$/),
});

const reportSchema = z.strictObject({
  externalId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  title: TaskTitle,
  description: TaskDescription.transform((description) => description || null),
});

export type ReportInput = z.infer<typeof reportSchema>;
export type ReportProject = Omit<z.infer<typeof bindingSchema>, "secret">;

export async function readReportRequest(request: Request) {
  const binding = bindingSchema.safeParse({
    workspaceId: process.env.REPORT_INTAKE_WORKSPACE_ID,
    projectId: process.env.REPORT_INTAKE_PROJECT_ID,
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
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > TASK_WRITE_MAX_BODY_BYTES)) {
    throw new ApiError("VALIDATION_ERROR");
  }
  const bytes = await readBodyBytes(request, TASK_WRITE_MAX_BODY_BYTES, 2_500);
  const expected = createHmac("sha256", Buffer.from(secret, "hex"))
    .update(`report.v1\n${workspaceId}\n${projectId}\n`)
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
  const report = reportSchema.safeParse(value);
  if (!report.success) throw new ApiError("VALIDATION_ERROR");
  return { target: { workspaceId, projectId }, report: report.data };
}
