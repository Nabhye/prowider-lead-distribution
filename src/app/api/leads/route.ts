import { after } from "next/server";
import { enquirySchema, fieldErrors } from "@/lib/validation";
import { submitEnquiry, DuplicateEnquiryError } from "@/lib/leads";
import { notifyAssignments } from "@/lib/notifications";
import { json, errorJson, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

/** POST /api/leads – public customer enquiry submission. */
export async function POST(req: Request) {
  const body = await readJson(req);
  const parsed = enquirySchema.safeParse(body ?? {});
  if (!parsed.success) {
    return errorJson("Validation failed", 422, { fields: fieldErrors(parsed.error) });
  }
  try {
    const result = await submitEnquiry(parsed.data);
    // E-mails are sent after the response, outside the DB transaction.
    // Failures are recorded on the notification row and can be retried.
    if (result.assignmentIds.length > 0) {
      after(() => notifyAssignments(result.assignmentIds).catch((e) => console.error("notify failed", e)));
    }
    return json(
      {
        leadId: result.leadId,
        status: result.status,
        assignedProviderIds: result.providerIds,
        pendingReason: result.pendingReason,
        message:
          result.status === "ALLOCATED"
            ? "Thank you! Your enquiry has been shared with 3 service providers."
            : "Thank you! Your enquiry has been saved and will be shared with providers shortly.",
      },
      201,
    );
  } catch (e) {
    if (e instanceof DuplicateEnquiryError) {
      return errorJson(e.message, 409, { fields: { serviceId: e.message } });
    }
    console.error("lead submission failed", e);
    return errorJson("Something went wrong while saving your enquiry. Please try again.", 500);
  }
}
