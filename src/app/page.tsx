import Link from "next/link";

const CARDS = [
  {
    href: "/request-service",
    title: "Request a service",
    body: "Public enquiry form. Each enquiry is saved and automatically distributed to 3 providers.",
  },
  {
    href: "/dashboard",
    title: "Provider dashboard",
    body: "All 8 providers with quotas and received leads. Updates live, no refresh needed.",
  },
  {
    href: "/test-tools",
    title: "Test tools",
    body: "Password-protected panel: bulk/concurrent leads, payment webhooks, retries and quotas.",
  },
];

export default function Home() {
  return (
    <div className="space-y-8">
      <section>
        <h1 className="text-3xl font-bold tracking-tight">Lead Generation &amp; Automatic Distribution</h1>
        <p className="mt-2 max-w-2xl text-slate-600">
          Customers submit enquiries, and the system routes each one to exactly three eligible providers using persisted
          rules, a fair round-robin rotation and monthly quotas, all enforced inside PostgreSQL transactions.
        </p>
      </section>
      <div className="grid gap-4 md:grid-cols-3">
        {CARDS.map((c) => (
          <Link key={c.href} href={c.href} className="card group p-5 transition hover:border-brand-500 hover:shadow-md">
            <h2 className="font-semibold group-hover:text-brand-600">{c.title} →</h2>
            <p className="mt-1 text-sm text-slate-600">{c.body}</p>
          </Link>
        ))}
      </div>
      <section className="card p-5">
        <h2 className="font-semibold">Allocation rules</h2>
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1.5 pr-4 font-medium">Service</th>
              <th className="py-1.5 pr-4 font-medium">Always receives</th>
              <th className="py-1.5 font-medium">Rotation pool (fills remaining slots)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <tr><td className="py-2 pr-4">Service 1</td><td className="pr-4">Provider 1</td><td>Providers 2, 3, 4 (pick 2)</td></tr>
            <tr><td className="py-2 pr-4">Service 2</td><td className="pr-4">Provider 5</td><td>Providers 6, 7, 8 (pick 2)</td></tr>
            <tr><td className="py-2 pr-4">Service 3</td><td className="pr-4">Providers 1 &amp; 4</td><td>Providers 2, 3, 5, 6, 7, 8 (pick 1)</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}
