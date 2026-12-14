import type { MetadataRoute } from "next";
import { SITE_ORIGIN, isPublicDeployment } from "@/lib/siteMetadata";

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isPublicDeployment) return [];
  return ["/", "/grades", "/seoul"].map((path) => ({ url: new URL(path, SITE_ORIGIN).href }));
}
