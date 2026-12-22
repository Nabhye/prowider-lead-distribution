import type { Metadata } from "next";
import Dashboard from "./Dashboard";

export const metadata: Metadata = { title: "Provider Dashboard – Prowider" };

export default function DashboardPage() {
  return <Dashboard />;
}
