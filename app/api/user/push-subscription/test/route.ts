export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { auth } from "@/auth";
import { sendUserPushTest } from "@/lib/userPushTest";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";

/** 로그인 사용자 — 현재 기기로 테스트 푸시 1건 */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const parsed = z.object({ endpoint: z.string().url() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_INPUT" }, { status: 400 });
  }
  const { endpoint } = parsed.data;
  const subscription = await prisma.pushSubscription.findUnique({
    where: { userId_endpoint: { userId: session.user.id, endpoint } },
    select: { id: true },
  });
  if (!subscription) {
    return NextResponse.json({ error: "NO_SUBSCRIPTION" }, { status: 400 });
  }

  const result = await sendUserPushTest(session.user.id, endpoint);
  if (!result.ok) {
    const status =
      result.error === "NOT_CONFIGURED" ? 503 : result.error === "NO_SUBSCRIPTION" ? 400 : 502;
    return NextResponse.json({ error: result.error }, { status });
  }

  return NextResponse.json({
    ok: true,
    sent: result.sent,
  });
}
