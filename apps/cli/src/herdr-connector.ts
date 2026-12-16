import { setTimeout as sleep } from "node:timers/promises";
import { compareAgents, normalizeAgent, type AgentObservation } from "./agent-observation.ts";
import { parseAgentList, parsePong, type InventoryAgent } from "./herdr-discovery-contract.ts";
import { HerdrDelivery, type HerdrDestination } from "./herdr-delivery.ts";
import { lockHerdrEndpoint } from "./herdr-endpoint-lock.ts";
import type { HerdrEvent } from "./herdr-event-contract.ts";
import { parseLocalObservation, type HookResult, type LocalObservation } from "./herdr-hooks.ts";
import { endpointIdentity, exchangeHerdr } from "./herdr-ipc.ts";
import { HerdrLocalState, type HerdrSelection } from "./herdr-local-state.ts";

type Approval = NonNullable<ReturnType<HerdrLocalState["approval"]>>;
type Clock = { now: () => number; wait: (ms: number, signal: AbortSignal) => Promise<void> };
type Health = "off" | "stale" | "current" | "confirmation-required" | "error";
type Occupant = {
  status: AgentObservation["status"];
  sessionId: string;
  identity: string;
  hints: Set<AgentObservation["status"]>;
};

function occupantIdentity({ workspace_id, terminal_id, agent, agent_session }: InventoryAgent) {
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

const clock: Clock = { now: Date.now, wait: (ms, signal) => sleep(ms, undefined, { signal }) };
const activeDirectories = new Set<string>();
const refreshMs = 30_000;

export class HerdrConnector {
  #state: HerdrLocalState;
  #directory: string;
  #clock: Clock;
  #health: Health = "off";
  #confirmation?: { id: string; identity: string };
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
      clock?: Clock;
      limits?: ConstructorParameters<typeof HerdrLocalState>[2];
      destination?: HerdrDestination;
      shareHooks?: boolean;
      onDeliveryBlocked?: () => void;
    } = {},
  ) {
    if (activeDirectories.has(directory)) throw new Error("HERDR_CONNECTOR_ACTIVE");
    this.#directory = directory;
    this.#clock = options.clock ?? clock;
    this.#state = new HerdrLocalState(directory, this.#clock.now, options.limits);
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
    const identity = endpointIdentity(selection.endpoint);
    this.#cancel();
    try {
      const current = this.#state.approval();
      const scope = selection.scope === "session" ? "session" : [...selection.scope].sort();
      const approval =
        current?.endpoint === selection.endpoint &&
        JSON.stringify(scope) === JSON.stringify(current.scope)
          ? current
          : this.#state.approve(selection);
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
      if (!approval) return;
      const confirmation = this.#confirmation?.id === approval.id ? this.#confirmation : undefined;
      if (!confirmation && approval.scope !== "session") {
        this.#state.begin(approval, false);
        this.#health = "confirmation-required";
        return;
      }
      const controller = new AbortController();
      const release = lockHerdrEndpoint(approval.endpoint);
      this.#controller = controller;
      this.#confirmation = undefined;
      this.#health = "stale";
      this.#task = this.#run(approval, confirmation?.identity, controller.signal)
        .catch(() => {
          if (!controller.signal.aborted) this.#health = "error";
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
      this.#state.stop();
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
    const permitted = () => !signal.aborted && this.#state.permits(approval);
    let delay = 250;
    this.#state.begin(approval, true);
    while (permitted()) {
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
        await this.#observe(connection, segment, approval, baseline);
      } catch (error) {
        if (!permitted()) break;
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
      if (!permitted()) break;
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

  async #observe(
    connection: Parameters<typeof exchangeHerdr>[0],
    segment: AbortController,
    approval: Approval,
    baseline: () => void,
  ) {
    const { signal, permitted, identity, endpoint } = connection;
    const sessionScope = approval.scope === "session";
    const workspaces = new Set(sessionScope ? [] : approval.scope);
    const inScope = (id: string) => sessionScope || workspaces.has(id);
    const occupants = new Map<string, Occupant>();
    let lifecycleRevision = 0;
    let dirty = false;
    let wake: AbortController | undefined;
    let paneStream: AbortController | undefined;
    let statusPanes: string[] = [];
    let statusGap = false;
    let retryMs = 250;
    let upload: AbortController | undefined;
    let deliveryBoundary = false;
    let pendingHook: (() => Promise<boolean>) | undefined;
    const hookPermitted = () =>
      !signal.aborted &&
      permitted() &&
      this.#health === "current" &&
      endpointIdentity(endpoint) === identity;
    this.#offerHook = async ({ agentSessionId, status }) => {
      if (!permitted()) return "off";
      if (!this.#delivery || this.#delivery.blocked || !hookPermitted()) return "unavailable";
      const occupant = [...occupants.values()].find(
        ({ sessionId }) => sessionId === agentSessionId,
      );
      if (!occupant) return "unavailable";
      if (occupant.status === status || occupant.hints.has(status)) return "duplicate";
      if (pendingHook) return "unavailable";

      return new Promise<HookResult>((resolve) => {
        const cancel = () => resolve(this.#controller?.signal.aborted ? "off" : "unavailable");
        signal.addEventListener("abort", cancel, { once: true });
        pendingHook = async () => {
          try {
            const stillCurrent = () =>
              hookPermitted() && [...occupants.values()].includes(occupant);
            upload = new AbortController();
            const uploadSignal = AbortSignal.any([signal, upload.signal]);
            if (
              (await this.#delivery!.authorizeHint(uploadSignal, stillCurrent)) &&
              stillCurrent()
            ) {
              occupant.hints.add(status);
              resolve("accepted");
              return true;
            }
          } catch {
            // Endpoint checks can fail if the local endpoint is replaced.
          } finally {
            upload = undefined;
            signal.removeEventListener("abort", cancel);
            cancel();
          }
          return false;
        };
        wake?.abort();
      });
    };
    const stopStatus = () => {
      paneStream?.abort();
      statusPanes = [];
    };

    const event = ({ panes, identityBoundary }: HerdrEvent) => {
      const accepted = panes.filter(({ workspaceId }) => inScope(workspaceId));
      if (!accepted.length) return;
      if (identityBoundary) {
        upload?.abort();
        deliveryBoundary = true;
        this.#health = "stale";
        lifecycleRevision++;
        if (accepted.some(({ paneId }) => statusPanes.includes(paneId))) stopStatus();
        for (const { paneId } of accepted) occupants.delete(paneId);
      }
      dirty = true;
      wake?.abort();
    };
    const failed = () => {
      this.#health = "stale";
      segment.abort();
    };

    await exchangeHerdr(connection, "lifecycle", { event, failed });
    while (!signal.aborted && permitted()) {
      if (endpointIdentity(endpoint) !== identity) throw new Error("HERDR_ENDPOINT_CHANGED");

      if (statusGap) {
        stopStatus();
        deliveryBoundary = true;
        occupants.clear();
        this.#state.queue(approval, [{ kind: "gap" }]);
        statusGap = false;
        await this.#wait(retryMs, signal);
        retryMs = Math.min(retryMs * 2, 8_000);
        if (signal.aborted || !permitted()) return;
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
        this.#health = "stale";
        statusGap = true;
        continue;
      }
      if (signal.aborted || !permitted()) return;
      if (revision !== lifecycleRevision || statusGap) continue;

      // Even an inventory used only to set up subscriptions can end occupant continuity.
      const current = new Map(agents.map((agent) => [agent.pane_id, agent]));
      for (const [pane, occupant] of occupants) {
        const agent = current.get(pane);
        if (!agent || occupant.identity !== occupantIdentity(agent)) {
          occupants.delete(pane);
          deliveryBoundary = true;
        }
      }
      const panes = agents.map((agent) => agent.pane_id).sort();
      if (new Set(panes).size !== panes.length || panes.some((pane) => !pane)) {
        throw new Error("HERDR_MALFORMED_REPLY");
      }
      if (panes.length !== statusPanes.length || panes.some((pane, i) => pane !== statusPanes[i])) {
        this.#health = "stale";
        deliveryBoundary = true;
        stopStatus();
        // Install the new set, then read a fresh baseline with both subscriptions running.
        if (panes.length) {
          paneStream = new AbortController();
          statusPanes = panes;
          const statusSignal = AbortSignal.any([signal, paneStream.signal]);
          const statusConnection = { ...connection, signal: statusSignal };
          const statusFailed = () => {
            this.#health = "stale";
            statusGap = true;
            upload?.abort();
            wake?.abort();
          };
          try {
            await exchangeHerdr(statusConnection, panes, { event, failed: statusFailed });
          } catch (error) {
            if (statusSignal.aborted) continue;
            if (!isReadFailure(error)) throw error;
            statusFailed();
          }
        }
        continue;
      }
      if (endpointIdentity(endpoint) !== identity) throw new Error("HERDR_ENDPOINT_CHANGED");
      const accepted = this.#commitInventory(agents, occupants, approval, permitted);
      if (!accepted) return;
      this.#health = "current";
      baseline();
      retryMs = 250;

      if (this.#delivery) {
        if (deliveryBoundary) {
          this.#delivery.interrupt();
          deliveryBoundary = false;
        }
        upload = new AbortController();
        const uploadSignal = AbortSignal.any([signal, upload.signal]);
        const uploadPermitted = () =>
          permitted() && !uploadSignal.aborted && endpointIdentity(endpoint) === identity;
        await this.#delivery.deliver(
          approval,
          accepted.records,
          accepted.inventory,
          uploadSignal,
          uploadPermitted,
        );
        upload = undefined;
      }

      while (!dirty && !statusGap && !signal.aborted && permitted()) {
        if (pendingHook) {
          const authorized = await pendingHook();
          pendingHook = undefined;
          // Only a reconciled inventory can confirm a state and add an observation.
          if (authorized) break;
          continue;
        }
        wake = new AbortController();
        await this.#wait(refreshMs, AbortSignal.any([signal, wake.signal]));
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
    type Sample = Omit<AgentObservation, "order" | "observedAt" | "observationId">;
    const additions: Sample[] = [];
    const inventory: Sample[] = [];
    for (const { agent, agentType, status } of normalized) {
      const identity = occupantIdentity(agent);
      const previous = occupants.get(agent.pane_id);
      const same = previous?.identity === identity;
      const sessionId = same ? previous.sessionId : crypto.randomUUID();
      const changed = !same || previous.status !== status;
      const hints = changed ? new Set<AgentObservation["status"]>() : previous.hints;
      occupants.set(agent.pane_id, { sessionId, identity, status, hints });
      const sample: Sample = { provider: "herdr", agentSessionId: sessionId, agentType, status };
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
