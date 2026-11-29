import { handlers } from "@/auth";
import { authRateLimitResponse } from "@/lib/authRateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const { GET } = handlers;

export const POST: typeof handlers.POST = async (req) => {
  if (req.nextUrl.pathname.replace(/[/]$/, "") === "/api/auth/callback/credentials") {
    const limited = await authRateLimitResponse(req, "credentials");
    if (limited) return limited;
  }
  return handlers.POST(req);
};
