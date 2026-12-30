"use client";
import { useHerdrVisibility } from "./use-herdr-visibility";

export function HistoryGuard({ userId }: { userId: string }) {
  // Check access on return. Only a document request reads history.
  useHerdrVisibility(userId, "", false, () => {});
  return null;
}
