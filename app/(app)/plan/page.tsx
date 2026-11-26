import { PlanView } from "../../../components/bupath/plan-view";

/* Plans live in this browser, so the page renders once the browser has loaded them. */
export const instant = false;

export const metadata = { title: "Plan · BUPath" };

export default function Page() {
  return <PlanView />;
}
