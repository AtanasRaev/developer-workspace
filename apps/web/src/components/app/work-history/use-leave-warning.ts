import { useCallback, useLayoutEffect } from "react";

export function useLeaveWarning(edited: boolean) {
  const warn = useCallback((event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = true;
  }, []);
  useLayoutEffect(() => {
    if (!edited) return;
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited, warn]);

  return useCallback(() => {
    window.removeEventListener("beforeunload", warn);
    location.reload();
  }, [warn]);
}
