"use client";

import Link from "next/link";
import type { GradeTable } from "@/lib/answerView";
import type { LocalForecastView } from "@/lib/localForecastView";
import { monthDay, serviceCount, shiftDate, UMBRELLA_SMALL } from "@/lib/ui/answer";
import { placeQuery, type ChosenForecastLocation } from "@/lib/ui/place";
import { gradesContext } from "./GradesView";
import { useWaterScene } from "./RainShell";

// Shown before a place is chosen or when the server sent no grades; the served view carries the live values.
const FALLBACK_WINDOW_DAYS = 30;
const FALLBACK_MINIMUM_DAYS = 16;
const FALLBACK_MINIMUM_WET_DAYS = 3;

function tableState(table: GradeTable | null): string {
  if (!table) return "지금 불러오지 못했어요";
  return table.status === "ranked" ? "순위를 매겼어요"
    : table.status === "tie" ? "1위가 여러 곳이라 한 곳만 꼽지 않았어요"
    : table.status === "insufficient" ? "기록이 모자라서 아직 순위를 매기지 않았어요"
    : "아직 맞춰 볼 기록이 없어요";
}

function SampleCard({ title, table, day }: { title: string; table: GradeTable | null; day: boolean }) {
  const counted = table && table.status !== "absent";
  const unit = day ? "일" : "칸";
  return (
    <div className="m-card">
      <h3>{title}</h3>
      {counted ? (
        <dl>
          <div><dt>견준 {day ? "날" : "칸"}</dt><dd><span className="num">{table.units}</span>{unit}</dd></div>
          <div><dt>그중 비 온 {day ? "날" : "칸"}</dt><dd><span className="num">{table.wetUnits}</span>{unit}</dd></div>
          {!day && <div><dt>날짜로는</dt><dd><span className="num">{table.matchedDays}</span>일</dd></div>}
        </dl>
      ) : null}
      <p className="m-state">{tableState(table)}</p>
    </div>
  );
}

export function MethodView({ forecast, location, booting = false }: {
  forecast: LocalForecastView | null;
  location: ChosenForecastLocation | null;
  booting?: boolean;
}) {
  useWaterScene({ mode: "strip", percent: 20, demo: false });
  const context = forecast ? gradesContext(forecast) : null;
  const ready = context?.ready ?? null;
  const grades = context?.grades ?? null;
  const windowDays = grades?.windowDays ?? FALLBACK_WINDOW_DAYS;
  const minimum = grades?.minimumMatchedDays ?? FALLBACK_MINIMUM_DAYS;
  const minimumWet = grades?.minimumWetDays ?? FALLBACK_MINIMUM_WET_DAYS;
  const query = placeQuery(location);
  const period = ready?.asOf ? `${monthDay(shiftDate(ready.asOf, windowDays - 1))}부터 ${monthDay(ready.asOf)}까지` : null;
  const blendMode = forecast?.blendMode ?? "equal";
  const count = serviceCount(forecast?.influence.length || 5);
  const noData = !forecast ? "지역을 고르면 그 지역에서 견준 날 수를 함께 보여드려요."
    : !grades ? "이 지역 성적표는 아직 준비하고 있어요."
    : grades.status === "no-station" ? "이 지역 가까이에는 비를 재는 관측소가 없어서 채점하지 않아요."
    : grades.status === "unavailable" ? "기록을 지금 불러오지 못했어요. 잠시 뒤에 다시 확인해 주세요."
    : null;

  return (
    <>
      <div className="strip">
        <div className="wrap g-head">
          <div className="g-in">
            <p className="m-back"><Link href={`/grades${query}`}><span aria-hidden="true">← </span>성적표로 돌아가기</Link></p>
            <h1 id="method-heading" tabIndex={-1}>채점 방식</h1>
            {context?.dateLine && ready?.asOf && <p className="asof"><time dateTime={ready.asOf}>{context.dateLine}</time></p>}
            <p className="desc">
              {ready ? `${context?.station}에서 잰 실제 비와 예보를 이렇게 맞춰 봤어요.` : "예보를 가까운 관측소에서 잰 실제 비와 이렇게 맞춰 봐요."}
            </p>
          </div>
        </div>
      </div>

      <div className="wrap m-wrap">
        <section className="blk" aria-labelledby="m-sample">
          <div className="sech"><h2 id="m-sample">이번 성적표에 쓴 기록</h2>{period && <p>{period}</p>}</div>
          {ready ? (
            <div className="m-cards">
              <SampleCard title="하루 단위" table={ready.daily} day />
              <SampleCard title="3시간 단위" table={ready.hourly} day={false} />
            </div>
          ) : booting ? (
            <p className="empty" aria-busy="true">기록을 확인하고 있어요.</p>
          ) : (
            <p className="empty">{noData}</p>
          )}
        </section>

        <section className="blk m-text" aria-labelledby="m-what">
          <div className="sech"><h2 id="m-what">무엇과 견주나요</h2></div>
          <ul className="m-list">
            <li><span className="ln">매일 다섯 곳이 내놓은 예보를</span> <span className="ln">그 시점 그대로 저장해 둬요.</span></li>
            <li><span className="ln">전날 저녁에 저장한 예보를</span> <span className="ln">가까운 관측소에서 잰 실제 비와 견줘요.</span></li>
            <li><span className="ln">0.1mm 이상 내리면</span> <span className="ln">비 온 날, 비 온 칸으로 봐요.</span></li>
          </ul>
        </section>

        <section className="blk m-text" aria-labelledby="m-read">
          <div className="sech"><h2 id="m-read">숫자 읽는 법</h2><p>아래 숫자는 이해를 돕는 예시예요</p></div>
          <div className="m-ex">
            <div className="m-exi">
              <h3>비 올 때 맞힘</h3>
              <p>비가 온 날에 미리 {UMBRELLA_SMALL}% 이상이라고 말한 비율이에요. 높을수록 좋아요.</p>
              <p className="m-eg"><span className="m-tag">예시</span>비 온 날 10일 중 8일에 {UMBRELLA_SMALL}% 이상 → <b>80%</b></p>
            </div>
            <div className="m-exi">
              <h3>안 올 때 빗나감</h3>
              <p>비가 안 온 날에 {UMBRELLA_SMALL}% 이상이라고 말한 비율이에요. 낮을수록 좋아요.</p>
              <p className="m-eg"><span className="m-tag">예시</span>비 안 온 날 20일 중 2일에 {UMBRELLA_SMALL}% 이상 → <b>10%</b></p>
            </div>
            <div className="m-exi">
              <h3>점수</h3>
              <p><span className="ln">0점에서 100점까지예요.</span> <span className="ln">100점은 완벽하게 맞혔다는 뜻이에요.</span></p>
              <p><span className="ln">0점은 그 지역에서 평소 비가 오는 정도만 알고</span> <span className="ln">찍은 것과 다르지 않다는 뜻이에요.</span></p>
            </div>
          </div>
        </section>

        <section className="blk m-text" aria-labelledby="m-rule">
          <div className="sech"><h2 id="m-rule">언제 순위를 매기나요</h2></div>
          <ul className="m-list">
            <li><span className="ln">최근 {windowDays}일 기록으로 매겨요.</span>{period && <> <span className="ln">이번에는 {period}예요.</span></>}</li>
            <li><span className="ln">순위에 드는 곳이 모두 예보한 같은 날이나 3시간 칸을</span> <span className="ln">같은 관측소 기록과 견줘요.</span></li>
            <li><span className="ln">그렇게 견준 기록이 있는 날이 {minimum}일 이상 쌓이고, 그중 비 온 날이 {minimumWet}일 이상 있어야 순위를 정해요.</span> <span className="ln">비 안 온 날이나 칸도 하나 이상 있어야 해요.</span></li>
            <li><span className="ln">점수가 같으면 같은 순위를 줘요.</span> <span className="ln">그래서 1위, 2위, 2위, 4위처럼 나올 수 있어요.</span></li>
            <li>그 전에는 순위를 정하지 않고, 기록한 기간만 보여드려요.</li>
          </ul>
        </section>

        <section className="blk m-text" aria-labelledby="m-use">
          <div className="sech"><h2 id="m-use">오늘비 답과의 관계</h2></div>
          <ul className="m-list">
            <li><span className="ln">성적표는 보여드리는 기록이에요.</span> <span className="ln">오늘비 답의 비중을 이 점수로 정하지는 않아요.</span></li>
            {blendMode === "equal" ? (
              <li><span className="ln">지금은 오늘과 내일의 하루 예보는</span> <span className="ln">{count}을 똑같이 반영해요.</span></li>
            ) : (
              <li>
                <span className="ln">
                  {blendMode === "seed"
                    ? "내일 하루 예보는 이 지역 기록이 짧아서, 지난 모델 기록을 일부 참고해 비중을 정해요."
                    : "내일 하루 예보는 이 관측소의 최근 기록에 따라 비중을 달리해요."}
                </span>{" "}
                <span className="ln">오늘 하루 예보는 {count}을 똑같이 반영해요.</span>
              </li>
            )}
            <li>3시간 단위 예보는 그 시간의 확률을 알려 준 곳끼리 평균을 내요.</li>
          </ul>
        </section>

        <section className="blk m-text" aria-labelledby="m-more">
          <details className="m-more">
            <summary><h2 id="m-more">점수 계산 더 자세히</h2></summary>
            <ul className="m-list">
              <li>날마다 말한 확률과 실제(비가 왔으면 1, 안 왔으면 0)의 차이를 제곱해서 평균을 내요.</li>
              <li><span className="ln">같은 기간 비가 온 비율만 알고 매번 그 확률을 말했을 때와 견줘서,</span> <span className="ln">얼마나 나았는지를 0점에서 100점으로 바꿔요.</span></li>
              <li>비가 온다고 크게 말하고 틀릴수록 점수가 더 깎여요.</li>
              <li><span className="ln">3시간 단위는 칸 안에서 가장 높은 시간별 확률을 그 칸의 예보로 보고,</span> <span className="ln">세 시간 비를 더해 0.1mm 이상이면 비 온 칸으로 봐요.</span></li>
              <li><span className="ln">같은 날 비 온 칸 옆의 비 안 온 칸에</span> <span className="ln">관측소가 알 수 없다고 표시한 시간이 있으면 그 칸은 채점에서 빼요.</span></li>
              <li><span className="ln">Pirate Weather는 시간대별 예보를 저장하지 않아서</span> <span className="ln">3시간 단위 점수가 없어요.</span></li>
              <li><span className="ln">관측 기록을 읽지 못한 날을</span> <span className="ln">비 안 온 날로 치지 않아요.</span></li>
            </ul>
          </details>
        </section>

        <footer className="foot">
          <p>예보는 예보일 뿐이라 실제 날씨와 다를 수 있어요. 성적은 이 관측소의 최근 기록이라, 다른 지역이나 앞으로의 날씨를 보장하지 않아요.</p>
          <p><Link href={`/grades${query}`}>성적표로 돌아가기</Link></p>
        </footer>
      </div>
    </>
  );
}
