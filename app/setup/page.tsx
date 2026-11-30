import type { Metadata } from "next";
import { SetupView } from "../../components/bupath/setup-view";

export const metadata: Metadata = { title: "Set up · BUPath" };

export default function SetupPage() {
  return <SetupView />;
}
