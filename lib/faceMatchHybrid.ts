import {
  isFaceEmbedServiceConfigured,
  matchDescriptorV2Gallery,
  parseDescriptorV2,
  requestFaceEmbedding,
  type ServerFaceMatchResult,
} from "@/lib/faceEmbedService";
import {
  matchFaceCredentials,
  matchFaceCredentialsForPunch,
  type FaceCredentialRow,
} from "@/lib/faceCredentials";
import { resolveFaceIdentityPolicy } from "@/lib/faceIdentityPolicy";

export type HybridFaceMatchInput = {
  credentials: Array<FaceCredentialRow & { descriptorV2?: unknown }>;
  /** face-api 128-d probe (항상 권장) */
  probe128: number[] | null;
  /** 얼굴 JPEG data URL — InsightFace 서버 임베딩용 */
  faceImageDataUrl?: string | null;
  /** punch: 로그인·인식 테스트·출퇴근의 공통 1:1 검증 정책 */
  purpose?: "punch" | "default";
};

export type HybridFaceMatchResult = {
  matched: boolean;
  confidencePercent: number;
  distance?: number;
  path: "server_v2" | "client_v1" | "none";
  server?: ServerFaceMatchResult;
};

/** Use V2 for V2 enrollments when configured; legacy enrollments use V1. */
export async function matchFaceHybrid(input: HybridFaceMatchInput): Promise<HybridFaceMatchResult> {
  const punch = input.purpose === "punch";
  const minConf = punch ? resolveFaceIdentityPolicy().punchMinConfidencePercent : 0;
  const noMatch: HybridFaceMatchResult = { matched: false, confidencePercent: 0, path: "none" };
  const galleryV2 = input.credentials
    .map((credential) => parseDescriptorV2(credential.descriptorV2))
    .filter((descriptor): descriptor is number[] => descriptor != null);

  if (galleryV2.length > 0 && isFaceEmbedServiceConfigured()) {
    if (!input.faceImageDataUrl) return noMatch;
    const embedding = await requestFaceEmbedding(input.faceImageDataUrl);
    if (!embedding) return noMatch;

    const server = matchDescriptorV2Gallery(galleryV2, embedding.embedding, punch ? 0.42 : undefined);
    return {
      matched: server.matched && server.confidencePercent >= minConf,
      confidencePercent: server.confidencePercent,
      path: "server_v2",
      server,
    };
  }

  if (!input.probe128) return noMatch;
  const client = punch
    ? matchFaceCredentialsForPunch(input.credentials, input.probe128)
    : matchFaceCredentials(input.credentials, input.probe128);
  return {
    matched: client.matched && client.confidencePercent >= minConf,
    confidencePercent: client.confidencePercent,
    distance: client.distance,
    path: "client_v1",
  };
}

/** 등록 직후 preview로 V2 임베딩 저장 (실패해도 등록은 유지) */
export async function attachDescriptorV2ToCredentials(
  credentialIds: string[],
  previewUrl: string | null | undefined
): Promise<{ ok: boolean; model?: string }> {
  if (!previewUrl || credentialIds.length === 0 || !isFaceEmbedServiceConfigured()) {
    return { ok: false };
  }
  const emb = await requestFaceEmbedding(previewUrl);
  if (!emb) return { ok: false };

  const { prisma } = await import("@/lib/prisma");
  await prisma.employeeFaceCredential.updateMany({
    where: { id: { in: credentialIds } },
    data: {
      descriptorV2: emb.embedding,
      embedModel: emb.model,
    },
  });
  return { ok: true, model: emb.model };
}

/** previewUrl 있는 기존 등록에 descriptorV2 일괄 채움 (InsightFace 활성 시) */
export async function backfillDescriptorV2FromPreviews(limit = 50): Promise<{
  processed: number;
  updated: number;
  skipped: number;
}> {
  if (!isFaceEmbedServiceConfigured()) {
    return { processed: 0, updated: 0, skipped: 0 };
  }
  const { prisma } = await import("@/lib/prisma");
  const rows = await prisma.employeeFaceCredential.findMany({
    where: { previewUrl: { not: null } },
    select: { id: true, previewUrl: true, descriptorV2: true },
    take: Math.min(400, Math.max(1, limit * 3)),
    orderBy: { createdAt: "desc" },
  });

  const targets = rows
    .filter((r) => parseDescriptorV2(r.descriptorV2) == null)
    .slice(0, Math.min(200, Math.max(1, limit)));

  let updated = 0;
  let skipped = 0;
  for (const row of targets) {
    const r = await attachDescriptorV2ToCredentials([row.id], row.previewUrl);
    if (r.ok) updated += 1;
    else skipped += 1;
  }
  return { processed: targets.length, updated, skipped };
}
