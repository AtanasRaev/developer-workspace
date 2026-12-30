import { InvoicePage, loadInvoicePage, type InvoiceParams } from "./invoice-page";
import { InvoiceEditor } from "./invoice-editor";

export const metadata = { title: "Invoice · DevAxis" };

export default async function Page({ params }: InvoiceParams) {
  const data = await loadInvoicePage(params, false);
  return (
    <InvoicePage
      data={data}
      actions={
        <a className="underline" href={data.path + "/print#main-content"}>
          Print view
        </a>
      }
    >
      <InvoiceEditor
        initial={data.invoice}
        zone={data.zone}
        today={data.today}
        endpoint={data.endpoint}
        list={data.filtered}
      />
    </InvoicePage>
  );
}
