"use client";

import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import {
  authColumnFixed,
  authFooterFlow,
  authPage,
} from "@/components/auth/authStyles";
import type { ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** Optional legal links and copyright below the form. */
  footer?: ReactNode;
  /** Overrides the content maximum width for longer forms. */
  className?: string;
};

export function AuthShell({ children, footer, className = "" }: Props) {
  return (
    <main className={authPage}>
      <div className="self-end">
        <LanguageSwitcher variant="auth" />
      </div>
      <div className="flex w-full min-w-0 flex-1 items-center justify-center py-4 sm:py-6">
        <div className={`${authColumnFixed} ${className}`.trim()}>{children}</div>
      </div>
      {footer ? <footer className={authFooterFlow}>{footer}</footer> : null}
    </main>
  );
}
