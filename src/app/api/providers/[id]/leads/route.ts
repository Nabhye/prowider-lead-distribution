import { getProviderLeads } from "@/lib/dashboard";
import { json, errorJson } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/providers/:id/leads?search=&serviceId=&page=&pageSize= */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const providerId = Number(id);
  if (!Number.isInteger(providerId) || providerId < 1) return errorJson("Invalid provider id", 400);
  const sp = new URL(req.url).searchParams;
  const serviceId = Number(sp.get("serviceId")) || undefined;
  const data = await getProviderLeads({
    providerId,
    search: sp.get("search") ?? undefined,
    serviceId,
    page: Number(sp.get("page")) || 1,
    pageSize: Number(sp.get("pageSize")) || 5,
  });
  return json(data);
}
