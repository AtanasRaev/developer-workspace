"use client";

import { reloadOnRestore } from "./session-keep-alive";
import { useEffect } from "react";

export function DashboardHistoryRefresh() {
  useEffect(() => {
    window.addEventListener("pageshow", reloadOnRestore);
    return () => window.removeEventListener("pageshow", reloadOnRestore);
  }, []);

  return null;
}
