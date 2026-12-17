"use client";

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function getToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
}

export function useMailToken() {
  return useSyncExternalStore(subscribe, getToken, () => null);
}
