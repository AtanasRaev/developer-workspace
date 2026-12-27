/** One local source of agent states. The caller owns its lifetime. */
export interface AgentProvider {
  start(): Promise<void>;
  /** Settles when reading ends. It rejects if reading ended with an error. */
  finished(): Promise<void>;
  stop(): void;
  close(): Promise<void>;
}
