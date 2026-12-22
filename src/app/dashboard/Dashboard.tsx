"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveUpdates } from "@/lib/useLiveUpdates";
import type { ProviderLeadRow, ProviderSummary } from "@/lib/dashboard";

type LeadsPage = { items: ProviderLeadRow[]; total: number; page: number; pageSize: number; totalPages: number };

const PAGE_SIZE = 5;

export default function Dashboard() {
  const [providers, setProviders] = useState<ProviderSummary[] | null>(null);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const loadProviders = useCallback(async () => {
    try {
      const res = await fetch("/api/providers", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setProviders((await res.json()).providers);
      setError(null);
    } catch (e) {
      setError(`Could not load providers (${(e as Error).message})`);
    }
  }, []);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  const status = useLiveUpdates(() => {
    loadProviders();
    setRefreshKey((k) => k + 1);
    setLastUpdate(new Date());
  });

  const totals = providers?.reduce(
    (acc, p) => ({ leads: acc.leads + p.totalLeadsReceived, remaining: acc.remaining + p.remainingQuota }),
    { leads: 0, remaining: 0 },
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Provider dashboard</h1>
          <p className="mt-1 text-sm text-slate-600">
            All 8 providers (common testing view). New leads appear automatically.
          </p>
        </div>
        <LiveBadge status={status} lastUpdate={lastUpdate} />
      </div>

      {totals && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Stat label="Providers" value={providers!.length} />
          <Stat label="Lead deliveries" value={totals.leads} />
          <Stat label="Remaining quota (all)" value={totals.remaining} />
        </div>
      )}

      <div className="card flex flex-wrap items-center gap-3 p-4">
        <input
          className="input max-w-xs"
          placeholder="Search name, mobile, city, description…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search leads"
        />
        <select className="input w-44" value={serviceId} onChange={(e) => setServiceId(e.target.value)} aria-label="Filter by service">
          <option value="">All services</option>
          <option value="1">Service 1</option>
          <option value="2">Service 2</option>
          <option value="3">Service 3</option>
        </select>
        {(search || serviceId) && (
          <button className="btn-secondary" onClick={() => { setSearch(""); setServiceId(""); }}>
            Clear filters
          </button>
        )}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {!providers ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card h-64 animate-pulse bg-slate-100" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {providers.map((p) => (
            <ProviderCard
              key={p.id}
              provider={p}
              search={debounced}
              serviceId={serviceId}
              refreshKey={refreshKey}
              onChanged={loadProviders}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function LiveBadge({ status, lastUpdate }: { status: string; lastUpdate: Date | null }) {
  const color = status === "live" ? "bg-emerald-500" : status === "connecting" ? "bg-amber-400" : "bg-red-500";
  return (
    <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600">
      <span className="relative flex h-2.5 w-2.5">
        {status === "live" && <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${color} opacity-60`} />}
        <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${color}`} />
      </span>
      {status === "live" ? "Live" : status === "connecting" ? "Connecting…" : "Reconnecting…"}
      {lastUpdate && <span className="text-slate-400">· updated {lastUpdate.toLocaleTimeString()}</span>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function ProviderCard({
  provider: p,
  search,
  serviceId,
  refreshKey,
  onChanged,
}: {
  provider: ProviderSummary;
  search: string;
  serviceId: string;
  refreshKey: number;
  onChanged: () => void;
}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LeadsPage | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const seen = useRef<Set<number> | null>(null);
  const [subMsg, setSubMsg] = useState<string | null>(null);

  // Reset to page 1 when filters change.
  useEffect(() => setPage(1), [search, serviceId]);

  useEffect(() => {
    const ctrl = new AbortController();
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search) qs.set("search", search);
    if (serviceId) qs.set("serviceId", serviceId);
    fetch(`/api/providers/${p.id}/leads?${qs}`, { cache: "no-store", signal: ctrl.signal })
      .then((r) => r.json())
      .then((d: LeadsPage) => {
        // Highlight leads that arrived since the last render.
        if (seen.current) {
          const newOnes = d.items.filter((i) => !seen.current!.has(i.assignmentId)).map((i) => i.assignmentId);
          if (newOnes.length) {
            setFresh(new Set(newOnes));
            setTimeout(() => setFresh(new Set()), 4000);
          }
        } else {
          seen.current = new Set();
        }
        d.items.forEach((i) => seen.current!.add(i.assignmentId));
        setData(d);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [p.id, page, search, serviceId, refreshKey]);

  const pct = Math.min(100, Math.round((p.quotaUsedThisMonth / Math.max(1, p.monthlyQuota)) * 100));
  const barColor = pct >= 100 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-emerald-500";

  async function requestSubscription() {
    setSubMsg("Creating payment…");
    const res = await fetch("/api/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId: p.id }),
    });
    const d = await res.json();
    setSubMsg(res.ok ? `Payment ${d.orderId} pending – awaiting gateway webhook.` : d.error);
    onChanged();
  }

  return (
    <section className={`card flex flex-col p-5 ${!p.isActive ? "opacity-70" : ""}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            {p.name}
            {!p.isActive && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600">Inactive</span>}
          </h2>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {p.services.map((s) => (
              <span key={s.id} className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">
                {s.name}
              </span>
            ))}
          </div>
        </div>
        <SubscriptionBadge status={p.subscriptionStatus} />
      </header>

      <dl className="mt-4 grid grid-cols-4 gap-2 text-center">
        <Mini label="Monthly quota" value={p.monthlyQuota} />
        <Mini label="Used (month)" value={p.quotaUsedThisMonth} />
        <Mini label="Remaining" value={p.remainingQuota} highlight={p.remainingQuota === 0 ? "text-red-600" : "text-emerald-700"} />
        <Mini label="Total received" value={p.totalLeadsReceived} />
      </dl>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full ${barColor} transition-all duration-500`} style={{ width: `${pct}%` }} />
      </div>

      <div className="mt-4 flex-1">
        {!data ? (
          <p className="py-6 text-center text-sm text-slate-400">Loading leads…</p>
        ) : data.items.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-sm text-slate-400">
            {search || serviceId ? "No leads match the filters." : "No leads received yet."}
          </p>
        ) : (
          <ul className="space-y-2">
            {data.items.map((l) => (
              <li
                key={l.assignmentId}
                className={`rounded-lg border p-3 text-sm transition-colors duration-1000 ${
                  fresh.has(l.assignmentId) ? "border-emerald-300 bg-emerald-50" : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {l.customerName}
                    {fresh.has(l.assignmentId) && (
                      <span className="ml-2 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-white">New</span>
                    )}
                  </span>
                  <span className="text-xs text-slate-500">{new Date(l.receivedAt).toLocaleString()}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-600">
                  <span>📞 {l.mobile}</span>
                  <span>📍 {l.city}</span>
                  <span className="font-medium text-brand-700">{l.service}</span>
                  <span className="text-slate-400">{l.reason === "MANDATORY" ? "mandatory" : "rotation"}</span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-slate-700" title={l.description}>
                  {l.description}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        {data && data.total > 0 ? (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <button className="btn-secondary px-2 py-1 text-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              ← Prev
            </button>
            <span className="tabular-nums">
              Page {data.page} / {data.totalPages} · {data.total} lead{data.total === 1 ? "" : "s"}
            </span>
            <button className="btn-secondary px-2 py-1 text-xs" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>
              Next →
            </button>
          </div>
        ) : (
          <span />
        )}
        <button className="btn-secondary px-2 py-1 text-xs" onClick={requestSubscription}>
          Request subscription
        </button>
      </footer>
      {subMsg && <p className="mt-2 text-xs text-slate-500">{subMsg}</p>}
    </section>
  );
}

function Mini({ label, value, highlight }: { label: string; value: number; highlight?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2 py-2">
      <dt className="text-[11px] leading-tight text-slate-500">{label}</dt>
      <dd className={`mt-0.5 text-lg font-semibold tabular-nums ${highlight ?? ""}`}>{value}</dd>
    </div>
  );
}

function SubscriptionBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    ACTIVE: "bg-emerald-100 text-emerald-800",
    PENDING_PAYMENT: "bg-amber-100 text-amber-800",
    INACTIVE: "bg-slate-100 text-slate-600",
  };
  const label: Record<string, string> = { ACTIVE: "Subscribed", PENDING_PAYMENT: "Payment pending", INACTIVE: "No subscription" };
  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${map[status] ?? map.INACTIVE}`}>{label[status] ?? status}</span>;
}
