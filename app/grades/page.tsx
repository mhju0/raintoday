import { GradesPage } from "@/components/rain/GradesPage";
import { pageMetadata } from "@/lib/siteMetadata";

export const metadata = pageMetadata(
  "/grades",
  "성적표 · 오늘비",
  "다섯 곳의 비 예보를 가까운 관측소에서 잰 실제 비와 맞춰 본 성적표예요. 채점 방법과 기록 기간을 함께 보여드려요.",
);

export default function Page() {
  return <GradesPage />;
}
