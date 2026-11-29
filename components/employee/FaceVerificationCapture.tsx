"use client";

import type { ComponentProps } from "react";
import { FaceCapture } from "./FaceCapture";

type Props = Pick<
  ComponentProps<typeof FaceCapture>,
  "disabled" | "verifyTitle" | "verifyLead" | "verifyButton" | "onVerified" | "onError"
> & { blockRetryUntilFaceAbsent?: boolean };

export function FaceVerificationCapture(props: Props) {
  return (
    <FaceCapture
      {...props}
      mode="verify"
      profileKind="login"
      intent="punch"
      autoVerify
      fastScan
      scanWhenFaceVisible
      verifyOnClientOnly
      highAccuracyScan
    />
  );
}
