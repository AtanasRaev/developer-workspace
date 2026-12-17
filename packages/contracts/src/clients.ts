import { z } from "zod";
import { ClientId, ClientName } from "./client-values";
import { ListWorkspacesQuery, WorkspaceIdParams } from "./v1";

export const ClientIdParams = WorkspaceIdParams.extend({ clientId: ClientId });
export const ClientItem = z.object({ id: ClientId, name: z.string() });
export type ClientItem = z.infer<typeof ClientItem>;
export const SaveClientInput = z.strictObject({ name: ClientName });

export const ListClientsQuery = ListWorkspacesQuery;
export type ListClientsQuery = z.infer<typeof ListClientsQuery>;
