import { consumeFaceLoginToken } from "@/lib/faceLoginToken";
import { authorizeTokenUser } from "@/lib/authorizeTokenUser";

export async function authorizeFaceLogin(
  credentials: Partial<Record<"loginToken" | "staySignedIn", unknown>>
) {
  const token = String(credentials?.loginToken ?? "").trim();
  if (!token) return null;

  let userId: string | null;
  try {
    userId = await consumeFaceLoginToken(token);
  } catch {
    return null;
  }
  if (!userId) return null;

  return authorizeTokenUser(userId, credentials.staySignedIn, true);
}
