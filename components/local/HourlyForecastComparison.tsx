"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { periodNameForHour } from "@/lib/forecast/blocks";
import {
  HOURLY_ALIGNMENT,
  HOUR_MS,
  hourlyComparisonEnd,
  hourlyExtremes,
  hourlyMean,
  hourlyRibbon,
  hourlySourceReading,
  kstStamp,
  staleHourlyDeadline,
  type HourlyComparison,
  type HourlyProviderSeries,
  type HourlyRibbonBlock,
  type HourlyRow,
} from "@/lib/forecast/hourlyComparison";
import { providerDisplayName, RAIN_ONSET_PROBABILITY } from "@/lib/localForecastView";

const number = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2, useGrouping: false });
const exact = new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 5 });
const clock = (stamp: number) => kstStamp(stamp).slice(11);
const dated = (stamp: number) => kstStamp(stamp).replace("T", " ");
const day = (stamp: number) => {
  const [month, date] = kstStamp(stamp).slice(5, 10).split("-").map(Number);
  return `${month}월 ${date}일`;
};
const rangeLabel = (start: number, end: number) => `${clock(start)}–${clock(end)}`;
const wet = (value: number | null) => value !== null && value >= RAIN_ONSET_PROBABILITY;

function probability(value: number | "invalid" | null) {
  if (value === "invalid") return "값 확인 불가";
  if (value === null) return "미발표";
  if (value > 0 && value < 0.01) return "<0.01%";
  const rounded = number.format(value);
  if (value < 100 && rounded === "100") return "<100%";
  if (!wet(value) && rounded === String(RAIN_ONSET_PROBABILITY)) return `<${RAIN_ONSET_PROBABILITY}%`;
  return `${rounded}%`;
}

export { probability as hourlyProbabilityText };

function amountText(value: NonNullable<ReturnType<typeof hourlySourceReading>>["value"], raw = false): string {
  if (value === "invalid") return "값 확인 불가";
  if (value === null) return "미발표";
  if (typeof value === "number") {
    if (!raw && value > 0 && value < 0.01) return "<0.01 mm";
    return `${(raw ? exact : number).format(value)} mm`;
  }
  if (value.highMm === null) return `${exact.format(value.lowMm)} mm 이상`;
  if (value.lowMm === 0) return `${exact.format(value.highMm)} mm 미만`;
  return `${exact.format(value.lowMm)}~${exact.format(value.highMm)} mm 미만`;
}

function periodAmount(block: HourlyRibbonBlock, explain = false) {
  if (block.sum !== null) return amountText(block.sum);
  if (block.completeHours < 3) return explain ? "합계 없음 · 온전한 3시간 필요" : "합계 없음";
  if (block.hours.every(({ amount }) => amount.length === 0)) return "미발표";
  if (block.hours.some(({ amount }) => amount.length === 1)) {
    return explain ? "합계 없음 · 한 곳만 발표한 시간 포함" : "평균 자료 부족";
  }
  return explain ? "합계 없음 · 일부 시간 미발표" : "일부 미발표";
}

export function useForecastClock(enabled: boolean, rawSources?: readonly HourlyProviderSeries[]) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const sync = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const time = Date.now();
      setNow(time);
      // A whole interval starts at :00:00.000 and becomes partial just after.
      const offset = time % HOUR_MS;
      let nextDelay = offset === 0 ? 1 : HOUR_MS - offset;
      for (const source of rawSources ?? []) {
        const deadline = staleHourlyDeadline(source);
        if (deadline !== null && deadline > time) nextDelay = Math.min(nextDelay, deadline - time);
      }
      timer = window.setTimeout(sync, nextDelay);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, [enabled, rawSources]);
  return now;
}

export function useHourlyRibbon(data: HourlyComparison | undefined, now: number) {
  return useMemo(() => {
    if (!data) return null;
    const viewedAt = Math.max(now, data.asOf);
    const blocks = hourlyRibbon(data, viewedAt);
    const hasAverage = blocks.some(({ hours }) => hours.some((row) => row.chance.length >= 2 || row.amount.length >= 2));
    const responseEnd = hourlyComparisonEnd(data);
    const expired = kstStamp(viewedAt).slice(0, 10) > data.dates[1] ||
      (responseEnd !== null && responseEnd > data.asOf && viewedAt >= responseEnd);
    const agedEmptyAverage = !hasAverage && viewedAt - data.asOf >= HOUR_MS;
    const refreshReason = expired ? "이 응답에서 유효한 예보 시간이 지났습니다."
      : agedEmptyAverage ? "이전 응답에서 비교할 수 있는 시간대 예보가 없습니다." : null;
    return { blocks, hasAverage, refreshReason, viewedAt };
  }, [data, now]);
}

function Members({ members }: { members: HourlyRow["chance"] }) {
  return <small>{members.length}곳{members.length > 0 && ` · ${members.map(({ source }) => source.name).join(", ")}`}</small>;
}

function SourceMetric({ data, source, row, metric }: {
  data: HourlyComparison;
  source: HourlyProviderSeries;
  row: HourlyRow;
  metric: "chance" | "amount";
}) {
  const reading = hourlySourceReading(data, source, row.start, metric);
  if (!reading) return "응답 범위 밖";
  const { aligned, stamp, value } = reading;
  return (
    <>
      {metric === "chance" ? probability(typeof value === "object" ? null : value) : amountText(value, true)}
      <small>{clock(stamp)} {aligned ? "종료" : "제공사 시각"}</small>
    </>
  );
}

function ComparisonRows({ data, block, source }: { data: HourlyComparison; block: HourlyRibbonBlock; source: HourlyProviderSeries | undefined }) {
  return (
    <table className="local-hourly-table" role="table">
      <caption className="sr-only">{day(block.start)} {rangeLabel(block.start, block.end)} KST</caption>
      <colgroup><col className="local-hourly-time-col" /><col /><col /></colgroup>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">시간</th>
          <th role="columnheader" scope="col">확률{!source && <small>범위</small>}</th>
          <th role="columnheader" scope="col">강수량{!source && <small>평균</small>}</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {block.hours.map((row) => {
          const spread = hourlyExtremes(row.chance);
          return (
            <tr key={row.start} role="row">
              <th role="rowheader" scope="row"><span>{clock(row.start)}</span>–<wbr /><span>{clock(row.end)}</span></th>
              {row.state !== "complete" ? (
                <td role="cell" colSpan={2}>{row.state === "elapsed" ? "지난 시간" : "진행 중인 시간"} · 평균 제외</td>
              ) : source ? (
                <>
                  <td role="cell"><span className="local-hourly-cell-label" aria-hidden="true" data-label="강수확률" />
                    <SourceMetric data={data} source={source} row={row} metric="chance" /></td>
                  <td role="cell"><span className="local-hourly-cell-label" aria-hidden="true" data-label="강수량" />
                    <SourceMetric data={data} source={source} row={row} metric="amount" /></td>
                </>
              ) : (
                <>
                  <td role="cell">
                    <span className="local-hourly-cell-label" aria-hidden="true" data-label="강수확률 범위" />
                    {spread ? spread.low === spread.high ? probability(spread.high) : `${probability(spread.low)}–${probability(spread.high)}`
                      : row.chance.length === 1 ? "두 곳 미만" : "미발표"}
                    {spread && <small>평균 {probability(hourlyMean(row.chance))}</small>}
                    <Members members={row.chance} />
                  </td>
                  <td role="cell"><span className="local-hourly-cell-label" aria-hidden="true" data-label="평균 강수량" />
                    {row.amount.length === 1 ? "두 곳 미만" : amountText(hourlyMean(row.amount))}<Members members={row.amount} /></td>
                </>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The waterline's height scale: the wettest period, never under 2 mm, so drizzle stays low. */
export function waterlineCap(amounts: readonly (number | null)[]): number {
  const values = amounts.filter((value): value is number => value !== null && Number.isFinite(value));
  return values.length ? Math.max(2, Math.ceil(Math.max(...values))) : 2;
}

/**
 * One period's water level. Height encodes the amount only; the chance is printed
 * above as a number, never drawn. A missing amount is hatched, never a dry zero.
 */
export function Waterline({ amount, cap }: { amount: number | null; cap: number }) {
  const state = amount === null ? "none" : amount === 0 ? "zero" : "value";
  const fill = amount === null ? 0 : Math.max(amount > 0 ? 6 : 0, Math.min(100, (amount / cap) * 100));
  return (
    <span className="rp-water" data-state={state} aria-hidden="true" style={{ "--fill": `${fill}%` } as CSSProperties}>
      <i />
    </span>
  );
}

type ProviderPeriod = { text: string; note?: string; numeric: boolean };

/** One provider's own chance for a period: the highest aligned hour still ahead. */
function providerPeriodChance(data: HourlyComparison, source: HourlyProviderSeries, block: HourlyRibbonBlock): ProviderPeriod {
  if (!HOURLY_ALIGNMENT[source.id].chance) return { text: "시각 기준 다름", note: "비교 화면에서 원래 시각으로 확인", numeric: false };
  const hours = block.hours.filter((row) => row.state === "complete");
  if (hours.length === 0) return { text: block.hours.some((row) => row.state === "in-progress") ? "남은 온전한 시간 없음" : "지난 시간", numeric: false };
  const values = hours.map((row) => hourlySourceReading(data, source, row.start, "chance")?.value ?? null);
  const numbers = values.filter((value): value is number => typeof value === "number");
  if (numbers.length === 0) return { text: values.includes("invalid") ? "값 확인 불가" : "미발표", numeric: false };
  return {
    text: probability(Math.max(...numbers)),
    note: numbers.length < hours.length ? `${numbers.length}/${hours.length}시간` : undefined,
    numeric: true,
  };
}

/** One provider's own amount for a period: a sum only when all three hours are numbers. */
function providerPeriodAmount(data: HourlyComparison, source: HourlyProviderSeries, block: HourlyRibbonBlock): ProviderPeriod {
  if (!HOURLY_ALIGNMENT[source.id].amount) return { text: "시각 기준 다름", note: "비교 화면에서 원래 시각으로 확인", numeric: false };
  if (block.completeHours < 3) return { text: "합계 없음", note: "온전한 3시간 필요", numeric: false };
  const values = block.hours.map((row) => hourlySourceReading(data, source, row.start, "amount")?.value ?? null);
  if (values.every((value) => typeof value === "number")) {
    return { text: amountText((values as number[]).reduce((sum, value) => sum + value, 0)), numeric: true };
  }
  if (values.includes("invalid")) return { text: "값 확인 불가", numeric: false };
  if (values.some((value) => value !== null && typeof value === "object")) return { text: "구간 예보", note: "합산하지 않음", numeric: false };
  if (values.every((value) => value === null)) return { text: "미발표", numeric: false };
  return { text: "합계 없음", note: "일부 시간 미발표", numeric: false };
}

/** The selected period's named provider values, beside the service average. */
function PeriodProviders({ data, block, label, viewedAt }: { data: HourlyComparison; block: HourlyRibbonBlock; label: string; viewedAt: number }) {
  // The same expiry the comparison page applies: a stale series past its deadline is no answer.
  const sources = data.sources.map((source): HourlyProviderSeries => {
    if (source.status !== "stale") return source;
    const deadline = staleHourlyDeadline(source);
    return deadline !== null && viewedAt < deadline ? source : { ...source, status: "unavailable" };
  });
  if (sources.length === 0) return null;
  return (
    <div className="rp-compare" role="region" aria-label={`${label} 서비스별 예보`}>
      <table>
        <caption>{label} · 서비스별 예보</caption>
        <thead>
          <tr><th scope="col">서비스</th><th scope="col">강수확률</th><th scope="col">강수량</th></tr>
        </thead>
        <tbody>
          <tr className="rp-compare-average">
            <th scope="row">서비스 평균</th>
            <td>{probability(block.peak)}</td>
            <td>{periodAmount(block)}</td>
          </tr>
          {sources.map((source) => {
            const unavailable = source.status === "unavailable";
            const chance = unavailable ? { text: "응답 없음", numeric: false } as ProviderPeriod : providerPeriodChance(data, source, block);
            const amount = unavailable ? { text: "응답 없음", numeric: false } as ProviderPeriod : providerPeriodAmount(data, source, block);
            return (
              <tr key={source.id}>
                <th scope="row">{providerDisplayName(source.id, source.name)}{source.status === "stale" && <small>이전 응답 · 평균 제외</small>}</th>
                <td className={chance.numeric ? undefined : "is-na"}>{chance.text}{chance.note && <small>{chance.note}</small>}</td>
                <td className={amount.numeric ? "rp-mm" : "is-na"}>{amount.text}{amount.note && <small>{amount.note}</small>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function HourlyForecastComparison({ blocks, hasAverage, onCompare, onSelectPeriod, selectedStart: initialStart, restoredScroll, data, viewedAt }: {
  blocks: HourlyRibbonBlock[];
  hasAverage: boolean;
  onCompare(event: MouseEvent<HTMLAnchorElement>, start: number): void;
  onSelectPeriod(start: number): void;
  selectedStart: number | null;
  restoredScroll?: number;
  data?: HourlyComparison;
  viewedAt?: number;
}) {
  const [selectedStart, setSelectedStart] = useState(initialStart ?? blocks[0].start);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const focusedStart = useRef<number | null>(null);
  const matchingIndex = blocks.findIndex(({ start }) => start === selectedStart);
  const selectionExpired = matchingIndex < 0;
  const selectedIndex = Math.max(0, matchingIndex);
  const selected = blocks[selectedIndex];
  const periodLabel = `${day(selected.start)} ${rangeLabel(selected.start, selected.end)}`;
  const cap = waterlineCap(blocks.map((block) => block.sum));

  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = restoredScroll ?? 0;
  }, [restoredScroll]);

  useLayoutEffect(() => {
    if (!selectionExpired) return;
    if (scroller.current) scroller.current.scrollLeft = 0;
    if (focusedStart.current === selectedStart && document.activeElement === document.body) {
      buttons.current[0]?.focus({ preventScroll: true });
    }
  }, [selected.start, selectedStart, selectionExpired]);

  function selectPeriod(index: number, focus = false) {
    const button = buttons.current[index];
    const track = scroller.current;
    if (!button || !track) return;
    const column = button.getBoundingClientRect();
    const viewport = track.getBoundingClientRect();
    if (focus) button.focus({ preventScroll: true });
    track.scrollLeft += column.left < viewport.left ? column.left - viewport.left : Math.max(0, column.right - viewport.right);
    const { start } = blocks[index];
    setSelectedStart(start);
    onSelectPeriod(start);
  }

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: blocks.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectPeriod(Math.max(0, Math.min(next, blocks.length - 1)), true);
  }

  return (
    <section className="local-ribbon local-hourly rp-scroll" aria-labelledby="local-hourly-heading" >
      <div className="local-ribbon-head">
        <h2 id="local-hourly-heading" className="local-ribbon-src">시간대별 강수 예보</h2>
        <span className="local-ribbon-note">{hasAverage ? "서비스 평균" : "평균 자료 부족"} · {day(blocks[0].start)} KST</span>
      </div>
      <div className="local-hourly-actions">
        <div className="local-hourly-steps" role="group" aria-label="시간대 이동">
          <button type="button" aria-label="앞 시간대" aria-disabled={selectedIndex === 0}
            onClick={() => { if (selectedIndex > 0) selectPeriod(selectedIndex - 1); }}>←</button>
          <button type="button" aria-label="다음 시간대" aria-disabled={selectedIndex === blocks.length - 1}
            onClick={() => { if (selectedIndex < blocks.length - 1) selectPeriod(selectedIndex + 1); }}>→</button>
        </div>
        <a className="local-compare-link" id="forecast-compare" href={`#compare=${selected.start}`}
          onClick={(event) => onCompare(event, selected.start)}>{periodLabel} 예보 비교</a>
      </div>
      <p id="local-hourly-keys" className="sr-only">좌우 화살표로 이동하고 Home과 End 키로 처음과 마지막 구간을 확인할 수 있습니다.</p>
      <div id="hourly-ribbon-scroll" ref={scroller} className="local-ribbon-scroll">
        <ol className="local-ribbon-grid local-hourly-grid" role="list" aria-label="연속된 3시간 구간 8개" aria-describedby="local-hourly-legend local-hourly-keys"
          style={{ "--cols": 8 } as CSSProperties}>
          {blocks.map((block, index) => {
            const { start, end, peak, chanceHours, completeHours } = block;
            const startHour = Number(clock(start).slice(0, 2));
            const label = index === 0 ? "지금" : periodNameForHour(startHour);
            const daybreak = index > 0 && startHour === 0;
            const inspected = selected.start === start;
            const isWet = wet(peak);
            const qualifier = completeHours < 3
              ? chanceHours ? `남은 ${chanceHours}시간 반영` : completeHours ? "남은 시간 자료 부족" : "온전히 남은 시간 없음"
              : chanceHours > 0 && chanceHours < 3 ? `확률 ${chanceHours}/3시간` : "";
            const accessible = [label, `${day(start)} ${rangeLabel(start, end)}`, `최고 확률 ${probability(peak)}`,
              `강수량 ${periodAmount(block, true)}`, qualifier, isWet ? "비 가능성" : ""].filter(Boolean).join(", ");
            return (
              <li key={start} className={`local-ribbon-col${isWet ? " is-wet" : ""}${daybreak ? " is-daybreak" : ""}${inspected ? " is-scrubbed" : ""}`}
                aria-current={index === 0 ? "time" : undefined}>
                <span className="local-hourly-day" aria-hidden="true">{daybreak ? day(start) : ""}</span>
                <strong className={`local-ribbon-val rp-chance${peak === null ? " is-na" : ""}`} aria-hidden="true">{probability(peak)}</strong>
                <Waterline amount={block.sum} cap={cap} />
                <span className={`local-hourly-mm${block.sum === null ? " is-quiet" : ""}${block.sum !== null ? " local-keep" : ""}`} aria-hidden="true">{periodAmount(block)}</span>
                <span className="local-ribbon-chead" aria-hidden="true">
                  <span className="local-ribbon-per">{label}</span>
                  <b className="local-ribbon-rng">{rangeLabel(start, end)}</b>
                </span>
                {qualifier && <small className="local-ribbon-hint" aria-hidden="true">{qualifier}</small>}
                <button type="button" ref={(element) => { buttons.current[index] = element; }} className="local-hourly-hit"
                  aria-label={accessible} aria-pressed={inspected} tabIndex={index === selectedIndex ? 0 : -1}
                  onFocus={() => { focusedStart.current = start; }}
                  onBlur={() => { focusedStart.current = null; }}
                  onClick={() => selectPeriod(index)} onKeyDown={(event) => move(event, index)} />
              </li>
            );
          })}
        </ol>
      </div>
      <p id="local-hourly-legend" className="rp-legend">숫자는 시간별 최고 강수확률, 물높이는 강수량입니다.</p>
      <p className="local-hourly-readout" role="status">
        {selectionExpired && <>선택했던 시간대가 범위를 벗어나 지금 시간대를 표시합니다.{" "}</>}
        <b>{periodLabel}</b> · 최고 확률 {probability(selected.peak)} · 강수량{" "}
        {selected.sum === null ? periodAmount(selected, true) : <span className="local-keep">{periodAmount(selected)}</span>}
      </p>
      {data && <PeriodProviders data={data} block={selected} label={periodLabel} viewedAt={viewedAt ?? data.asOf} />}
      <details className="local-hourly-all">
        <summary>시간대별 숫자를 읽는 법</summary>
        <p className="local-hourly-note">
          확률은 각 구간의 시간별 서비스 평균 중 최고값입니다. <b>{RAIN_ONSET_PROBABILITY}% 이상</b>이면 비 가능성을 표시합니다.
        </p>
        <p className="local-hourly-note">
          물높이의 눈금 상한은 <span className="local-keep">{cap} mm</span>입니다. 강수량은 온전한 세 시간의 평균값이 모두 있을 때 합산합니다. 빗금은 합계가 없는 구간입니다. 지난 시간과 진행 중인 시간은 평균에서 제외합니다.
          {!hasAverage && " 같은 시간에 두 곳 이상 발표한 수치가 있어야 평균을 표시합니다."}
        </p>
      </details>
    </section>
  );
}

export function ForecastComparisonDetail({ data, start, place, home, now, onReturn }: {
  data?: HourlyComparison;
  start: number;
  place: string;
  home: string;
  now: number;
  onReturn(event: MouseEvent<HTMLAnchorElement>): void;
}) {
  const hourly = useHourlyRibbon(data, now);
  const block = hourly?.blocks.find((period) => period.start === start);
  const [choice, setChoice] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const viewedAt = hourly?.viewedAt ?? now;
  const sources = data?.sources.map((source): HourlyProviderSeries => {
    if (source.status !== "stale") return source;
    const deadline = staleHourlyDeadline(source);
    return deadline !== null && viewedAt < deadline ? source : { ...source, status: "unavailable" };
  }) ?? [];
  const source = sources.find(({ id }) => id === choice);
  return (
    <main className="local-dashboard local-hourly local-hourly-page" aria-labelledby="comparison-heading">
      <a className="local-compare-link" href={home} onClick={onReturn}>← 예보로 돌아가기</a>
      <h1 id="comparison-heading" ref={heading} tabIndex={-1}>시간대별 예보 비교</h1>
      <p>{place} · {day(start)} <span className="local-keep">{rangeLabel(start, start + 3 * HOUR_MS)} KST</span></p>
      {data && block ? (
        <>
          <p className="local-hourly-note">조회 시각 <time dateTime={new Date(data.asOf).toISOString()}>{dated(data.asOf)} KST</time></p>
          <section className="local-hourly-detail" aria-label="같은 시간대의 서비스 비교">
            <h2>같은 시간대의 서비스 비교</h2>
            <p className="local-hourly-note">같은 한 시간의 최신 수치가 두 곳 이상이면 같은 비중으로 평균합니다. 지표마다 참여 서비스가 다를 수 있습니다.</p>
            <ComparisonRows data={data} block={block} source={undefined} />
          </section>
          {sources.length > 0 && (
            <section className="local-hourly-detail" aria-label="서비스 원값">
              <h2>서비스 원값</h2>
              <label>
                <span>서비스별 예보 보기</span>
                <select value={choice} onChange={(event) => setChoice(event.target.value)}>
                  <option value="">서비스 선택</option>
                  {sources.map(({ id, name, status }) => (
                    <option key={id} value={id}>{name}{status === "stale" ? " · 이전 응답" : status === "unavailable" ? " · 응답 없음" : ""}</option>
                  ))}
                </select>
              </label>
              {source && <>
                <p className="local-hourly-note">
                  {source.status === "stale" ? "이전 응답을 표시하며 평균에서 제외합니다. " : source.status === "unavailable" ? "서비스 응답이 없습니다. " : ""}
                  종료 시각은 해당 한 시간의 예보입니다. 제공사 시각은 적용 구간이 확인되지 않은 원래 표기입니다.
                </p>
                <ComparisonRows data={data} block={block} source={source} />
              </>}
            </section>
          )}
        </>
      ) : hourly ? (
        <p role="status">선택한 시간대는 현재 리본 범위 밖이에요. 예보로 돌아가 지금부터 표시된 8개 시간대 중 하나를 골라 주세요.</p>
      ) : <p role="status">이전 단독 예보 응답에서는 서비스 비교를 볼 수 없어요. 예보로 돌아가 시간대별 수치를 확인하세요.</p>}
    </main>
  );
}
