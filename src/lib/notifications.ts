/**
 * Provider e-mail notifications with failure recording and safe retry.
 *
 * The lead + assignment are committed BEFORE any e-mail is attempted, so a
 * mail failure can never lose a lead. Each assignment has exactly one
 * notification row (UNIQUE assignment_id); retrying only re-sends that row and
 * never touches assignments, so retries cannot create duplicate assignments.
 *
 * A worker "claims" a row with a conditional UPDATE (PENDING/FAILED -> SENDING)
 * so two concurrent retries can't send the same e-mail twice.
 */
import { NotificationStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { getSetting } from "./settings";

const STALE_SENDING_MS = 2 * 60 * 1000;

/** Simulated e-mail transport. Swap for Nodemailer/Resend/SES in production. */
async function sendEmail(to: string, subject: string, body: string): Promise<void> {
  if ((await getSetting("simulate_email_failure")) === "true") {
    throw new Error("SMTP 421: mail server temporarily unavailable (simulated outage)");
  }
  // Simulated network latency of a real mail API.
  await new Promise((r) => setTimeout(r, 20));
  if (process.env.NODE_ENV !== "production") {
    console.log(`[mail] to=${to} subject="${subject}" (${body.length} chars)`);
  }
}

export type NotifyResult = { notificationId: number; status: "SENT" | "FAILED" | "SKIPPED"; error?: string };

export async function processNotification(notificationId: number): Promise<NotifyResult> {
  const staleBefore = new Date(Date.now() - STALE_SENDING_MS);
  const claimed = await prisma.notification.updateMany({
    where: {
      id: notificationId,
      OR: [
        { status: { in: [NotificationStatus.PENDING, NotificationStatus.FAILED] } },
        { status: NotificationStatus.SENDING, updatedAt: { lt: staleBefore } },
      ],
    },
    data: { status: NotificationStatus.SENDING, attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return { notificationId, status: "SKIPPED" };

  const n = await prisma.notification.findUniqueOrThrow({
    where: { id: notificationId },
    include: { assignment: { include: { provider: true, lead: { include: { service: true } } } } },
  });
  const { provider, lead } = n.assignment;
  try {
    await sendEmail(
      provider.email,
      `New lead: ${lead.service.name} in ${lead.city}`,
      `Hi ${provider.name},\n\nYou have a new enquiry.\nCustomer: ${lead.customerName}\nMobile: ${lead.mobile}\nCity: ${lead.city}\nService: ${lead.service.name}\n\n${lead.description}`,
    );
    await prisma.notification.update({
      where: { id: notificationId },
      data: { status: NotificationStatus.SENT, sentAt: new Date(), lastError: null },
    });
    return { notificationId, status: "SENT" };
  } catch (e) {
    const msg = (e as Error).message;
    await prisma.notification.update({
      where: { id: notificationId },
      data: { status: NotificationStatus.FAILED, lastError: msg },
    });
    return { notificationId, status: "FAILED", error: msg };
  }
}

export async function notifyAssignments(assignmentIds: number[]): Promise<NotifyResult[]> {
  if (assignmentIds.length === 0) return [];
  const rows = await prisma.notification.findMany({
    where: { assignmentId: { in: assignmentIds } },
    select: { id: true },
  });
  return Promise.all(rows.map((r) => processNotification(r.id)));
}

/** Retry every failed (or stuck) notification. */
export async function retryFailedNotifications(): Promise<NotifyResult[]> {
  const staleBefore = new Date(Date.now() - STALE_SENDING_MS);
  const rows = await prisma.notification.findMany({
    where: {
      OR: [
        { status: { in: [NotificationStatus.FAILED, NotificationStatus.PENDING] } },
        { status: NotificationStatus.SENDING, updatedAt: { lt: staleBefore } },
      ],
    },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  const out: NotifyResult[] = [];
  for (const r of rows) out.push(await processNotification(r.id));
  return out;
}
