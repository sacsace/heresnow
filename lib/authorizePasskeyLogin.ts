import { verifyPasskeyLoginToken } from "@/lib/passkeyLoginToken";
import { authorizeTokenUser } from "@/lib/authorizeTokenUser";

export async function authorizePasskeyLogin(
  credentials: Partial<Record<"loginToken" | "staySignedIn", unknown>>
) {
  const token = String(credentials?.loginToken ?? "").trim();
  if (!token) return null;

  let userId: string | null;
  try {
    userId = verifyPasskeyLoginToken(token);
  } catch {
    return null;
  }
  if (!userId) return null;

  return authorizeTokenUser(userId, credentials.staySignedIn, false);
}
