import type { Metadata } from "next";

export const SITE_ORIGIN = "https://raintoday.vercel.app";
export const isPublicDeployment = process.env.VERCEL_ENV === "production";

export function pageMetadata(path: "/" | "/behind-the-data", title: string, description: string): Metadata {
  // The root image file supplies home metadata. Explicitly reuse that image on
  // the record because its own Open Graph object replaces the inherited one.
  const recordImage = path === "/behind-the-data" ? { images: "/opengraph-image" } : {};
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
