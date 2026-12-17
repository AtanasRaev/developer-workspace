"use client";

import { Button } from "@/components/ui/button";

export function PrintInvoiceButton() {
  return (
    <Button className="w-fit print:hidden" type="button" onClick={() => window.print()}>
      Print invoice
    </Button>
  );
}
