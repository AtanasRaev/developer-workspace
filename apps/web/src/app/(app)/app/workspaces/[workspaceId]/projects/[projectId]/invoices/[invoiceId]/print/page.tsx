import { PrintInvoiceButton } from "@/components/app/invoices/print-invoice-button";
import { InvoicePage, loadInvoicePage, type InvoiceParams } from "../invoice-page";
import { InvoiceHeading, InvoiceLines } from "../invoice-document";

export const metadata = { title: "Print invoice · DevAxis" };

export default async function PrintPage({ params }: InvoiceParams) {
  const data = await loadInvoicePage(params, true);
  const { invoice, zone } = data;
  return (
    <InvoicePage
      data={data}
      actions={
        <>
          <a href={data.path} className="underline">
            Back to invoice
          </a>
          <PrintInvoiceButton endpoint={data.endpoint} invoice={invoice} />
        </>
      }
    >
      <InvoiceHeading invoice={invoice} zone={zone} />
      <p className="print:hidden">The print view does not include payments.</p>
      <InvoiceLines invoice={invoice} zone={zone} />
    </InvoicePage>
  );
}
