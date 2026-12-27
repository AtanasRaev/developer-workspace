import { setTimeout as sleep } from "node:timers/promises";
import { HERDR_MAX_BATCH } from "@devws/contracts/herdr-values";
import {
  compareAgents,
  normalizeAgent,
  type AgentObservation,
  type Provider,
} from "./agent-observation.ts";
import type { AgentProvider } from "./agent-provider.ts";
import { CliError } from "./error.ts";
import { CoreReadError } from "./herdr-core-contract.ts";
import { readRules } from "./herdr-project-rules.ts";
import { checkCoreEndpoint } from "./herdr-core-ipc.ts";
import { HerdrCoreProvider, type defaults } from "./herdr-core-reader.ts";
import { parseAgentList, parsePong, type InventoryAgent } from "./herdr-discovery-contract.ts";
import { HerdrDelivery, type HerdrDestination } from "./herdr-delivery.ts";
import { lockHerdrEndpoint } from "./herdr-endpoint-lock.ts";
import type { HerdrEvent } from "./herdr-event-contract.ts";
import { parseLocalObservation, type HookResult, type LocalObservation } from "./herdr-hooks.ts";
import { endpointIdentity, exchangeHerdr } from "./herdr-ipc.ts";
import { SessionError, SessionWriteError } from "./herdr-sessions.ts";
import { HerdrLocalState, type HerdrSelection } from "./herdr-local-state.ts";

type Sample = Omit<AgentObservation, "order" | "observedAt" | "observationId">;
type Approval = NonNullable<ReturnType<HerdrLocalState["approval"]>>;
export type Clock = {
  now: () => number;
  monotonicNow: () => number;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
};
type Health = "off" | "stale" | "current" | "confirmation-required" | "error";
type Occupant = {
  status: AgentObservation["status"];
  sessionId: string;
  slot?: string;
  identity: string;
  hints: Set<AgentObservation["status"]>;
};

export function occupantIdentity({
  workspace_id,
  terminal_id,
  agent,
  agent_session,
}: InventoryAgent) {
  const reference = agent_session
    ? [agent_session.source, agent_session.agent, agent_session.kind, agent_session.value]
    : null;
  return JSON.stringify([workspace_id, terminal_id, agent ?? null, reference]);
}

function isReadFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === "HERDR_READ_FAILED" || error.message === "HERDR_PROVIDER_ERROR")
  );
}

const clock: Clock = {
  now: Date.now,
  monotonicNow: () => performance.now(),
  wait: (ms, signal) => sleep(ms, undefined, { signal }),
};
const clockChangeMs = 1_000;
const activeDirectories = new Set<string>();
const refreshMs = 30_000;
export class LostApprovalError extends CliError {}
const lostApproval = "This run lost its approval. Use a separate --state directory for each run.";
const hookTimeoutMs = 5_000;

export class HerdrConnector implements AgentProvider {
  readonly #provider: Provider;
  readonly #coreLimits?: Partial<typeof defaults>;
  readonly #notice?: (message: string) => void;
  #failure?: CliError;
  #state: HerdrLocalState;
  #directory: string;
  #clock: Clock;
  #health: Health = "off";
  #confirmation?: { id: string; identity?: string };
  #running?: Approval;
  #controller?: AbortController;
  #task?: Promise<void>;
  #closed = false;
  #delivery?: HerdrDelivery;
  readonly #shareHooks: boolean;
  #offerHook?: (observation: LocalObservation) => Promise<HookResult>;
  #maintenance: ReturnType<typeof setInterval>;

  constructor(
    directory: string,
    options: {
      provider?: Provider;
      coreLimits?: Partial<typeof defaults>;
      notice?: (message: string) => void;
      clock?: Clock;
      limits?: ConstructorParameters<typeof HerdrLocalState>[2];
      destination?: HerdrDestination;
      shareHooks?: boolean;
      onDeliveryBlocked?: (status: 401 | 403) => void;
    } = {},
  ) {
    if (activeDirectories.has(directory)) throw new Error("HERDR_CONNECTOR_ACTIVE");
    this.#provider = options.provider ?? "herdr";
    this.#coreLimits = options.coreLimits;
    this.#notice = options.notice;
    this.#directory = directory;
    this.#clock = options.clock ?? clock;
    this.#state = new HerdrLocalState(
      directory,
      () => Math.max(this.#clock.now(), this.#delivery?.minimumObservationTime ?? 0),
      options.limits,
      this.#provider,
    );
    this.#shareHooks = options.shareHooks === true;
    if (options.destination) {
      this.#delivery = new HerdrDelivery(
        options.destination,
        this.#state,
        this.#clock,
        options.onDeliveryBlocked,
      );
    }
    activeDirectories.add(directory);
    this.#maintenance = setInterval(() => {
      try {
        this.pending();
      } catch {
        /* pending() stops collection on a state error. */
      }
    }, refreshMs);
    this.#maintenance.unref();
  }

  get health(): Health {
    return this.#health;
  }

  async observeHook(value: unknown): Promise<HookResult> {
    const observation = parseLocalObservation(value);
    if (!observation) return "invalid";
    if (!this.#shareHooks || this.#health === "off" || this.#closed) return "off";
    try {
      return (await this.#offerHook?.(observation)) ?? "unavailable";
    } catch {
      return "unavailable";
    }
  }

  // Call only after explicit local confirmation of this endpoint and scope.
  approve(selection: HerdrSelection): void {
    this.#requireOpen();
    let identity: string | undefined;
    if (this.#provider === "herdr-core") {
      if (selection.scope !== "session") throw new CliError("herdr-core reads this machine only.");
      checkCoreEndpoint(selection.endpoint);
    } else identity = endpointIdentity(selection.endpoint);
    this.#cancel();
    try {
      const current = this.#state.approval();
      const scope = selection.scope === "session" ? "session" : [...selection.scope].sort();
      const approval =
        current?.endpoint === selection.endpoint &&
        JSON.stringify(scope) === JSON.stringify(current.scope)
          ? current
          : this.#state.approve(selection);
      this.#running = undefined;
      this.#confirmation = { id: approval.id, identity };
      this.#health = "stale";
    } catch (error) {
      this.#health = "error";
      throw error;
    }
  }

  async start(): Promise<void> {
    this.#requireOpen();
    if (this.#controller && !this.#controller.signal.aborted) return;
    await this.#task;
    this.#requireOpen();
    if (this.#controller && !this.#controller.signal.aborted) return;
    try {
      const approval = this.#state.approval();
      const confirmation = this.#confirmation;
      if (confirmation && confirmation.id !== approval?.id)
        throw new LostApprovalError(lostApproval);
      if (!approval) return;
      if (!confirmation && approval.scope !== "session") {
        this.#state.begin(approval, false);
        this.#health = "confirmation-required";
        return;
      }
      const controller = new AbortController();
      const release = lockHerdrEndpoint(approval.endpoint);
      this.#controller = controller;
      this.#running = approval;
      this.#confirmation = undefined;
      this.#health = "stale";
      this.#failure = undefined;
      this.#task = this.#run(approval, confirmation?.identity, controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            this.#health = "error";
            if (error instanceof CliError) this.#failure = error;
            if (error instanceof SessionWriteError) {
              try {
                if (!this.#state.permits(approval))
                  this.#failure = new LostApprovalError(lostApproval, { cause: error });
              } catch {
                // An unreadable approval does not prove withdrawal. Keep the write error.
              }
            }
          }
        })
        .finally(() => {
          controller.abort();
          release();
        });
    } catch (error) {
      this.#health = "error";
      throw error;
    }
  }

  async finished(): Promise<void> {
    await this.#task;
    if (this.#failure) throw this.#failure;
  }

  pending() {
    this.#requireOpen();
    try {
      const approval = this.#state.approval();
      return approval ? this.#state.queue(approval) : [];
    } catch (error) {
      this.#cancel();
      this.#health = "error";
      throw error;
    }
  }

  stop(): void {
    this.#requireOpen();
    this.#cancel();
    try {
      // A signal can arrive after another run has replaced this approval.
      if (!this.#state.stop(this.#running)) {
        this.#failure = new LostApprovalError(lostApproval);
        return;
      }
      this.#running = undefined;
    } catch (error) {
      this.#health = "error";
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#maintenance);
    this.#cancel();
    await this.#task;
    activeDirectories.delete(this.#directory);
  }

  #requireOpen() {
    if (this.#closed) throw new Error("HERDR_CONNECTOR_CLOSED");
  }

  #cancel() {
    this.#controller?.abort();
    this.#confirmation = undefined;
    this.#health = "off";
  }

  async #run(confirmed: Approval, confirmedIdentity: string | undefined, signal: AbortSignal) {
    const approval = this.#delivery?.begin(confirmed) ?? confirmed;
    const permitted = () => {
      if (signal.aborted) return false;
      if (!this.#state.permits(approval)) {
        throw new LostApprovalError(lostApproval);
      }
      return true;
    };
    let delay = 250;
    let wall = this.#clock.now();
    let monotonic = this.#clock.monotonicNow();
    let clockGap = false;
    let rolledBack = false;
    const takeRollback = () => {
      const result = rolledBack;
      rolledBack = false;
      return result;
    };
    const clockChanged = () => {
      const nextWall = this.#clock.now();
      const nextMonotonic = this.#clock.monotonicNow();
      const drift = nextWall - wall - (nextMonotonic - monotonic);
      rolledBack ||= drift < -clockChangeMs;
      clockGap ||= Math.abs(drift) > clockChangeMs;
      wall = nextWall;
      monotonic = nextMonotonic;
      return clockGap;
    };
    const reconcileClockChange = () => {
      this.#delivery?.interrupt(true);
      this.#state.discardUnacknowledged(approval);
      clockGap = false;
    };
    this.#state.begin(approval, true);
    await this.#delivery?.prepare(approval, this.#provider, signal);
    if (!permitted()) return;
    if (this.#provider === "herdr-core") {
      return this.#observeCore(
        approval,
        signal,
        permitted,
        clockChanged,
        reconcileClockChange,
        takeRollback,
      );
    }
    while (permitted()) {
      if (clockChanged()) reconcileClockChange();
      const baseline = () => {
        delay = 250;
      };
      const segment = new AbortController();
      const segmentSignal = AbortSignal.any([signal, segment.signal]);
      let providerRejected = false;
      try {
        const identity = endpointIdentity(approval.endpoint);
        if (confirmedIdentity && identity !== confirmedIdentity)
          throw new Error("HERDR_ENDPOINT_CHANGED");
        const connection = {
          endpoint: approval.endpoint,
          identity,
          signal: segmentSignal,
          permitted,
        };
        parsePong(await exchangeHerdr(connection, "ping"));
        await this.#observe(
          connection,
          segment,
          approval,
          baseline,
          clockChanged,
          reconcileClockChange,
        );
      } catch (error) {
        if (error instanceof SessionWriteError) throw error;
        if (!permitted()) break;
        if (error instanceof SessionError) throw error;
        providerRejected = error instanceof Error && error.message === "HERDR_PROVIDER_ERROR";
        if (
          error instanceof Error &&
          (error.message === "HERDR_UNSUPPORTED_VERSION" ||
            error.message === "HERDR_MALFORMED_REPLY" ||
            error.message === "HERDR_TOO_MANY_AGENTS" ||
            error.message === "HERDR_LOCAL_STATE_UNAVAILABLE")
        )
          throw error;
      } finally {
        segment.abort();
        this.#offerHook = undefined;
        this.#delivery?.interrupt();
      }
      // An acknowledged subscription can fail after exchangeHerdr has resolved.
      if (segment.signal.reason instanceof SessionError) throw segment.signal.reason;
      if (!permitted()) break;
      if (clockChanged()) reconcileClockChange();
      this.#health = "stale";
      this.#state.queue(approval, [{ kind: "gap" }]);
      if (approval.scope !== "session" && !providerRejected) {
        // A path, socket metadata, and the version do not prove continuity after stream loss.
        this.#health = "confirmation-required";
        return;
      }
      if (approval.scope === "session") confirmedIdentity = undefined;
      await this.#wait(delay, signal);
      delay = Math.min(delay * 2, 8_000);
    }
    if (!signal.aborted) this.#health = "off";
  }

  async #observeCore(
    approval: Approval,
    signal: AbortSignal,
    permitted: () => boolean,
    clockChanged: () => boolean,
    reconcileClockChange: () => void,
    takeRollback: () => boolean,
  ) {
    // Legacy IDs last only for this run.
    let signature = "";
    const sessions = new Map<string, string>();
    let previous = new Map<string, AgentObservation["status"]>();
    let retries = new Map<string, number>();
    let refresh = refreshMs;
    let first = true;
    let warned = false;
    const reader = new HerdrCoreProvider(approval.endpoint, {
      projects: () => {
        if (!this.#delivery?.supportsProjects) return;
        try {
          const rules = readRules(this.#state);
          if (rules) return { rules };
        } catch {
          // A rule file is optional. Never report its path or contents.
        }
        if (!warned)
          this.#notice?.(
            "Project rules are missing or unavailable. Monitoring continues without project proposals.",
          );
        warned = true;
      },
      limits: this.#coreLimits,
      durable: () => {
        const book = this.#delivery?.sessions;
        if (book)
          return {
            key: book.key,
            owners: book.owners,
            finished: (slot) => {
              signature = "";
              book.finish(slot, approval);
            },
          };
      },
      now: () => this.#clock.now(),
      takeRollback,
      refreshIn: () => refresh,
      beforeConnect: permitted,
      beforeList: () => {
        if (clockChanged()) reconcileClockChange();
      },
      onGap: async () => {
        this.#health = "stale";
        this.#delivery?.interrupt(true);
        this.#state.queue(approval, [{ kind: "gap" }]);
        this.#notice?.(
          first
            ? "herdr-core does not answer. Check that it is running. Retrying after a connection gap."
            : "herdr-core connection gap. Waiting for a new reading.",
        );
      },
      onReading: async ({ readings, proposals }, segment): Promise<void> => {
        permitted();
        first = false;
        const book = this.#delivery?.sessions;
        book?.rememberReports(approval, readings);
        if (clockChanged()) {
          // A reading across a clock change has no reliable observation time.
          reconcileClockChange();
          refresh = 0;
          return;
        }
        this.#delivery?.beforeInventory();
        const pending = new Map<string, number>();
        for (const reading of readings)
          if (book ? book.uncertain(reading) : !reading.session)
            pending.set(reading.slot, (retries.get(reading.slot) ?? 0) + 1);
        retries = pending;
        const retry = [...pending.values()].some((count) => count <= 2);
        // A retry can change the inventory even when the provider repeats the same list.
        const next = book ? JSON.stringify([readings, [...pending].filter(([, n]) => n <= 2)]) : "";
        if (
          book &&
          this.#delivery?.reconciled(next === signature && !book.plan().endedSessionIds.length)
        ) {
          refresh = retry ? 0 : refreshMs;
          return;
        }
        signature = next;
        book?.startInventory();
        const current = new Map<string, AgentObservation["status"]>();
        const inventory: Sample[] = [];
        for (const reading of readings) {
          const { slot, session, agentType, status } = reading;
          if (pending.has(slot)) {
            // Carry only an acknowledged state. Other places still advance on this list.
            const held = book?.retry(slot, pending.get(slot)! <= 2);
            if (held) {
              current.set(held.agentSessionId, held.status);
              inventory.push({ provider: "herdr-core", ...held });
            }
            continue;
          }
          const durable = book?.identify(reading);
          const agentSessionId =
            durable?.agentSessionId ?? (session && sessions.get(session)) ?? crypto.randomUUID();
          if (!book && session) sessions.set(session, agentSessionId);
          current.set(agentSessionId, status);
          const sample = {
            provider: "herdr-core",
            agentSessionId,
            agentType,
            status,
            ...durable,
          } as const;
          inventory.push(sample);
        }
        if (inventory.length > HERDR_MAX_BATCH) {
          throw new CoreReadError(
            `More than ${HERDR_MAX_BATCH} agents have process proof. Collection stopped.`,
          );
        }
        // As for Herdr panes, a changed set requires a complete replacement baseline.
        if (
          current.size !== previous.size ||
          inventory.some(({ agentSessionId }) => !previous.has(agentSessionId))
        ) {
          this.#delivery?.inventoryChanged();
        }
        // A slot must not determine a replacement session's position in a submission.
        inventory.sort((a, b) => a.agentSessionId.localeCompare(b.agentSessionId));
        const changes = inventory.filter(
          ({ agentSessionId, status }) => previous.get(agentSessionId) !== status,
        );
        previous = current;
        const records = this.#state.queue(approval, changes);
        if (this.#health !== "current") this.#notice?.("Reading herdr-core on this machine.");
        this.#health = "current";
        await this.#delivery?.deliver(
          approval,
          records,
          inventory,
          segment,
          () => permitted() && !clockChanged(),
          proposals,
        );
        refresh = Math.min(refreshMs, this.#delivery?.baselineRetryDelay ?? refreshMs);
        if (clockChanged() || retry) refresh = 0;
      },
    });
    const stop = () => reader.stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await reader.start();
      await reader.finished();
    } finally {
      signal.removeEventListener("abort", stop);
      await reader.close();
    }
  }

  async #observe(
    connection: Parameters<typeof exchangeHerdr>[0],
    segment: AbortController,
    approval: Approval,
    baseline: () => void,
    clockChanged: () => boolean,
    reconcileClockChange: () => void,
  ) {
    const { signal, permitted, identity, endpoint } = connection;
    const sessionScope = approval.scope === "session";
    const workspaces = new Set(sessionScope ? [] : approval.scope);
    const inScope = (id: string) => sessionScope || workspaces.has(id);
    const occupants = new Map<string, Occupant>();
    let signature = "";
    let lifecycleRevision = 0;
    let dirty = false;
    let wake: AbortController | undefined;
    let paneStream: AbortController | undefined;
    let statusPanes: string[] = [];
    let resubscribeRequired = false;
    let statusGap = false;
    let retryMs = 250;
    let upload: AbortController | undefined;
    let deliveryBoundary = false;
    let pendingHook:
      { run: (nextInventoryAt: number) => Promise<boolean>; cancel: () => void } | undefined;
    const hookPermitted = () =>
      !signal.aborted &&
      permitted() &&
      checkContinuity() &&
      this.#health === "current" &&
      endpointIdentity(endpoint) === identity;
    this.#offerHook = async ({ agentSessionId, status }) => {
      if (!permitted()) return "off";
      const delivery = this.#delivery;
      if (!delivery?.canAuthorizeHint || !hookPermitted()) return "unavailable";
      const entry = [...occupants].find(([, { sessionId }]) => sessionId === agentSessionId);
      if (!entry) return "unavailable";
      const [paneId, occupant] = entry;
      if (occupant.status === status || occupant.hints.has(status)) return "duplicate";
      if (pendingHook) return "unavailable";

      return new Promise<HookResult>((resolve) => {
        const request = new AbortController();
        const deadline = this.#clock.monotonicNow() + hookTimeoutMs;
        const finish = (result: HookResult) => {
          if (request.signal.aborted) return;
          pendingHook = undefined;
          signal.removeEventListener("abort", cancel);
          request.abort();
          resolve(result);
        };
        const cancel = () => finish(this.#controller?.signal.aborted ? "off" : "unavailable");
        pendingHook = {
          cancel,
          run: async (nextInventoryAt) => {
            try {
              const authorizationDeadline = Math.min(deadline, nextInventoryAt);
              const stillCurrent = () =>
                !request.signal.aborted &&
                this.#clock.monotonicNow() < authorizationDeadline &&
                hookPermitted() &&
                occupants.get(paneId)?.sessionId === agentSessionId;
              if (!stillCurrent()) return false;
              const current = occupants.get(paneId)!;
              if (current.status === status || current.hints.has(status)) {
                finish("duplicate");
                return false;
              }
              if (authorizationDeadline < deadline) {
                void this.#wait(
                  authorizationDeadline - this.#clock.monotonicNow(),
                  request.signal,
                ).then(cancel, cancel);
              }
              if (
                (await delivery.authorizeHint(approval, request.signal, stillCurrent)) &&
                stillCurrent()
              ) {
                current.hints.add(status);
                finish("accepted");
                return true;
              }
            } catch (error) {
              if (error instanceof SessionError) throw error;
              if (error instanceof Error && error.message === "HERDR_LOCAL_STATE_UNAVAILABLE")
                throw error;
              // Endpoint checks can fail if the local endpoint is replaced.
            } finally {
              cancel();
            }
            return false;
          },
        };
        signal.addEventListener("abort", cancel, { once: true });
        void this.#wait(hookTimeoutMs, request.signal).then(cancel, cancel);
        wake?.abort();
      });
    };
    const stopStatus = () => {
      paneStream?.abort();
      statusPanes = [];
      resubscribeRequired = false;
    };

    const event = ({ panes, identityBoundary, exited }: HerdrEvent) => {
      checkContinuity();
      const accepted = panes.filter(({ workspaceId }) => inScope(workspaceId));
      if (!accepted.length) return;
      if (identityBoundary) {
        pendingHook?.cancel();
        const book = this.#delivery?.sessions;
        if (!book) upload?.abort();
        if (book)
          for (const { paneId } of accepted) {
            const slot = occupants.get(paneId)?.slot;
            if (!slot) continue;
            if (exited) book.finish(slot, approval);
            else book.forget(slot);
          }
        deliveryBoundary = true;
        this.#health = "stale";
        lifecycleRevision++;
        if (accepted.some(({ paneId }) => statusPanes.includes(paneId))) {
          if (!book) stopStatus();
          else {
            // Keep the live subscription for other panes until the next list.
            // A move invalidates both the old and new addresses.
            statusPanes = statusPanes.filter((id) => !accepted.some(({ paneId }) => paneId === id));
            resubscribeRequired = true;
          }
        }
        for (const { paneId } of accepted) occupants.delete(paneId);
      }
      dirty = true;
      wake?.abort();
    };
    const failed = (error?: unknown) => {
      this.#health = "stale";
      segment.abort(error);
    };
    const markStatusGap = () => {
      this.#health = "stale";
      statusGap = true;
      pendingHook?.cancel();
      upload?.abort();
      wake?.abort();
    };

    const checkContinuity = () => {
      if (clockChanged()) markStatusGap();
      return !statusGap;
    };

    await exchangeHerdr(connection, "lifecycle", { event, failed });
    while (!signal.aborted && permitted()) {
      if (endpointIdentity(endpoint) !== identity) throw new Error("HERDR_ENDPOINT_CHANGED");

      checkContinuity();
      if (statusGap) {
        stopStatus();
        deliveryBoundary = true;
        occupants.clear();
        this.#delivery?.interrupt(true);
        if (clockChanged()) {
          reconcileClockChange();
        } else {
          this.#state.queue(approval, [{ kind: "gap" }]);
        }
        statusGap = false;
        await this.#wait(retryMs, signal);
        retryMs = Math.min(retryMs * 2, 8_000);
        if (signal.aborted || !permitted()) return;
        if (!checkContinuity()) continue;
      }
      const revision = lifecycleRevision;
      dirty = false;
      let agents: InventoryAgent[];
      try {
        agents = parseAgentList(await exchangeHerdr(connection, "agent.list")).filter((agent) =>
          inScope(agent.workspace_id),
        );
      } catch (error) {
        if (signal.aborted || !permitted()) return;
        // A malformed inventory ends the run. A read failure uses the live lifecycle anchor.
        if (!isReadFailure(error)) throw error;
        markStatusGap();
        continue;
      }
      if (signal.aborted || !permitted()) return;
      if (!checkContinuity()) continue;
      if (revision !== lifecycleRevision) {
        // An event during agent.list invalidates only the affected addresses.
        // Never subscribe to a new address from a possibly outdated list.
        if (!this.#delivery?.sessions || !statusPanes.length) continue;
        agents = agents.filter((agent) => statusPanes.includes(agent.pane_id));
      }

      // Even an inventory used only to set up subscriptions can end occupant continuity.
      const current = new Map(agents.map((agent) => [agent.pane_id, agent]));
      for (const [pane, occupant] of occupants) {
        const agent = current.get(pane);
        if (!agent || occupant.identity !== occupantIdentity(agent)) {
          pendingHook?.cancel();
          if (occupant.slot) this.#delivery?.sessions?.forget(occupant.slot);
          occupants.delete(pane);
          deliveryBoundary = true;
        }
      }
      const panes = agents.map((agent) => agent.pane_id).sort();
      if (new Set(panes).size !== panes.length || panes.some((pane) => !pane)) {
        throw new Error("HERDR_MALFORMED_REPLY");
      }
      const resubscribe =
        resubscribeRequired ||
        panes.length !== statusPanes.length ||
        panes.some((pane, i) => pane !== statusPanes[i]);
      if (resubscribe) {
        const subscribed = statusPanes;
        this.#health = "stale";
        pendingHook?.cancel();
        stopStatus();
        // Install the new set, then read a fresh baseline with both subscriptions running.
        if (panes.length) {
          paneStream = new AbortController();
          statusPanes = panes;
          const statusSignal = AbortSignal.any([signal, paneStream.signal]);
          const statusConnection = { ...connection, signal: statusSignal };
          try {
            await exchangeHerdr(statusConnection, panes, { event, failed: markStatusGap });
          } catch (error) {
            if (statusSignal.aborted) continue;
            if (!isReadFailure(error)) throw error;
            markStatusGap();
          }
        }
        // Preserve changes on panes covered by both subscriptions. Only the
        // next list can supply a first reading for a newly subscribed pane.
        if (!this.#delivery?.sessions || !subscribed.length) {
          deliveryBoundary = true;
          continue;
        }
        if (signal.aborted || !permitted()) continue;
        // A second event can arrive while the subscription starts.
        agents = agents.filter(
          ({ pane_id }) => subscribed.includes(pane_id) && statusPanes.includes(pane_id),
        );
      }
      if (endpointIdentity(endpoint) !== identity) throw new Error("HERDR_ENDPOINT_CHANGED");
      if (!checkContinuity()) continue;
      const book = this.#delivery?.sessions;
      this.#delivery?.beforeInventory();
      const next = book
        ? JSON.stringify(agents.map((a) => [occupantIdentity(a), a.agent_status]))
        : "";
      const reconciled =
        book && this.#delivery?.reconciled(!deliveryBoundary && next === signature);
      signature = next;
      if (deliveryBoundary) {
        this.#delivery?.inventoryChanged();
        deliveryBoundary = false;
      }
      const accepted = reconciled
        ? { inventory: [], records: [] }
        : this.#commitInventory(agents, occupants, approval, permitted);
      if (!accepted) return;
      if (!checkContinuity()) continue;
      if (!resubscribe) this.#health = "current";
      baseline();
      retryMs = 250;

      if (this.#delivery && !reconciled) {
        upload = new AbortController();
        const uploadSignal = AbortSignal.any([signal, upload.signal]);
        const uploadPermitted = () =>
          permitted() &&
          !uploadSignal.aborted &&
          checkContinuity() &&
          endpointIdentity(endpoint) === identity;
        await this.#delivery.deliver(
          approval,
          accepted.records,
          accepted.inventory,
          uploadSignal,
          uploadPermitted,
        );
        upload = undefined;
        if (!this.#delivery.canAuthorizeHint) pendingHook?.cancel();
      }

      if (resubscribe) continue;
      const nextInventoryAt =
        this.#clock.monotonicNow() +
        Math.min(refreshMs, this.#delivery?.baselineRetryDelay ?? refreshMs);
      while (
        !dirty &&
        checkContinuity() &&
        !signal.aborted &&
        permitted() &&
        this.#clock.monotonicNow() < nextInventoryAt
      ) {
        if (pendingHook) {
          // Only a reconciled inventory can confirm a state and add an observation.
          if (await pendingHook.run(nextInventoryAt)) break;
          continue;
        }
        wake = new AbortController();
        await this.#wait(
          nextInventoryAt - this.#clock.monotonicNow(),
          AbortSignal.any([signal, wake.signal]),
        );
        wake = undefined;
        if (!pendingHook) break;
      }
    }
  }

  #commitInventory(
    agents: InventoryAgent[],
    occupants: Map<string, Occupant>,
    approval: Approval,
    permitted: () => boolean,
  ) {
    if (!permitted()) return false;
    const normalized = agents.map((agent) => ({ agent, ...normalizeAgent(agent) }));
    normalized.sort(
      (a, b) => compareAgents(a, b) || a.agent.pane_id.localeCompare(b.agent.pane_id),
    );
    const book = this.#delivery?.sessions;
    book?.startInventory();
    const additions: Sample[] = [];
    const inventory: Sample[] = [];
    for (const { agent, agentType, status } of normalized) {
      const identity = occupantIdentity(agent);
      const previous = occupants.get(agent.pane_id);
      // agent.list in protocol 22 has a terminal ID, but no process start or PID.
      const durable = book?.identify({
        slot: book.terminal(agent.terminal_id),
        client: identity,
        session: null,
        agentType,
        since: new Date(this.#clock.now()).toISOString(),
      });
      const same =
        previous?.identity === identity &&
        (!durable || previous.sessionId === durable.agentSessionId);
      if (durable && !same) this.#delivery?.inventoryChanged();
      const sessionId =
        durable?.agentSessionId ?? (same ? previous.sessionId : crypto.randomUUID());
      const changed = !same || previous.status !== status;
      const hints = changed ? new Set<AgentObservation["status"]>() : previous.hints;
      occupants.set(agent.pane_id, { sessionId, identity, status, hints, slot: durable?.slotId });
      const sample = {
        provider: "herdr" as const,
        agentSessionId: sessionId,
        agentType,
        status,
        ...durable,
      };
      inventory.push(sample);
      if (changed) additions.push(sample);
    }
    const records = this.#state.queue(approval, additions);
    return permitted() ? { records, inventory } : undefined;
  }

  async #wait(ms: number, signal: AbortSignal) {
    try {
      await this.#clock.wait(ms, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
}
