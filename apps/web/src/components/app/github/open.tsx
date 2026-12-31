"use client";

import { useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api/client";
import { GITHUB_DESTINATION } from "@/lib/api/github-destination";

export function OpenGitHub({path, children}: {path:string; children:ReactNode}) {
  const [failed, setFailed] = useState(false);
  async function open() {
    setFailed(false);
    const tab = window.open("about:blank", "_blank");
    if (!tab) return setFailed(true);
    tab.opener = null;
    try {
      const response = await apiFetch(path, {headers:{accept:GITHUB_DESTINATION},redirect:"error"});
      if(response.status === 401) {
        tab.close();
        return window.location.replace("/sign-in");
      }
      if (!response.ok) throw new Error();
      const url = new URL((await response.json()).data.location);
      if (url.origin !== "https://github.com") throw new Error();
      const link = tab.document.createElement("a");
      link.rel="noreferrer";
      link.href=url.href;
      link.click();
    } catch {
      tab.close();
      setFailed(true);
    }
  }
  return <>
    <a href={"#"+path} target="_blank" rel="noreferrer" referrerPolicy="no-referrer" className="w-fit max-w-full wrap-anywhere underline underline-offset-4" onClick={event => {
      event.preventDefault();
      void open();
    }}>{children}</a>
    {failed && <p role="alert">Could not open the saved link.</p>}
  </>;
}
