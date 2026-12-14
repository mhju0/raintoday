import Link from "next/link";
import { GuideLink } from "./guide-link";
import { EXAMPLE_FORECAST_LOCATIONS } from "@/lib/exampleLocations";
import { pageMetadata } from "@/lib/siteMetadata";
import { shareableSearch } from "@/lib/ui/place";

export const metadata = pageMetadata(
  "/seoul",
  "서울 비 예보와 시간대별 강수확률 보는 법 · 오늘비",
  "서울에서 우산이 필요할까요? 하루 강수확률과 외출할 시간의 강수량을 구분하고, 예보가 얼마나 다른지 확인하세요.",
);

export default function SeoulGuide() {
  const seoul = EXAMPLE_FORECAST_LOCATIONS.find((place) => place.short === "서울")!;
  const query = shareableSearch({ ...seoul, elevationM: null });
  return (
    <article>
      <div className="strip">
        <div className="wrap pagehead state">
          <h1 className="state-h">서울에서 오늘 우산이 필요할까요?</h1>
          <p className="words">먼저 서울의 하루 예보를 보고, 외출할 시간대를 눌러 보세요. 비가 올 확률과 예상 강수량을 함께 볼 수 있어요.</p>
          <div className="actions">
            <GuideLink className="btn2 primary" href={`/${query}`}>서울 예보 보기</GuideLink>
            <Link className="btn2" href="/?choose=1">우리 동네 찾기</Link>
          </div>
        </div>
      </div>
      <div className="wrap m-wrap">
        <section className="blk m-text">
          <div className="sech"><h2>하루 예보와 오후 예보가 왜 다를까요?</h2></div>
          <p>2026년 12월 14일 오후 4시 51분에 갱신된 서울 예보를 예로 들어 볼게요. 하루 중 비가 올 확률은 24%였고, 오후 3시부터 6시까지는 11%였어요. 나머지 시간에도 비가 올 수 있어서 두 확률이 달라요.</p>
        </section>
        <section className="blk m-text">
          <div className="sech"><h2>같은 시간에도 예보가 갈려요</h2></div>
          <p>그날 오후 3시부터 6시까지 비가 올 확률을 네 곳에서 각각 0%, 30%, 15%, 0%로 봤어요. 오늘비는 이 시간대에 받은 네 값의 평균을 반올림해 11%로 표시했어요. 빠진 예보는 평균에서 빼요.</p>
          <div className="actions"><a className="btn2" href={`/grades${query}`}>서울 예보 성적표 보기</a></div>
        </section>
      </div>
    </article>
  );
}
