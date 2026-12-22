/**
 * Minimal admin session for /test-tools.
 * The cookie value is an HMAC of a fixed label + expiry, keyed by
 * ADMIN_SESSION_SECRET – stateless, httpOnly, not forgeable without the secret.
 */
import crypto from "node:crypto";
import { cookies } from "next/headers";

export const ADMIN_COOKIE = "prowider_admin";
const MAX_AGE_SECONDS = 8 * 60 * 60;

function sessionSecret(): string {
  const s = process.env.ADMIN_SESSION_SECRET;
  if (!s) throw new Error("ADMIN_SESSION_SECRET is not configured");
  return s;
}

function sign(expiresAt: number) {
  return crypto.createHmac("sha256", sessionSecret()).update(`admin:${expiresAt}`).digest("hex");
}

export function createSessionToken(): { token: string; maxAge: number } {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS;
  return { token: `${exp}.${sign(exp)}`, maxAge: MAX_AGE_SECONDS };
}

export function isValidSessionToken(token: string | undefined | null): boolean {
  if (!token) return false;
  const [expStr, mac] = token.split(".");
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || !mac || exp < Date.now() / 1000) return false;
  const expected = Buffer.from(sign(exp), "hex");
  const given = Buffer.from(mac, "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export function checkPassword(password: string): boolean {
  const expected = process.env.TEST_TOOLS_PASSWORD;
  if (!expected) return false;
  const a = crypto.createHash("sha256").update(password).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export async function isAdmin(): Promise<boolean> {
  const store = await cookies();
  return isValidSessionToken(store.get(ADMIN_COOKIE)?.value);
}
