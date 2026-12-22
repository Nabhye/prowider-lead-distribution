/**
 * End-to-end concurrency + integrity check against a running server.
 *
 *   npm run test:concurrency                       # http://localhost:3000
 *   BASE_URL=https://your-app.vercel.app npm run test:concurrency
 *
 * Fires N simultaneous enquiries plus a burst of identical duplicates, then
 * verifies the database invariants directly.
 */
import { PrismaClient } from "@prisma/client";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const N = Number(process.env.N ?? 20);
const prisma = new PrismaClient();

const mobile = () => String(6 + Math.floor(Math.random() * 4)) + String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
const post = (body: unknown) =>
  fetch(`${BASE}/api/leads`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(
    async (r) => ({ status: r.status, data: await r.json() }),
  );

async function main() {
  console.log(`→ ${N} simultaneous enquiries to ${BASE}`);
  const leads = Array.from({ length: N }, (_, i) => ({
    customerName: `Load Tester ${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i % 26]}`,
    mobile: mobile(),
    city: "Pune",
    serviceId: (i % 3) + 1,
    description: "Concurrency test enquiry – please ignore.",
  }));
  const res = await Promise.all(leads.map(post));
  const tally = res.reduce<Record<string, number>>((a, r) => {
    const k = r.status === 201 ? r.data.status : String(r.status);
    a[k] = (a[k] ?? 0) + 1;
    return a;
  }, {});
  console.log("  results:", tally);

  console.log("→ 10 identical submissions at once (duplicate race)");
  const dup = { customerName: "Dup Test", mobile: mobile(), city: "Delhi", serviceId: 2, description: "Duplicate race test enquiry." };
  const dupRes = await Promise.all(Array.from({ length: 10 }, () => post(dup)));
  const created = dupRes.filter((r) => r.status === 201).length;
  const conflicts = dupRes.filter((r) => r.status === 409).length;
  console.log(`  created=${created} conflicts=${conflicts}`);

  // ---- invariants checked directly in the database ----
  const problems: string[] = [];
  if (created !== 1 || conflicts !== 9) problems.push(`duplicate race: expected 1 created / 9 conflicts, got ${created}/${conflicts}`);
  const non201 = res.filter((r) => r.status !== 201);
  if (non201.length) problems.push(`${non201.length} concurrent submissions failed: ${JSON.stringify(non201[0].data)}`);

  const badCounts = await prisma.$queryRaw<{ id: number; status: string; n: bigint }[]>`
    SELECT l.id, l.status::text, COUNT(a.id) AS n FROM leads l
    LEFT JOIN lead_assignments a ON a.lead_id = l.id
    GROUP BY l.id
    HAVING (l.status = 'ALLOCATED' AND COUNT(a.id) <> 3) OR (l.status = 'PENDING_ALLOCATION' AND COUNT(a.id) <> 0)`;
  if (badCounts.length) problems.push(`leads with wrong assignment count: ${JSON.stringify(badCounts)}`);

  const overQuota = await prisma.$queryRaw<{ id: number }[]>`SELECT id FROM providers WHERE quota_used > monthly_quota`;
  if (overQuota.length) problems.push(`providers over quota: ${overQuota.map((p) => p.id).join(",")}`);

  const dupAssign = await prisma.$queryRaw<{ lead_id: number }[]>`
    SELECT lead_id FROM lead_assignments GROUP BY lead_id, provider_id HAVING COUNT(*) > 1`;
  if (dupAssign.length) problems.push("duplicate provider assignments found");

  const dupLeads = await prisma.$queryRaw<{ mobile: string }[]>`
    SELECT mobile FROM leads GROUP BY mobile, service_id HAVING COUNT(*) > 1`;
  if (dupLeads.length) problems.push("duplicate (mobile, service) leads found");

  // Mandatory rules: every allocated S1 lead has P1; S2 has P5; S3 has P1 and P4.
  const ruleViolations = await prisma.$queryRaw<{ id: number }[]>`
    SELECT l.id FROM leads l WHERE l.status = 'ALLOCATED' AND (
      (l.service_id = 1 AND NOT EXISTS (SELECT 1 FROM lead_assignments a WHERE a.lead_id = l.id AND a.provider_id = 1)) OR
      (l.service_id = 2 AND NOT EXISTS (SELECT 1 FROM lead_assignments a WHERE a.lead_id = l.id AND a.provider_id = 5)) OR
      (l.service_id = 3 AND (NOT EXISTS (SELECT 1 FROM lead_assignments a WHERE a.lead_id = l.id AND a.provider_id = 1)
                          OR NOT EXISTS (SELECT 1 FROM lead_assignments a WHERE a.lead_id = l.id AND a.provider_id = 4))) OR
      EXISTS (SELECT 1 FROM lead_assignments a
              LEFT JOIN allocation_rules r ON r.service_id = l.service_id AND r.provider_id = a.provider_id
              WHERE a.lead_id = l.id AND r.id IS NULL))`;
  if (ruleViolations.length) problems.push(`allocation rule violations on leads ${ruleViolations.map((r) => r.id).join(",")}`);

  const dist = await prisma.$queryRaw<{ provider_id: number; n: bigint }[]>`
    SELECT provider_id, COUNT(*) n FROM lead_assignments GROUP BY provider_id ORDER BY provider_id`;
  console.log("→ assignments per provider:", Object.fromEntries(dist.map((d) => [`P${d.provider_id}`, Number(d.n)])));

  if (problems.length) {
    console.error("✖ FAILED\n - " + problems.join("\n - "));
    process.exitCode = 1;
  } else {
    console.log("✔ All invariants hold: no duplicates, exactly 3 providers per allocated lead, rules respected, quotas respected.");
  }
}

main().finally(() => prisma.$disconnect());
