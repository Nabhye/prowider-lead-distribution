import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { json, errorJson, readJson, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ isActive: z.boolean() });

/** PATCH /api/admin/providers/:id – activate / deactivate a provider. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const id = Number((await params).id);
  const parsed = schema.safeParse(await readJson(req));
  if (!Number.isInteger(id) || !parsed.success) return errorJson("isActive (boolean) is required", 422);
  const updated = await prisma.provider.updateMany({ where: { id }, data: { isActive: parsed.data.isActive } });
  if (updated.count === 0) return errorJson("Provider not found", 404);
  return json({ ok: true, providerId: id, isActive: parsed.data.isActive });
}
