import { z } from "zod";
import { setSetting } from "@/lib/settings";
import { json, errorJson, readJson, requireAdmin } from "@/lib/http";

export const dynamic = "force-dynamic";

const schema = z.object({ simulateEmailFailure: z.boolean() });

/** POST /api/admin/settings – toggle simulated e-mail outage. */
export async function POST(req: Request) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return errorJson("simulateEmailFailure (boolean) is required", 422);
  await setSetting("simulate_email_failure", String(parsed.data.simulateEmailFailure));
  return json({ ok: true, simulateEmailFailure: parsed.data.simulateEmailFailure });
}
