import type { Metadata } from "next";
import EnquiryForm from "./EnquiryForm";

export const metadata: Metadata = { title: "Request a Service – Prowider" };

export default function RequestServicePage() {
  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-2xl font-bold tracking-tight">Request a service</h1>
      <p className="mt-1 text-sm text-slate-600">
        Tell us what you need. Your enquiry is shared with three verified providers, who will contact you.
      </p>
      <div className="card mt-6 p-6">
        <EnquiryForm />
      </div>
    </div>
  );
}
