import type { Metadata } from "next";

export const SITE_ORIGIN = "https://raintoday.vercel.app";
export const isPublicDeployment = process.env.VERCEL_ENV === "production";

export function pageMetadata(path: "/" | "/seoul" | "/grades" | "/grades/method", title: string, description: string): Metadata {
  // The root image file supplies home metadata. Explicitly reuse that image on
  // the 성적표 pages because their own Open Graph object replaces the inherited one.
  const recordImage = path !== "/" ? { images: "/opengraph-image" } : {};
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: "오늘비",
      locale: "ko_KR",
      url: path,
      title,
      description,
      ...recordImage,
    },
    twitter: { card: "summary_large_image", title, description, ...recordImage },
  };
}
