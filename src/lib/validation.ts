import { z } from "zod";

/** Accepts "98765 43210", "+91 9876543210", "09876543210" -> "9876543210". */
export function normalizeMobile(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}

export const enquirySchema = z.object({
  customerName: z
    .string({ error: "Name is required" })
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(80, "Name is too long")
    .regex(/^[\p{L} .'-]+$/u, "Name can only contain letters, spaces, . ' and -"),
  mobile: z
    .string({ error: "Mobile number is required" })
    .transform(normalizeMobile)
    .refine((m) => /^[6-9]\d{9}$/.test(m), "Enter a valid 10-digit Indian mobile number"),
  city: z.string({ error: "City is required" }).trim().min(2, "City is required").max(60, "City name is too long"),
  serviceId: z.coerce
    .number({ error: "Select a service" })
    .int()
    .refine((v) => [1, 2, 3].includes(v), "Select a valid service"),
  description: z
    .string({ error: "Description is required" })
    .trim()
    .min(10, "Please describe your requirement (at least 10 characters)")
    .max(1000, "Description is too long (max 1000 characters)"),
});

export type EnquiryInput = z.infer<typeof enquirySchema>;

export function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "form";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}
