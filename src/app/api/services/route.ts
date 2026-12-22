import { prisma } from "@/lib/prisma";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** GET /api/services */
export async function GET() {
  const services = await prisma.service.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true, code: true } });
  return json({ services });
}
