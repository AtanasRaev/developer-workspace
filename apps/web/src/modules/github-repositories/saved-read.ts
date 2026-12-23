import "server-only";
import { ApiError } from "@/lib/api/errors";
import { Expired, readWithApp, hasPermission, type Permission } from "./app-provider";
import { fresh, type savedAccess } from "./flow";
import { Paused } from "./installation-limit";
import type { VerifiedRepository } from "./provider";

const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

export async function readSaved<
  T extends {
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
  finish: (value: T | { status: "permission_missing" }) => U | Promise<U>,
  item?: { unavailable: string; permissionMissing: string; replay?: () => Promise<U | undefined> },
): Promise<U> {
  function requireFresh(value: typeof access.first) {
    if (!fresh(value)) throw new Expired();
    if (item && !hasPermission(value.slot.listPermissions!, permission)) {
      access.operation.failure("permission_missing");
      throw conflict(item.permissionMissing);
    }
  }

  async function refresh(before: typeof access.first) {
    const checked = await access.check(before);
    if (checked.accessLost) throw conflict(accessLost);
    return access.current();
  }

  let before = access.first;
  if (!fresh(before)) before = await refresh(before);
  for (let attempt = 0; ; attempt++) {
    try {
      if (!fresh(before)) throw new Expired();
      const result = await readWithApp(
        before.app,
        access.target,
        permission,
        access.operation,
        async () => {
          const gate = await access.current(true);
          if (gate.paused) throw new Paused();
          requireFresh(gate);
        },
        read,
      );
      if (item?.replay) {
        if (result.status === "selected" || result.status === "verified")
          return await finish(result);
        // The other request can have saved this receipt while this lookup failed.
        const receipt = await item.replay();
        if (receipt) return receipt;
      }
      const after = await access.current();
      if (result.status === "temporary_failure") {
        access.operation.report(
          "diagnostic" in result ? result.diagnostic : access.operation.diagnostic(),
        );
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      if (result.status === "recheck") {
        const checked = await refresh(after);
        if (fresh(checked) && !hasPermission(checked.slot.listPermissions!, permission)) {
          access.operation.failure("permission_missing");
          return finish({ status: "permission_missing" });
        }
        if (item && result.itemDenied && fresh(checked)) {
          access.operation.report(result.diagnostic);
          throw conflict(item.unavailable);
        }
        access.operation.report(result.diagnostic);
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      requireFresh(after);
      if (result.status === "permission_missing") access.operation.failure(result.status);
      if (result.status === "unavailable") access.operation.failure("unavailable");
      return finish(result);
    } catch (error) {
      if (!(error instanceof Expired)) throw error;
      if (attempt) {
        access.operation.failure(error);
        throw new ApiError("SERVICE_UNAVAILABLE");
      }
      before = await refresh(await access.current());
    }
  }
}
