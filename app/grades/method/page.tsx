import { MethodPage } from "@/components/rain/MethodPage";
import { pageMetadata } from "@/lib/siteMetadata";

export const metadata = pageMetadata(
  "/grades/method",
  "채점 방식 · 오늘비",
  "성적표가 예보를 실제 비와 어떻게 견주는지, 몇 날을 견줬는지, 언제 순위를 매기는지 정리했어요.",
);

export default function Page() {
  return <MethodPage />;
}
