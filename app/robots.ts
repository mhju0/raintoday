import type { MetadataRoute } from "next";
import { SITE_ORIGIN, isPublicDeployment } from "@/lib/siteMetadata";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    ...(isPublicDeployment ? { sitemap: `${SITE_ORIGIN}/sitemap.xml` } : {}),
  };
}
