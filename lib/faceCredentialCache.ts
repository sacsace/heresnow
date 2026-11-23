import {
  loadEmployeeFaceCredentials,
  type FaceCredentialRow,
} from "@/lib/faceCredentials";

const TTL_MS = 5 * 60_000;

const cache = new Map<
  string,
  { expiresAt: number; credentials: FaceCredentialRow[] }
>();

/** 펀치 직전 DB 왕복을 줄이기 위해 본인 템플릿을 메모리에 예열·재사용 */
export async function getCachedEmployeeFaceCredentials(
  employeeId: string
): Promise<FaceCredentialRow[]> {
  const now = Date.now();
  const hit = cache.get(employeeId);
  if (hit && hit.expiresAt > now) {
    return hit.credentials;
  }
  const credentials = await loadEmployeeFaceCredentials(employeeId);
  cache.set(employeeId, { expiresAt: now + TTL_MS, credentials });
  return credentials;
}

/** GET /api/employee/face 등에서 백그라운드 예열 */
export function warmEmployeeFaceCredentials(employeeId: string): void {
  void getCachedEmployeeFaceCredentials(employeeId).catch(() => {});
}

export function invalidateEmployeeFaceCredentials(employeeId: string): void {
  cache.delete(employeeId);
}
