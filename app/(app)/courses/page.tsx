import type { Metadata } from "next";
import { CoursesView } from "../../../components/bupath/courses-view";

/* Plans live in this browser, so the page renders once the browser has loaded them. */
export const instant = false;

export const metadata: Metadata = { title: "Courses · BUPath" };

export default function CoursesPage() {
  return <CoursesView />;
}
