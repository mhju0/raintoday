"use client";

import Link from "next/link";
import type { GradeRow, GradeTable, GradesView as GradesData } from "@/lib/answerView";
import type { LocalForecastView } from "@/lib/localForecastView";
import { asOfLine, percentText, recentVerdict, serviceCount, shownPercent, UMBRELLA_SMALL, weekdayOf } from "@/lib/ui/answer";
import { placeQuery, type ChosenForecastLocation } from "@/lib/ui/place";
import { useForecastSession } from "./ForecastSession";
import { useWaterScene } from "./RainShell";

const FALLBACK_MINIMUM_DAYS = 16;
const FALLBACK_MINIMUM_WET_DAYS = 3;
const SHADES = [1, 0.82, 0.66, 0.5, 0.36];

function unitWord(unit: GradeTable["unit"]): string {
  return unit === "day" ? "일" : "칸";
}

function ScoreTable({ table }: { table: GradeTable }) {
  const word = unitWord(table.unit);
  if (table.status === "absent" || table.rows.every((row) => row.state === "none")) {
    return <p className="empty">아직 맞춰 볼 기록이 없어요. 기록이 쌓이면 보여드릴게요.</p>;
  }
  const graded = table.status === "ranked" || table.status === "tie";
  const maxUnits = Math.max(1, ...table.rows.map((row) => row.units));
  const line = (row: GradeRow) => {
    if (graded && row.state === "ranked" && row.score !== null) {
      return (
        <li key={row.id}>
          <span className="nm">{row.rank !== null && <b className="rk">{row.rank}위</b>} {row.name}</span>
          <span className="pool" aria-hidden="true"><i style={{ width: `${row.score}%` }} /></span>
          <span className="rt">
            {/* The no-break space keeps each rate on the line of its label at large text sizes. */}
            <span>비 올 때 맞힘{"\u00a0"}{percentText(row.caughtPct)}</span> <span>안 올 때 빗나감{"\u00a0"}{percentText(row.needlessPct)}</span>
          </span>
          <span className="sc num">{row.score}<small>점</small></span>
        </li>
      );
    }
    // Thin evidence: the record length, never a score or an order.
    return (
      <li key={row.id}>
        <span className="nm">{row.name}</span>
        <span className="pool thin" aria-hidden="true"><i style={{ width: `${Math.round((row.units / maxUnits) * 100)}%` }} /></span>
        <span className="rt">{row.units > 0 ? `${row.units}${word} 기록` : "기록 없음"}</span>
      </li>
    );
  };
  return (
    <>
      <ul className="rank">{table.rows.map(line)}</ul>
      {graded ? (
        <p className="legend">
          같은 {table.units}{word}을 놓고 견줬어요. 그중 비가 온 {word === "일" ? "날" : "칸"}은 {table.wetUnits}{word}예요.
          {table.status === "tie" ? " 점수가 같은 곳이 있어서 한 곳만 꼽지 않아요." : ""}
        </p>
      ) : (
        <p className="legend">아직 기록이 짧거나 비 온 날이 적어서 점수와 순서는 매기지 않아요.</p>
      )}
    </>
  );
}

function Influence({ forecast }: { forecast: LocalForecastView }) {
  const list = [...forecast.influence].sort((a, b) => b.influence - a.influence);
  if (list.length === 0) return null;
  const sub =
    forecast.blendMode === "learned" ? "성적이 좋은 곳을 더 많이 반영해요"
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
        <p>성적에 따른 비중은 내일 예보에만 써요.</p>
        <p>오늘 예보는 {serviceCount(list.length)}을 똑같이 반영해요.</p>
      </div>
    </section>
  );
}

function RecentStrip({ grades }: { grades: GradesData }) {
  if (grades.recentDays.length === 0) return null;
  return (
    <section className="blk" aria-labelledby="g-recent">
      <div className="sech">
        <h2 id="g-recent">지난 7일, 우리가 말한 것과 실제</h2>
        <p>오늘비가 말한 확률과 실제로 비가 왔는지예요</p>
      </div>
      <ul className="said">
        {grades.recentDays.map((day) => {
          const p = shownPercent(day.probability);
          const verdict = recentVerdict(day);
          return (
            <li key={day.date}>
              <span className="dw">{weekdayOf(day.date)}</span>
              <span className="mt" aria-hidden="true"><i style={{ "--s": `${p ?? 0}%` } as React.CSSProperties} /></span>
              <span className="sd num">{p === null ? "—" : <>{p}<span>%</span></>}</span>
              <span className="rs">
                <span
                  className={day.wet ? "fell y" : day.wet === null ? "fell unk" : "fell"}
                  role="img"
                  aria-label={day.wet === null ? "비가 왔는지 기록이 없어요" : day.wet ? "비가 왔어요" : "비가 오지 않았어요"}
                />
                <span className="lbl">{day.wet === null ? "관측 기록 없음" : day.wet ? "비 왔어요" : "비 안 왔어요"}</span>
                {verdict !== "unknown" && <span className={verdict === "right" ? "ok" : "ok no"}>{verdict === "right" ? "맞았어요" : "빗나갔어요"}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="legend">
        <p>물이 찬 높이는 오늘비가 말한 확률이에요.</p>
        <p>채운 동그라미는 비가 온 날, 빈 동그라미는 오지 않은 날이에요.</p>
        <p>{UMBRELLA_SMALL}% 이상이면 우산이 필요하다고 말한 걸로 봐요.</p>
      </div>
    </section>
  );
}

function Method({ grades }: { grades: GradesData | null }) {
  const windowDays = grades?.windowDays ?? 30;
  const minimum = grades?.minimumMatchedDays ?? FALLBACK_MINIMUM_DAYS;
  const minimumWet = grades?.minimumWetDays ?? FALLBACK_MINIMUM_WET_DAYS;
  return (
    <section className="blk method" aria-labelledby="g-method">
      <div className="sech"><h2 id="g-method">채점은 이렇게 해요</h2></div>
      <div className="method-group">
        <p>매일 다섯 곳이 내놓은 예보를 그 시점 그대로 저장해 둬요.</p>
        <p>하루가 지나면 가까운 관측소에서 잰 실제 강수량과 견줘요.</p>
        <p>0.1mm 이상 내린 날을 비 온 날로 봐요.</p>
      </div>
      <div className="method-group">
        <p>점수는 0점에서 100점까지예요.</p>
        <p>0점은 그 지역에서 평소 비가 오는 정도만 알고 찍은 것과 다르지 않다는 뜻이고, 100점은 완벽하게 맞혔다는 뜻이에요.</p>
        <p>비가 온다고 크게 말하고 틀릴수록 점수가 더 깎여요.</p>
      </div>
      <div className="method-group">
        <p>최근 {windowDays}일 기록으로 매겨요.</p>
        <p>같은 날 같은 관측소 기록을 놓고 비교할 수 있는 날이 {minimum}일 이상 쌓이고, 그중 비 온 날이 {minimumWet}일 이상 있어야 순위를 정해요.</p>
        <p>그 전에는 순위를 정하지 않고, 다섯 곳을 똑같이 반영해요.</p>
      </div>
      <div className="disc">
        <p>예보는 예보일 뿐이라 실제 날씨와 다를 수 있어요.</p>
        <p>성적은 이 관측소의 최근 기록이라, 다른 지역이나 앞으로의 날씨를 보장하지 않아요.</p>
      </div>
    </section>
  );
}

export function GradesView({ forecast, location }: { forecast: LocalForecastView; location: ChosenForecastLocation }) {
  const { refresh } = useForecastSession();
  useWaterScene({ mode: "strip", percent: 20, demo: false });
  const grades = forecast.grades ?? null;
  const ready = grades && grades.status === "ready" ? grades : null;
  const dateLine = ready?.asOf ? asOfLine(ready.asOf, ready.windowDays) : null;
  const station = grades?.stationName ? `${grades.stationName} 관측소` : "가까운 관측소";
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
          </div>
        </div>
      </div>

      <div className="wrap">
        {ready?.daily && (
          <section className="blk" aria-labelledby="g-daily">
            <div className="sech">
              <h2 id="g-daily">하루 단위</h2>
              <p>{dateLine ?? ""}{ready?.daily?.status === "ranked" || ready?.daily?.status === "tie" ? " · 물이 찬 만큼이 점수예요" : ""}</p>
            </div>
            <ScoreTable table={ready.daily} />
          </section>
        )}
        {ready && (
          <section className="blk" aria-labelledby="g-hourly">
            <div className="sech">
              <h2 id="g-hourly">3시간 단위</h2>
              <p>시간대별로 비가 오고 안 오고를 맞힌 칸이에요</p>
            </div>
            {ready.hourly ? (
              <ScoreTable table={ready.hourly} />
            ) : (
              <p className="empty">3시간 단위 기록을 지금 불러오지 못했어요. 잠시 뒤에 다시 확인해 주세요.</p>
            )}
          </section>
        )}
        <Influence forecast={forecast} />
        {ready && <RecentStrip grades={ready} />}
        <Method grades={grades} />
        <footer className="foot">
          <p>
            {station}
            {dateLine ? ` · ${dateLine}` : ""} · <Link href={`/${query}`}>예보로 돌아가기</Link>
          </p>
        </footer>
      </div>
    </>
  );
}
