import { createHash } from "node:crypto";
import { auth } from "@/auth";
import type { Locale } from "@/lib/i18n/dictionaries";
import { prisma } from "@/lib/prisma";
import { getVapidPublicKey, isWebPushConfigured } from "@/lib/webPush";
import { NextResponse } from "next/server";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpsertBody = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  locale: z.enum(["ko", "en"]).optional(),
  replaceEndpoint: z.string().url().optional(),
});

const DeleteBody = z.object({
  endpoint: z.string().url(),
});

export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const configured = isWebPushConfigured();
  const query = new URL(req.url).searchParams;
  const device = query.get("device");
  const deviceKey = query.get("deviceKey");
  const vapidPublicKey = getVapidPublicKey();
  let count: number;
  let subscribed: boolean;
  try {
    const subscriptions = await prisma.pushSubscription.findMany({
      where: { userId: session.user.id },
      select: { endpoint: true },
    });
    count = subscriptions.length;
    subscribed = device === null
      ? count > 0
      : Boolean(device && (!deviceKey || deviceKey === vapidPublicKey) && subscriptions.some(({ endpoint }) =>
          createHash("sha256").update(endpoint).digest("hex") === device
        ));
  } catch {
    return NextResponse.json(
      {
        error: "DB_NOT_READY",
        configured,
        vapidPublicKey,
        subscribed: false,
        subscriptionCount: 0,
        dbReady: false,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    configured,
    vapidPublicKey,
    subscribed,
    subscriptionCount: count,
    dbReady: true,
  });
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (!isWebPushConfigured()) {
    return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  const parsed = UpsertBody.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_INPUT" }, { status: 400 });
  }

  const locale: Locale = parsed.data.locale === "en" ? "en" : "ko";
  const userAgent = req.headers.get("user-agent");

  const saveSubscription = prisma.pushSubscription.upsert({
    where: {
      userId_endpoint: {
        userId: session.user.id,
        endpoint: parsed.data.endpoint,
      },
    },
    create: {
      userId: session.user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      locale,
      userAgent,
    },
    update: {
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
      locale,
      userAgent,
    },
  });

  const { replaceEndpoint, endpoint } = parsed.data;
  if (replaceEndpoint && replaceEndpoint !== endpoint) {
    await prisma.$transaction([
      saveSubscription,
      prisma.pushSubscription.deleteMany({ where: { userId: session.user.id, endpoint: replaceEndpoint } }),
    ]);
  } else {
    await saveSubscription;
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const parsed = DeleteBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_INPUT" }, { status: 400 });
  }

  await prisma.pushSubscription.deleteMany({
    where: { userId: session.user.id, endpoint: parsed.data.endpoint },
  });
  return NextResponse.json({ ok: true });
}
