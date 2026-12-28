import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { herdrBaseline, herdrSignal, herdrObservation } from "../fixtures/herdr-monitoring";
import { createTeamWorkspace } from "./users";

export async function populateExport(db: PrismaClient, userId: string) {
  const { id: personalId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const workspaceId = await createTeamWorkspace(db, userId);
  const startsAt = new Date("2025-01-02T00:00:00Z");
  const endsAt = new Date("2025-01-02T01:00:00Z");
  const lastTransitionAt = new Date("2025-01-02T03:01:00Z");
  const reserved = { startsAt: new Date("2025-01-02T03:00:00Z"), endsAt: lastTransitionAt };
  const client = await db.client.create({ data: { workspaceId, name: "Synthetic client" } });
  const teamProject = await db.project.create({
    data: {
      workspaceId,
      clientId: client.id,
      name: "Synthetic Team project",
      creationKey: randomUUID(),
      budgetAmount: "120",
      budgetCurrency: "EUR",
    },
  });
  const personalProject = await db.project.create({
    data: {
      workspaceId: personalId,
      name: "Synthetic Personal project",
      creationKey: randomUUID(),
    },
  });
  const scope = { workspaceId, projectId: teamProject.id };
  const personalScope = { workspaceId: personalId, projectId: personalProject.id };
  const task = await db.task.create({
    data: {
      ...scope,
      creationKey: randomUUID(),
      title: "Synthetic task",
      type: "FEATURE",
      completedAssignees: [{ userId: randomUUID(), name: "Former assignee", extra: "Excluded" }],
      assignment: { create: { userId } },
    },
  });
  await db.projectRate.create({
    data: { ...scope, revision: 1, amount: "12", currency: "EUR", effectiveAt: startsAt },
  });
  const entry = await db.timeEntry.create({
    data: {
      ...scope,
      startsAt,
      endsAt,
      creationKey: randomUUID(),
      billable: true,
      timerUserId: userId,
      priceSegments: {
        create: { startsAt, endsAt, rateAmount: "12", currency: "EUR", rateRevision: 1 },
      },
    },
  });
  const invoice = await db.invoice.create({
    data: {
      ...scope,
      clientId: client.id,
      clientName: client.name,
      projectName: teamProject.name,
      currency: "EUR",
      total: "12",
      dueDate: new Date("2025-02-01"),
      lines: {
        create: {
          sourceEntryId: entry.id,
          sourceRevision: 0,
          startsAt,
          endsAt,
          durationSeconds: 3600n,
          amount: "12",
          rateBreakdown: [
            { hourlyRate: "12.0000", billableSeconds: 3600, amount: "12.00", extra: "Excluded" },
          ],
        },
      },
    },
  });
  await db.invoice.update({
    where: { id: invoice.id },
    data: { number: 1n, finalizedAt: endsAt },
  });
  const payment = await db.invoicePayment.create({
    data: {
      workspaceId,
      invoiceId: invoice.id,
      requestId: randomUUID(),
      paymentDate: endsAt,
      amount: "12",
    },
  });
  await db.invoicePaymentReversal.create({
    data: { workspaceId, invoiceId: invoice.id, paymentId: payment.id },
  });

  await db.projectTimer.create({
    data: { ...personalScope, revision: 1, lastTransitionAt, segments: { create: reserved } },
  });
  await db.teamProjectTimer.create({
    data: { ...scope, userId, revision: 1, lastTransitionAt, segments: { create: reserved } },
  });
  const request = await db.projectTimerRequest.create({
    data: {
      ...scope,
      requestKey: randomUUID(),
      inputRevision: 0,
      action: "start",
      timerUserId: userId,
      memberRequestKey: randomUUID(),
    },
  });
  const session = await db.completedTimerSession.create({
    data: { ...scope, startRequestKey: request.requestKey, stoppedAt: endsAt },
  });
  const link = { creationFingerprint: "a".repeat(64), label: "Synthetic link" };
  await db.projectRepositoryLink.create({
    data: { ...scope, ...link, creationKey: randomUUID(), url: "https://example.test/project" },
  });
  await db.taskPullRequestLink.create({
    data: {
      ...scope,
      ...link,
      taskId: task.id,
      creationKey: randomUUID(),
      url: "https://example.test/project/pull/1",
    },
  });
  await db.projectGitHubRepository.create({
    data: {
      ...scope,
      revision: 1,
      binding: "a".repeat(64),
      repositoryId: "123",
      name: "sample/project",
      verifiedAt: startsAt,
      accessLost: true,
    },
  });
  await db.completedTimerSessionPullRequest.create({
    data: {
      ...scope,
      sessionId: session.id,
      repositoryId: "123",
      repositoryName: "sample/project",
      number: 1n,
      connectionRevision: 1,
      creationKey: randomUUID(),
    },
  });
  await db.projectTerminalToken.create({
    data: {
      ...personalScope,
      userId,
      digest: Buffer.alloc(32, 63),
      createdAt: startsAt,
      expiresAt: new Date(startsAt.getTime() + 2_592_000_000),
    },
  });
  const device = await db.herdrDevice.create({
    data: { workspaceId: personalId, userId, credentialDigest: Buffer.alloc(32, 64) },
  });
  const agentSessionId = randomUUID();
  const baseline = herdrBaseline([agentSessionId]);
  const heartbeat = herdrSignal(baseline, 1);
  const blocked = herdrObservation(
    baseline,
    baseline.observations[0]!,
    2,
    "blocked",
    heartbeat.sentAt,
  );
  for (const submission of [baseline, heartbeat, blocked]) {
    await db.herdrSubmission.create({
      data: {
        workspaceId: personalId,
        deviceId: device.id,
        submissionId: submission.submissionId,
        streamId: submission.streamId,
        sequence: submission.sequence,
        kind: submission.kind,
        sentAt: new Date(submission.sentAt),
        digest: Buffer.alloc(32, 65),
        observations: "observations" in submission ? submission.observations : [],
        gapBeforeBaseline: false,
      },
    });
  }
  await db.herdrAssociation.create({
    data: {
      ...personalScope,
      userId,
      deviceId: device.id,
      streamId: baseline.streamId,
      agentSessionId,
    },
  });
  await db.herdrHistoryDay.create({
    data: {
      workspaceId: personalId,
      deviceId: device.id,
      date: startsAt,
      timeZone: "UTC",
      startAt: startsAt,
      endAt: endsAt,
      sessions: {
        create: {
          agentSessionId,
          streamId: baseline.streamId,
          agentType: "codex",
          durable: false,
          part: 0,
          working: 1000,
          blocked: 0,
          idle: 0,
          done: 0,
          noData: 0,
          finishedTurns: 0,
          attentionEvents: 0,
          observations: 1,
          firstAt: startsAt,
          lastAt: new Date(+startsAt + 1000),
        },
      },
    },
  });
  return { personalId, workspaceId };
}
