"use client";

import type { InvoiceItem } from "@devws/contracts";
import { useHydrated } from "../use-hydrated";
import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useFinanceDenial } from "../finance-feedback";
import { checkInvoice, snapshot } from "./invoice-read";

export function PrintInvoiceButton({
  endpoint,
  invoice,
}: {
  endpoint: string;
  invoice: InvoiceItem;
}) {
  useEffect(() => {
    if (location.hash === "#main-content" && document.activeElement === document.body)
      document.getElementById("main-content")?.focus();
  }, []);
  const ready = useHydrated();
  const deny = useFinanceDenial("invoice");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  async function print() {
    setBusy(true);
    const result = await checkInvoice(endpoint, invoice.id);
    setBusy(false);
    if (result.kind === "expired" || result.kind === "denied") return deny(result.kind);
    if (result.kind !== "confirmed") return setIssue(result.message);
    if (
      result.invoice.number !== invoice.number ||
      JSON.stringify(snapshot(invoice)) !== JSON.stringify(snapshot(result.invoice))
    )
      return setIssue("The invoice changed elsewhere. Reload the page before you print.");
    setIssue("");
    window.print();
  }
  return (
    <>
      <Button disabled={!ready || busy} onClick={print}>
        Print invoice
      </Button>
      {issue && <p role="alert">{issue}</p>}
    </>
  );
}
