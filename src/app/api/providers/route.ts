import { getProviderSummaries } from "@/lib/dashboard";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/providers – all providers with quota and lead counts. */
export async function GET() {
  return json({ providers: await getProviderSummaries() });
}
