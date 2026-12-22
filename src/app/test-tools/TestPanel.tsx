"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type { ProviderSummary } from "@/lib/dashboard";

type Overview = {
  providers: ProviderSummary[];
  pendingLeads: { id: number; customerName: string; mobile: string; service: string; reason: string | null; createdAt: string }[];
  leadCounts: Record<string, number>;
  notificationCounts: Record<string, number>;
  failedNotifications: { id: number; provider: string; leadId: number; attempts: number; lastError: string | null }[];
  payments: { id: number; orderId: string; provider: string; amount: number; status: string; failureReason: string | null; createdAt: string }[];
  paymentEvents: { id: number; eventId: string | null; eventType: string | null; outcome: string; signatureValid: boolean; message: string; createdAt: string }[];
  rotation: { serviceId: number; cursor: number }[];
  settings: { simulateEmailFailure: boolean };
};

type Result = { title: string; ok: boolean; summary: string; lines?: string[]; json?: unknown };

const FIRST = ["Aarav", "Diya", "Rohan", "Isha", "Kabir", "Meera", "Arjun", "Ananya", "Vikram", "Sara", "Neel", "Priya"];
const LAST = ["Sharma", "Patel", "Iyer", "Gupta", "Reddy", "Khan", "Das", "Nair", "Mehta", "Singh"];
const CITIES = ["Mumbai", "Delhi", "Bengaluru", "Pune", "Jaipur", "Chennai", "Hyderabad", "Kolkata", "Ahmedabad", "Lucknow"];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const randomMobile = () => String(6 + Math.floor(Math.random() * 4)) + String(Math.floor(Math.random() * 1e9)).padStart(9, "0");

function randomLead(serviceId?: number) {
  const sid = serviceId ?? 1 + Math.floor(Math.random() * 3);
  return {
    customerName: `${pick(FIRST)} ${pick(LAST)}`,
    mobile: randomMobile(),
    city: pick(CITIES),
    serviceId: sid,
    description: `Test enquiry for Service ${sid}: need help with packing and moving a 2BHK, flexible dates.`,
  };
}

async function postJson(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, ok: res.ok, data: data as Record<string, unknown> };
}

export default function TestPanel() {
  const router = useRouter();
  const [ov, setOv] = useState<Overview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [leadService, setLeadService] = useState<string>("random");
  const [payProvider, setPayProvider] = useState("1");

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/overview", { cache: "no-store" });
    if (res.status === 401) return router.refresh();
    if (res.ok) setOv(await res.json());
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);
  useLiveUpdates(load);

  async function run(label: string, fn: () => Promise<Result>) {
    setBusy(label);
    setResult(null);
    try {
      setResult(await fn());
    } catch (e) {
      setResult({ title: label, ok: false, summary: (e as Error).message });
    } finally {
      setBusy(null);
      load();
    }
  }

  const serviceArg = leadService === "random" ? undefined : Number(leadService);

  async function generateLeads(n: number): Promise<Result> {
    const payloads = Array.from({ length: n }, () => randomLead(serviceArg));
    const t0 = performance.now();
    const responses = await Promise.all(payloads.map((p) => postJson("/api/leads", p)));
    const ms = Math.round(performance.now() - t0);
    const allocated = responses.filter((r) => r.status === 201 && r.data.status === "ALLOCATED").length;
    const pending = responses.filter((r) => r.status === 201 && r.data.status === "PENDING_ALLOCATION").length;
    const dup = responses.filter((r) => r.status === 409).length;
    const errors = responses.filter((r) => r.status >= 500 || r.status === 422).length;
    return {
      title: n === 1 ? "Generate test lead" : `Generate ${n} leads simultaneously`,
      ok: errors === 0,
      summary: `${n} parallel requests in ${ms} ms → ${allocated} allocated, ${pending} pending allocation, ${dup} duplicate, ${errors} errors`,
      lines: responses.map((r, i) => {
        const p = payloads[i];
        const head = `#${i + 1} Service ${p.serviceId} · ${p.mobile} → HTTP ${r.status}`;
        if (r.status === 201 && r.data.status === "ALLOCATED")
          return `${head} · lead ${r.data.leadId} → providers ${(r.data.assignedProviderIds as number[]).join(", ")}`;
        if (r.status === 201) return `${head} · lead ${r.data.leadId} PENDING: ${r.data.pendingReason}`;
        return `${head} · ${r.data?.error ?? "error"}`;
      }),
    };
  }

  async function duplicateRace(): Promise<Result> {
    const p = randomLead(serviceArg ?? 1);
    const responses = await Promise.all(Array.from({ length: 5 }, () => postJson("/api/leads", p)));
    const created = responses.filter((r) => r.status === 201).length;
    const rejected = responses.filter((r) => r.status === 409).length;
    // Same mobile, different service -> should be allowed.
    const other = { ...p, serviceId: (p.serviceId % 3) + 1 };
    const otherRes = await postJson("/api/leads", other);
    return {
      title: "Duplicate race (5 identical submissions at once)",
      ok: created === 1 && rejected === 4 && otherRes.status === 201,
      summary: `Mobile ${p.mobile}, Service ${p.serviceId}: ${created} created, ${rejected} rejected as duplicate (expected 1 / 4). Same mobile, Service ${other.serviceId}: HTTP ${otherRes.status} (expected 201).`,
      lines: [
        ...responses.map((r, i) => `#${i + 1} Service ${p.serviceId} → HTTP ${r.status} ${r.status === 201 ? `lead ${r.data.leadId}` : r.data?.error}`),
        `Different service → HTTP ${otherRes.status} ${otherRes.status === 201 ? `lead ${otherRes.data.leadId}` : otherRes.data?.error}`,
      ],
    };
  }

  async function simulatePayment(scenario: string, title: string): Promise<Result> {
    const r = await postJson("/api/admin/simulate-payment", { providerId: Number(payProvider), scenario });
    if (!r.ok) return { title, ok: false, summary: String(r.data?.error ?? `HTTP ${r.status}`) };
    const d = r.data as {
      before: { subscriptionStatus: string; quotaUsed: number; remainingQuota: number };
      after: { subscriptionStatus: string; quotaUsed: number; remainingQuota: number };
      paymentStatus: string;
      steps: { step: string; httpStatus?: number; outcome?: string; message: string }[];
    };
    return {
      title,
      ok: true,
      summary: `Provider ${payProvider}: subscription ${d.before.subscriptionStatus} → ${d.after.subscriptionStatus}; remaining quota ${d.before.remainingQuota} → ${d.after.remainingQuota}; payment ${d.paymentStatus}`,
      lines: d.steps.map((s) => `${s.step}${s.httpStatus ? ` → HTTP ${s.httpStatus} ${s.outcome}` : ""}: ${s.message}`),
    };
  }

  const B = (label: string, fn: () => Promise<Result>, cls = "btn-secondary") => (
    <button className={cls} disabled={!!busy} onClick={() => run(label, fn)}>
      {busy === label ? "Running…" : label}
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Test tools</h1>
          <p className="mt-1 text-sm text-slate-600">Exercise every feature without Postman. All actions hit the real APIs and database.</p>
        </div>
        <button
          className="btn-secondary"
          onClick={async () => {
            await postJson("/api/admin/logout");
            router.refresh();
          }}
        >
          Log out
        </button>
      </div>

      {result && <ResultBox r={result} onClose={() => setResult(null)} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="1 · Lead generation & concurrency">
          <label className="flex items-center gap-2 text-sm">
            Service:
            <select className="input w-40" value={leadService} onChange={(e) => setLeadService(e.target.value)}>
              <option value="random">Random</option>
              <option value="1">Service 1</option>
              <option value="2">Service 2</option>
              <option value="3">Service 3</option>
            </select>
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            {B("Generate test lead", () => generateLeads(1), "btn-primary")}
            {B("Generate 10 leads simultaneously", () => generateLeads(10))}
            {B("Generate 20 leads simultaneously", () => generateLeads(20))}
            {B("Duplicate race test", duplicateRace)}
          </div>
          <p className="mt-2 text-xs text-slate-500">Requests are fired in parallel from the browser against POST /api/leads.</p>
        </Section>

        <Section title="2 · Subscription & payment webhooks">
          <label className="flex items-center gap-2 text-sm">
            Provider:
            <select className="input w-40" value={payProvider} onChange={(e) => setPayProvider(e.target.value)}>
              {Array.from({ length: 8 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Provider {i + 1}
                </option>
              ))}
            </select>
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            {B("Simulate successful payment", () => simulatePayment("success", "Simulate successful payment"), "btn-primary")}
            {B("Simulate failed payment", () => simulatePayment("failed", "Simulate failed payment"))}
            {B("Trigger duplicate webhooks", () => simulatePayment("duplicate", "Trigger duplicate webhooks"))}
            {B("Test invalid signature", () => simulatePayment("invalid_signature", "Test invalid signature"))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Each run creates a pending payment (POST /api/subscribe logic) and delivers HMAC-signed events through the webhook handler.
          </p>
        </Section>

        <Section title="3 · Error handling & recovery">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={ov?.settings.simulateEmailFailure ?? false}
              disabled={!!busy || !ov}
              onChange={(e) =>
                run("Toggle e-mail outage", async () => {
                  const r = await postJson("/api/admin/settings", { simulateEmailFailure: e.target.checked });
                  return {
                    title: "Toggle e-mail outage",
                    ok: r.ok,
                    summary: e.target.checked
                      ? "E-mail outage ON: new provider notifications will fail (leads are still saved & assigned)."
                      : "E-mail outage OFF: notifications will be delivered.",
                  };
                })
              }
            />
            Simulate e-mail provider outage
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            {B("Retry failed notifications", async () => {
              const r = await postJson("/api/admin/retry-notifications");
              const d = r.data as { attempted: number; sent: number; failed: number; skipped: number };
              return {
                title: "Retry failed notifications",
                ok: r.ok,
                summary: `${d.attempted} attempted → ${d.sent} sent, ${d.failed} still failing, ${d.skipped} skipped. Assignments untouched.`,
              };
            })}
            {B("Retry pending allocations", async () => {
              const r = await postJson("/api/admin/retry-allocations");
              const d = r.data as { attempted: number; allocated: number; stillPending: number; results: { leadId: number; allocated: boolean; detail: string }[] };
              return {
                title: "Retry pending allocations",
                ok: r.ok,
                summary: `${d.attempted} pending lead(s) → ${d.allocated} allocated, ${d.stillPending} still pending`,
                lines: d.results.map((x) => `Lead ${x.leadId}: ${x.allocated ? "✔" : "✖"} ${x.detail}`),
              };
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
            <span>Notifications:</span>
            {["SENT", "FAILED", "PENDING", "SENDING"].map((s) => (
              <span key={s}>
                {s.toLowerCase()} <b className="tabular-nums">{ov?.notificationCounts[s] ?? 0}</b>
              </span>
            ))}
          </div>
        </Section>

        <Section title="Danger zone">
          <p className="text-sm text-slate-600">
            Quotas are 10/provider/month, so the system fills up after ~26 leads. Reset clears leads, payments and history,
            and restores quotas. Services, providers and rules are kept.
          </p>
          <div className="mt-3">
            {B("Reset demo data", async () => {
              if (!confirm("Delete all leads, payments and webhook history?")) return { title: "Reset", ok: true, summary: "Cancelled" };
              const r = await postJson("/api/admin/reset");
              return { title: "Reset demo data", ok: r.ok, summary: String(r.data?.message ?? r.data?.error) };
            }, "btn-danger")}
          </div>
        </Section>
      </div>

      <Section title="Provider quotas">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-3">Provider</th>
                <th className="pr-3">Services</th>
                <th className="pr-3">Used / quota</th>
                <th className="pr-3">Remaining</th>
                <th className="pr-3">Total leads</th>
                <th className="pr-3">Subscription</th>
                <th>Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ov?.providers.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 pr-3 font-medium">{p.name}</td>
                  <td className="pr-3 text-slate-600">{p.services.map((s) => s.name.replace("Service ", "S")).join(", ")}</td>
                  <td className="pr-3 tabular-nums">
                    {p.quotaUsedThisMonth} / {p.monthlyQuota}
                  </td>
                  <td className={`pr-3 font-semibold tabular-nums ${p.remainingQuota === 0 ? "text-red-600" : "text-emerald-700"}`}>{p.remainingQuota}</td>
                  <td className="pr-3 tabular-nums">{p.totalLeadsReceived}</td>
                  <td className="pr-3 text-xs">{p.subscriptionStatus}</td>
                  <td>
                    <button
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${p.isActive ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}
                      disabled={!!busy}
                      onClick={() =>
                        run(`Toggle ${p.name}`, async () => {
                          const res = await fetch(`/api/admin/providers/${p.id}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ isActive: !p.isActive }),
                          });
                          return { title: `Toggle ${p.name}`, ok: res.ok, summary: `${p.name} is now ${!p.isActive ? "ACTIVE" : "INACTIVE"}` };
                        })
                      }
                      title="Click to toggle"
                    >
                      {p.isActive ? "Active" : "Inactive"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ov && (
          <p className="mt-2 text-xs text-slate-500">
            Rotation cursors (persisted): {ov.rotation.map((r) => `Service ${r.serviceId} → index ${r.cursor}`).join(" · ")} · Leads:{" "}
            {ov.leadCounts.ALLOCATED ?? 0} allocated, {ov.leadCounts.PENDING_ALLOCATION ?? 0} pending
          </p>
        )}
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={`Pending lead allocations (${ov?.pendingLeads.length ?? 0})`}>
          {!ov?.pendingLeads.length ? (
            <Empty text="No pending allocations." />
          ) : (
            <ul className="space-y-2 text-sm">
              {ov.pendingLeads.map((l) => (
                <li key={l.id} className="rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                  <div className="font-medium">
                    Lead #{l.id} · {l.customerName} · {l.service}
                  </div>
                  <div className="text-xs text-amber-800">{l.reason}</div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title={`Failed notifications (${ov?.failedNotifications.length ?? 0})`}>
          {!ov?.failedNotifications.length ? (
            <Empty text="No failed notifications." />
          ) : (
            <ul className="space-y-1.5 text-sm">
              {ov.failedNotifications.map((n) => (
                <li key={n.id} className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs">
                  <b>{n.provider}</b> · lead #{n.leadId} · {n.attempts} attempt(s) · {n.lastError}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Payments">
          {!ov?.payments.length ? (
            <Empty text="No payments yet." />
          ) : (
            <table className="w-full text-left text-xs">
              <tbody className="divide-y divide-slate-100">
                {ov.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="py-1.5 pr-2 font-mono">{p.orderId}</td>
                    <td className="pr-2">{p.provider}</td>
                    <td className="pr-2">₹{p.amount / 100}</td>
                    <td>
                      <StatusPill s={p.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Webhook event history">
          {!ov?.paymentEvents.length ? (
            <Empty text="No webhook calls yet." />
          ) : (
            <ul className="space-y-1.5 text-xs">
              {ov.paymentEvents.map((e) => (
                <li key={e.id} className="flex gap-2">
                  <StatusPill s={e.outcome} />
                  <span className="text-slate-700">
                    <span className="font-mono text-slate-400">{e.eventId?.slice(0, 16) ?? "—"}</span> {e.message}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-sm text-slate-400">{text}</p>;
}

function StatusPill({ s }: { s: string }) {
  const c: Record<string, string> = {
    SUCCEEDED: "bg-emerald-100 text-emerald-800",
    PROCESSED: "bg-emerald-100 text-emerald-800",
    PENDING: "bg-amber-100 text-amber-800",
    IGNORED: "bg-slate-100 text-slate-700",
    DUPLICATE: "bg-sky-100 text-sky-800",
    FAILED: "bg-red-100 text-red-800",
    REJECTED: "bg-red-100 text-red-800",
  };
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${c[s] ?? "bg-slate-100"}`}>{s}</span>;
}

function ResultBox({ r, onClose }: { r: Result; onClose: () => void }) {
  return (
    <div className={`card border-l-4 p-4 ${r.ok ? "border-l-emerald-500" : "border-l-red-500"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{r.title}</div>
          <p className="mt-1 text-sm font-medium">{r.summary}</p>
        </div>
        <button className="text-slate-400 hover:text-slate-700" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {r.lines && r.lines.length > 0 && (
        <pre className="mt-3 max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{r.lines.join("\n")}</pre>
      )}
    </div>
  );
}
