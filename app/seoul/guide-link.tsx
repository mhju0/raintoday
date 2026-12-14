"use client";

import { track } from "@vercel/analytics";
import type { ComponentProps } from "react";

export function GuideLink(props: ComponentProps<"a">) {
  return <a {...props} onClick={() => {
    window.dispatchEvent(new CustomEvent("product-action", { detail: "seoul_guide_to_forecast" }));
    if (process.env.NEXT_PUBLIC_ACTION_METRICS === "1" && window.va) {
      track("seoul_guide_to_forecast");
    }
  }} />;
}
