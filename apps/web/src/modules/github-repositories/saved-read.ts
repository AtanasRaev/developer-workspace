import "server-only";
import { ApiError } from "@/lib/api/errors";
import { Expired, readWithApp, hasPermission, type Permission } from "./app-provider";
import { fresh, type savedAccess } from "./flow";
import { Paused } from "./installation-limit";
import { workPage, type ListItem, type WorkRow } from "./linked-work";
import type { VerifiedRepository } from "./provider";

const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

export async function readSaved<
  T extends {
    items?: ListItem[];
    status:
      | "listed"
      | "access_lost"
      | "temporary_failure"
      | "permission_missing"
      | "selected"
      | "verified"
      | "unavailable";
  },
  U,
>(
  access: ReturnType<typeof savedAccess>,
  accessLost: string,
  permission: Permission,
  read: (source: VerifiedRepository) => Promise<T>,
  finish: (value: T | { status: "permission_missing" }, work: WorkRow[] | null) => U | Promise<U>,
  item?: { unavailable: string; permissionMissing?: string; create?: boolean },
): Promise<U> {
  const { operation } = access;
  function requireFresh(value: typeof access.first) {
    if (!fresh(value)) throw new Expired();
    if (item?.permissionMissing && !hasPermission(value.slot.listPermissions!, permission)) {
      operation.failure("permission_missing");
      throw conflict(item.permissionMissing);
    }
  }

  async function refresh(before: typeof access.first) {
    const previous = operation.pending;
    const checked = await access.check(before, permission);
    if (checked.accessLost) throw conflict(accessLost);
    const current = await access.current();
    // The current snapshot now decides which grants apply.
    operation.pending = previous;
    return current;
  }

  let before = access.first;
  if (
    !fresh(before) ||
    (item?.permissionMissing && !hasPermission(before.slot.listPermissions!, permission))
  )
    before = await refresh(before);
  for (let attempt = 0; ; attempt++) {
    try {
      requireFresh(before);
      if (permission === "activity" && !hasPermission(before.slot.listPermissions!, permission))
        return finish({ status: "permission_missing" }, null);
      const result = await readWithApp(
        before.app,
        access.target,
        permission,
        operation,
        async () => {
          const gate = await access.current("data");
          if (gate.paused) throw new Paused();
          requireFresh(gate);
        },
        read,
      );
      // A verified create makes its final decision under the save lock.
      if (item?.create && (result.status === "selected" || result.status === "verified"))
        return await finish(result, null);
      if (result.status === "temporary_failure") {
        operation.pending = "diagnostic" in result ? result.diagnostic : operation.diagnostic();
        await access.current();
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      if (result.status === "permission_missing" || result.status === "unavailable")
        operation.failure(result.status);
      // A missing grant can hide the loss of another grant since the last check.
      if (
        result.status === "recheck" ||
        (result.status === "permission_missing" &&
          "mask" in result &&
          (before.slot.listPermissions! & ~result.mask) !== 0)
      ) {
        if (result.status === "recheck") operation.pending = result.diagnostic;
        const current = await access.current("check");
        // Preserve the single retry if access expired during the installation lookup.
        // Activity never retries a read, but still needs to confirm the missing grant.
        if (result.status === "permission_missing" && permission !== "activity" && !fresh(current))
          throw new Expired();
        const checked = await refresh(current);
        if (!fresh(checked)) throw new ApiError("SERVICE_UNAVAILABLE");
        if (!hasPermission(checked.slot.listPermissions!, permission)) {
          operation.failure("permission_missing");
          return finish({ status: "permission_missing" }, null);
        }
        if (item && result.status === "recheck" && result.itemDenied)
          throw conflict(item.unavailable);
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      // An answer that can contain a GraphQL result also checks the pause at the end.
      const page =
        permission === "activity" || "reviews" in result || "details" in result || "ci" in result;
      const final = await access.current(
        page ? "data" : "result",
        workPage("items" in result ? result.items : undefined, access.target.accountId),
      );
      // A limit from the optional query or the token cleanup applies to subsequent calls.
      if (final.paused && !operation.ownPause) throw new ApiError("SERVICE_UNAVAILABLE");
      requireFresh(final);
      return finish(result, final.work);
    } catch (error) {
      if (!(error instanceof Expired)) throw error;
      if (attempt || permission === "activity") {
        operation.failure(error);
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      operation.pending = undefined;
      before = await refresh(await access.current());
    }
  }
}
