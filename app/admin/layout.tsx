import { AdminChrome } from "@/components/admin/AdminChrome";
import { getPlatformMenuFlags } from "@/lib/platformMenuFlags";
import { prisma } from "@/lib/prisma";
import { requireConsent } from "@/lib/requireConsent";
import { isSubscriptionExpired } from "@/lib/subscriptionAccess";
import { appContainerAdmin } from "@/lib/uiStyles";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { default: "관리자", template: "%s | HeresNow 관리자" },
  robots: { index: false, follow: false, nocache: true },
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireConsent();
  const companyId = session.user.companyId;
  const [menuFlags, company] = await Promise.all([
    getPlatformMenuFlags(),
    companyId ? prisma.company.findUnique({ where: { id: companyId }, select: { subscriptionEndsAt: true } }) : null,
  ]);
  const subscriptionExpired = isSubscriptionExpired(company?.subscriptionEndsAt);

  return (
    <AdminChrome
      bodyClassName={appContainerAdmin}
      subscriptionExpired={subscriptionExpired}
      showWorkRequestsMenu={menuFlags.showWorkRequestsMenu}
      showBillingMenu={menuFlags.showBillingMenu}
    >
      {children}
    </AdminChrome>
  );
}
