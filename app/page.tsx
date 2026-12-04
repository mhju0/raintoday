import { HomeView } from "@/components/rain/HomeView";
import { pageMetadata } from "@/lib/siteMetadata";

export const metadata = pageMetadata(
  "/",
  "오늘비 · 우산이 필요한 날만 알려드려요",
  "다섯 곳의 비 예보를 실제로 내린 비와 맞춰 보고, 우산이 필요한지 하나의 답으로 알려드려요. 시간대별 예보와 곳별 비교, 성적표까지 볼 수 있어요.",
);

export default function HomePage() {
  return (
    <>
      <HomeView />
      <noscript>
        <div className="noscript">
          <p className="noscript-brand">오늘비</p>
          <h1>우산이 필요한 날만 알려드려요</h1>
          <p>다섯 곳의 비 예보를 실제로 내린 비와 맞춰 보고, 하나의 답으로 알려드려요.</p>
          <p>지역을 고르고 예보를 보려면 JavaScript를 켜 주세요. 예보: Open-Meteo · 기상청 · Pirate Weather · WeatherAPI · Visual Crossing. 관측 검증: 기상청 ASOS.</p>
        </div>
      </noscript>
    </>
  );
}
