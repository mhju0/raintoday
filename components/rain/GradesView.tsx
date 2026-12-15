"use client";

import Link from "next/link";
import type { GradeRow, GradeTable, GradesView as GradesData } from "@/lib/answerView";
import type { LocalForecastView } from "@/lib/localForecastView";
import { asOfLine, monthDay, percentText, recentVerdict, serviceCount, shownPercent, UMBRELLA_SMALL, weekdayOf } from "@/lib/ui/answer";
import { placeQuery, type ChosenForecastLocation } from "@/lib/ui/place";
import { useForecastSession } from "./ForecastSession";
import { useWaterScene } from "./RainShell";

const SHADES = [1, 0.82, 0.66, 0.5, 0.36];

/** What the 성적표 and its 채점 방식 page both print above their sections. */
export function gradesContext(forecast: LocalForecastView) {
  const grades = forecast.grades ?? null;
  const ready = grades && grades.status === "ready" ? grades : null;
  return {
    grades,
    ready,
    dateLine: ready?.asOf ? asOfLine(ready.asOf, ready.windowDays) : null,
    station: grades?.stationName ? `${grades.stationName} 관측소` : "가까운 관측소",
  };
}

function unitWord(unit: GradeTable["unit"]): string {
  return unit === "day" ? "일" : "칸";
}

/** Why a row has no score, in words. Never a zero, never "dry". */
function unscoredNote(row: GradeRow, table: GradeTable, graded: boolean): string {
  if (row.units === 0) return table.unit === "day" ? "하루 단위로 견줄 기록이 없어요" : "시간대별로 견줄 기록이 없어요";
  const record = `${row.units}${unitWord(table.unit)} 기록`;
  // Scored on its own days, but not on the days the others were compared on.
  return graded ? `${record} · 다른 곳과 같은 기간으로 견주지 못해 순위에서 빠졌어요` : record;
}

function ScoreTable({ table, label }: { table: GradeTable; label: string }) {
  if (table.status === "absent" || table.rows.every((row) => row.state === "none")) {
    return <p className="empty">아직 맞춰 볼 기록이 없어요. 기록이 쌓이면 보여드릴게요.</p>;
  }
  const graded = table.status === "ranked" || table.status === "tie";
  const maxUnits = Math.max(1, ...table.rows.map((row) => row.units));
  const line = (row: GradeRow) => {
    if (graded && row.state === "ranked" && row.score !== null) {
      return (
        <li key={row.id}>
          <span className="gr-rk">{row.rank !== null ? `${row.rank}위` : ""}</span>
          <span className="gr-nm">{row.name}</span>
          <span className="pool" aria-hidden="true"><i style={{ width: `${row.score}%` }} /></span>
          <span className="gr-rates">
            <span className="gr-r"><span className="gr-k">비 올 때 맞힘</span>{" "}<span className="gr-v">{percentText(row.caughtPct)}</span></span>
            <span className="gr-r"><span className="gr-k">안 올 때 빗나감</span>{" "}<span className="gr-v">{percentText(row.needlessPct)}</span></span>
          </span>
          <span className="sc num">{row.score}<small>점</small></span>
        </li>
      );
    }
    // No score: the record length (thin evidence) or the reason, with the score slot kept empty.
    const bar = !graded && row.units > 0;
    return (
      <li key={row.id} className="gr-none">
        <span className="gr-rk" />
        <span className="gr-nm">{row.name}</span>
        {bar && <span className="pool thin" aria-hidden="true"><i style={{ width: `${Math.round((row.units / maxUnits) * 100)}%` }} /></span>}
        <span className={bar ? "gr-note" : "gr-note wide"}>{unscoredNote(row, table, graded)}</span>
        <span className="gr-empty"><span aria-hidden="true">—</span><span className="sr">점수 없음</span></span>
      </li>
    );
  };
  return (
    <div className="gr-box">
      {graded && (
        <div className="gr-head" aria-hidden="true">
          <span>순위</span><span>예보 서비스</span><span>점수만큼 찬 물</span>
          <span className="gr-rates"><span>비 올 때 맞힘</span><span>안 올 때 빗나감</span></span>
          <span>점수</span>
        </div>
      )}
      <ul className="rank" aria-label={label}>{table.rows.map(line)}</ul>
      {table.status === "tie" && <p className="legend">점수가 같은 곳이 있어서 한 곳만 꼽지 않아요.</p>}
      {!graded && <p className="legend">아직 기록이 짧거나 비 온 날이 적어서 점수와 순서는 매기지 않아요.</p>}
    </div>
  );
}

function Influence({ forecast }: { forecast: LocalForecastView }) {
  const list = [...forecast.influence].sort((a, b) => b.influence - a.influence);
  if (list.length === 0) return null;
  const count = serviceCount(list.length);
  const sub =
    forecast.blendMode === "learned" ? "이 관측소의 최근 기록에 따라 비중을 달리해요"
    : forecast.blendMode === "seed" ? "이 지역 기록이 짧아서 지난 모델 기록을 일부 참고해요"
    : "지금은 모두 똑같이 반영해요";
  const label = list.map((item) => `${item.name} ${Math.round(item.influence * 100)}퍼센트`).join(", ");
  return (
    <section className="blk" aria-labelledby="g-influence">
      <div className="sech">
        <h2 id="g-influence">오늘비 답에 반영하는 정도</h2>
        <p>{sub}</p>
      </div>
      <div className="stack" role="img" aria-label={label}>
        {list.map((item, index) => (
          <i key={item.id} style={{ flex: Math.max(item.influence, 0.001), opacity: SHADES[index] ?? 0.36 }} />
        ))}
      </div>
      <ul className="infl">
        {list.map((item, index) => (
          <li key={item.id}>
            <span className="sw" style={{ opacity: SHADES[index] ?? 0.36 }} aria-hidden="true" />
            <span>{item.name}</span>
            <span className="num">{Math.round(item.influence * 100)}%</span>
          </li>
        ))}
      </ul>
      <div className="legend">
        {forecast.blendMode === "equal" ? (
          <p><span className="ln">오늘과 내일의 하루 예보는</span> <span className="ln">{count}을 똑같이 반영해요.</span></p>
        ) : (
          <>
            <p><span className="ln">이 비중은 내일 하루 예보에만 써요.</span> <span className="ln">오늘 하루 예보는 {count}을 똑같이 반영해요.</span></p>
            <p><span className="ln">성적표 점수와는 따로 계산해서,</span> <span className="ln">순위와 비중의 순서가 다를 수 있어요.</span></p>
          </>
        )}
        <p>3시간 단위 예보는 그 시간의 확률을 알려 준 곳끼리 평균을 내요.</p>
      </div>
    </section>
  );
}

function RecentStrip({ grades }: { grades: GradesData }) {
  if (grades.recentDays.length === 0) return null;
  return (
    <section className="blk" aria-labelledby="g-recent">
      <div className="sech">
        <h2 id="g-recent">지난 7일, 오늘비가 말한 것과 실제</h2>
        <p>전날 저녁에 말한 확률과 실제로 비가 왔는지예요</p>
      </div>
      <div className="said-box">
        <div className="said-h" aria-hidden="true">
          <span>날짜</span><span>오늘비 예보</span><span>실제</span><span>결과</span>
        </div>
        <ul className="said">
          {grades.recentDays.map((day) => {
            const p = shownPercent(day.probability);
            const verdict = recentVerdict(day);
            return (
              <li key={day.date}>
                <span className="sd-d">
                  <time dateTime={day.date}>{monthDay(day.date)}</time> <span className="sd-w">{weekdayOf(day.date)}요일</span>
                </span>
                <span className="sd-p">
                  <span className="sr">오늘비 예보 </span>
                  {p === null ? (
                    <>
                      <span className="sd-n" aria-hidden="true">—</span>
                      <span className="sd-x">예보 기록 없음</span>
                    </>
                  ) : (
                    <>
                      <span className="sd-n num">{p}<span>%</span></span>
                      <span className="mt" aria-hidden="true"><i style={{ width: `${p}%` }} /></span>
                    </>
                  )}
                </span>
                <span className="sd-o">
                  <span className="sr">실제 </span>
                  <span className={day.wet ? "fell y" : day.wet === null ? "fell unk" : "fell"} aria-hidden="true" />
                  <span>{day.wet === null ? "관측 기록 없음" : day.wet ? "비 왔어요" : "비 안 왔어요"}</span>
                </span>
                <span className={`sd-r ${verdict}`}>
                  <span className="sr">결과 </span>
                  <span className="sd-m" aria-hidden="true">{verdict === "right" ? "✓" : verdict === "wrong" ? "✕" : "·"}</span>
                  <span>{verdict === "right" ? "맞았어요" : verdict === "wrong" ? "빗나갔어요" : "견줄 수 없어요"}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="legend">
        <span className="ln">점선은 {UMBRELLA_SMALL}%예요.</span>{" "}
        <span className="ln">그 이상이면 우산이 필요하다고 말한 걸로 보고,</span> <span className="ln">실제로 비가 왔는지와 견줘요.</span>
      </p>
    </section>
  );
}

export function GradesView({ forecast, location }: { forecast: LocalForecastView; location: ChosenForecastLocation }) {
  const { refresh } = useForecastSession();
  useWaterScene({ mode: "strip", percent: 20, demo: false });
  const { grades, ready, dateLine, station } = gradesContext(forecast);
  const tablesInsufficient = ready !== null && [ready.daily, ready.hourly].every((table) => !table || table.status === "insufficient" || table.status === "absent");
  const calm = !grades ? "아직 성적표를 준비하고 있어요 · 기록이 쌓이면 보여드릴게요"
    : grades.status === "no-station" ? "이 지역 가까이에는 비를 재는 관측소가 없어요 · 예보는 다섯 곳을 똑같이 반영해요"
    : grades.status === "unavailable" ? "기록을 지금 불러오지 못했어요 · 잠시 뒤에 다시 불러와 주세요"
    : tablesInsufficient ? "아직 성적을 매기는 중이에요 · 기록이 쌓이는 만큼 보여드려요"
    : !grades.leader ? "맞힌 정도가 비슷해서 한 곳만 꼽지 않아요"
    : null;
  const query = placeQuery(location);

  return (
    <>
      <div className="strip">
        <div className="wrap g-head">
          <div className="g-in">
            <h1 id="grades-heading" tabIndex={-1}>성적표</h1>
            {dateLine && ready?.asOf && <p className="asof"><time dateTime={ready.asOf}>{dateLine}</time></p>}
            <p className="desc">
              {ready
                ? `최근 ${ready.windowDays}일 동안 ${station}에서 잰 실제 비와 예보를 맞춰 봤어요.`
                : "예보를 가까운 관측소에서 잰 실제 비와 맞춰 보는 곳이에요."}
            </p>
            {calm && <p className="calm" role="status">{calm}</p>}
            {grades?.status === "unavailable" && <button type="button" className="btn2" onClick={refresh}>다시 불러오기</button>}
            {ready && !tablesInsufficient && (
              <div className="def">
                <p><b>비 올 때 맞힘</b>은 비가 온 날이나 시간대에 그곳이 미리 {UMBRELLA_SMALL}% 이상이라고 말한 비율이에요.</p>
                <p><b>안 올 때 빗나감</b>은 비가 안 왔는데 {UMBRELLA_SMALL}% 이상이라고 말한 비율이에요.</p>
              </div>
            )}
            <p className="trust g-more">
              <Link href={`/grades/method${query}`}>채점 방식</Link>
              <span>비교한 날 수와 점수 계산을 따로 정리했어요</span>
            </p>
          </div>
        </div>
      </div>

      <div className="wrap">
        {ready?.daily && (
          <section className="blk" aria-labelledby="g-daily">
            <div className="sech">
              <h2 id="g-daily">하루 단위</h2>
              <p>전날 저녁 예보를 하루씩 채점해요</p>
            </div>
            <ScoreTable table={ready.daily} label="하루 단위 순위" />
          </section>
        )}
        {ready && (
          <section className="blk" aria-labelledby="g-hourly">
            <div className="sech">
              <h2 id="g-hourly">3시간 단위</h2>
              <p>전날 저녁 예보를 3시간씩 채점해요</p>
            </div>
            {ready.hourly ? (
              <ScoreTable table={ready.hourly} label="3시간 단위 순위" />
            ) : (
              <p className="empty">3시간 단위 기록을 지금 불러오지 못했어요. 잠시 뒤에 다시 확인해 주세요.</p>
            )}
          </section>
        )}
        <Influence forecast={forecast} />
        {ready && <RecentStrip grades={ready} />}
        <footer className="foot">
          <p>
            {station}
            {dateLine ? ` · ${dateLine}` : ""}
          </p>
          <Link href={`/${query}`}>예보로 돌아가기</Link>
          <p>예보는 예보일 뿐이라 실제 날씨와 다를 수 있어요. 성적은 이 관측소의 최근 기록이라, 다른 지역이나 앞으로의 날씨를 보장하지 않아요.</p>
        </footer>
      </div>
    </>
  );
}
