import { ExportView } from "../../../components/bupath/export-view";

/* Plans live in this browser, so the page renders once the browser has loaded them. */
export const instant = false;

export const metadata = { title: "Export · BUPath" };

export default function Page() {
  return <ExportView />;
}
