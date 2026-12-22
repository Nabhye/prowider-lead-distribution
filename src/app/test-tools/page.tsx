import type { Metadata } from "next";
import { isAdmin } from "@/lib/admin-auth";
import LoginForm from "./LoginForm";
import TestPanel from "./TestPanel";

export const metadata: Metadata = { title: "Test Tools – Prowider", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TestToolsPage() {
  if (!(await isAdmin())) return <LoginForm />;
  return <TestPanel />;
}
