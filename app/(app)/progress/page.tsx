import { ProgressView } from "../../../components/bupath/progress-view";

/* Plans live in this browser, so the page renders once the browser has loaded them. */
export const instant = false;

export const metadata = { title: "Progress · BUPath" };

export default function Page() {
  return <ProgressView />;
}
