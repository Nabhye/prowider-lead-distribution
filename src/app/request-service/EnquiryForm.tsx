"use client";

import { useState } from "react";

type Fields = { customerName: string; mobile: string; city: string; serviceId: string; description: string };
const EMPTY: Fields = { customerName: "", mobile: "", city: "", serviceId: "", description: "" };

const SERVICES = [
  { id: "1", name: "Service 1" },
  { id: "2", name: "Service 2" },
  { id: "3", name: "Service 3" },
];

/** Client-side checks mirror the server schema for fast feedback; the server re-validates everything. */
function validate(f: Fields): Record<string, string> {
  const e: Record<string, string> = {};
  if (f.customerName.trim().length < 2) e.customerName = "Name must be at least 2 characters";
  const digits = f.mobile.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "").replace(/^0(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(digits)) e.mobile = "Enter a valid 10-digit Indian mobile number";
  if (f.city.trim().length < 2) e.city = "City is required";
  if (!f.serviceId) e.serviceId = "Select a service";
  if (f.description.trim().length < 10) e.description = "Please describe your requirement (at least 10 characters)";
  return e;
}

export default function EnquiryForm() {
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; detail?: string } | null>(null);

  const set = (k: keyof Fields) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setFields((f) => ({ ...f, [k]: ev.target.value }));
    setErrors((e) => ({ ...e, [k]: "" }));
  };

  async function onSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setResult(null);
    const e = validate(fields);
    setErrors(e);
    if (Object.keys(e).length) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, serviceId: Number(fields.serviceId) }),
      });
      const data = await res.json();
      if (res.ok) {
        setResult({ ok: true, message: data.message, detail: `Reference #${data.leadId}` });
        setFields(EMPTY);
      } else {
        if (data.fields) setErrors(data.fields);
        setResult({ ok: false, message: data.error ?? "Submission failed" });
      }
    } catch {
      setResult({ ok: false, message: "Network error. Please check your connection and try again." });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <Field label="Customer name" error={errors.customerName}>
        <input className="input" value={fields.customerName} onChange={set("customerName")} autoComplete="name" maxLength={80} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Mobile number" error={errors.mobile}>
          <input
            className="input"
            value={fields.mobile}
            onChange={set("mobile")}
            inputMode="tel"
            autoComplete="tel"
            placeholder="98765 43210"
            maxLength={16}
          />
        </Field>
        <Field label="City" error={errors.city}>
          <input className="input" value={fields.city} onChange={set("city")} autoComplete="address-level2" maxLength={60} />
        </Field>
      </div>
      <Field label="Service type" error={errors.serviceId}>
        <select className="input" value={fields.serviceId} onChange={set("serviceId")}>
          <option value="">Select a service…</option>
          {SERVICES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Description of the requirement" error={errors.description}>
        <textarea className="input min-h-28" value={fields.description} onChange={set("description")} maxLength={1000} />
      </Field>

      {result && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm ${
            result.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          <p className="font-medium">{result.message}</p>
          {result.detail && <p className="mt-0.5 opacity-80">{result.detail}</p>}
        </div>
      )}

      <button type="submit" className="btn-primary w-full" disabled={submitting}>
        {submitting ? "Submitting…" : "Submit enquiry"}
      </button>
    </form>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </label>
  );
}
