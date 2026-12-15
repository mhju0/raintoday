"use client";

import Link from "next/link";
import { track } from "@vercel/analytics";
import { Fragment, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { AnswerBlock } from "@/lib/answerView";
import { kstStamp } from "@/lib/forecast/kstStamp";
import { forecastWeek, type LocalForecastView, type LocalForecastWeekDay } from "@/lib/localForecastView";
import { describeForecastLocationSelection } from "@/lib/locationPrecision";
import {
  blockClock,
  describeRainWindow,
  forecastRange,
  hourlyEnd,
  hourLabel,
  UMBRELLA_STRONG,
  mmText,
  monthDayWeekday,
  percentText,
  rollingBlocks,
  serviceCount,
  shiftDate,
  type StripBlock,
  shownPercent,
  umbrellaCopy,
} from "@/lib/ui/answer";
import { DEVICE_PLACEHOLDER_NAME, placeQuery, type ChosenForecastLocation } from "@/lib/ui/place";
import { useForecastSession } from "./ForecastSession";
import { useWaterScene } from "./RainShell";

interface Row {
  name: string;
  probability: number | null;
  amountMm: number | null;
}

interface DayModel {
  day: LocalForecastWeekDay;
  /** The eight blocks for this date; undefined when the server sent none. */
  blocks: AnswerBlock[] | undefined;
  high: number | null;
  low: number | null;
}

function temperatureText(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : `${Math.round(value)}°`;
}

function dayName(day: LocalForecastWeekDay): string {
  return day.label === "오늘" || day.label === "내일" ? day.label : `${day.label}요일`;
}

function buildDays(forecast: LocalForecastView): DayModel[] {
  const week = forecast.week ?? forecastWeek(forecast, forecast.blendMode);
  const temps = new Map<string, { high: number | null; low: number | null }>();
  for (const day of [forecast.today, ...forecast.outlook]) {
    if (day) temps.set(day.date, { high: day.temperatureMax, low: day.temperatureMin });
  }
  if (forecast.targetDate && !temps.has(forecast.targetDate)) {
    temps.set(forecast.targetDate, { high: forecast.recommendation.temperatureMax, low: forecast.recommendation.temperatureMin });
  }
  return week.map((day) => ({
    day,
    blocks: forecast.blocks?.find((entry) => entry.date === day.date)?.blocks,
    high: temps.get(day.date)?.high ?? null,
    low: temps.get(day.date)?.low ?? null,
  }));
}

function spreadSentence(rows: Row[]): string | null {
  const values = rows.map((row) => shownPercent(row.probability)).filter((value): value is number => value !== null);
  if (values.length < 2) return null;
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high
    ? `${serviceCount(values.length)} 모두 ${low}%라고 말해요`
    : `${serviceCount(values.length)}은 ${low}%에서 ${high}%까지 말해요`;
}

function Comparison({ id, title, sub, me, rows, headingId }: {
  id: string;
  title: string;
  sub: ReactNode;
  me: { probability: number | null; amountMm: number | null };
  rows: Row[];
  headingId?: string;
}) {
  const anyMissingAmount = rows.some((row) => row.amountMm === null);
  const mine = shownPercent(me.probability);
  const line = (row: Row, isMe: boolean) => {
    const p = shownPercent(row.probability);
    return (
      <li key={row.name} className={isMe ? "me" : undefined}>
        <span className="nm">{row.name}</span>
        <span className="bar" aria-hidden="true">
          <i style={{ width: `${p ?? 0}%` }} />
          {!isMe && mine !== null && <b style={{ left: `${mine}%` }} />}
        </span>
        <span className="cmp-values">
          <span className="v">{percentText(row.probability)}</span>
          <span className="v">
            {row.amountMm === null ? <><span className="sr">발표 없음</span><span aria-hidden="true">—</span></> : mmText(row.amountMm)}
          </span>
        </span>
      </li>
    );
  };
  return (
    <div className="cmp" id={id}>
      <h3 id={headingId} tabIndex={headingId ? -1 : undefined}>{title}</h3>
      <div className="sub">{sub}</div>
      <ul>
        {line({ name: "오늘비", ...me }, true)}
        {rows.map((row) => line(row, false))}
      </ul>
      <div className="foot">
        {anyMissingAmount && <p>— 는 그곳에서 값을 알려주지 않았다는 뜻이에요.</p>}
        <p>세로선은 오늘비의 답이에요.</p>
      </div>
    </div>
  );
}

function Gauge({ blocks, now, open, onToggle }: {
  blocks: StripBlock<AnswerBlock>[];
  now: number;
  open: string | null;
  onToggle(key: string, button: HTMLButtonElement): void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button.gc");
    if (!target) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button.gc")];
    const index = all.indexOf(target);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : null;
    if (next === null || !all[next]) return;
    event.preventDefault();
    all[next].focus();
  };
  return (
    <div className="gauge" role="group" aria-label="3시간 단위 예보" onKeyDown={onKeyDown} style={{ "--n": blocks.length } as CSSProperties}>
      {blocks.map(({ block, key, tomorrow }, index) => {
        const { past, current } = blockClock(block, now);
        const p = shownPercent(block.probability);
        // Mark the first block of the next day so a strip that crosses midnight says so.
        const nextDay = tomorrow && (index === 0 || !blocks[index - 1].tomorrow);
        const end = block.startHour + 3;
        return (
          <button
            key={key}
            type="button"
            className={`gc${past ? " past" : ""}`}
            aria-expanded={open === key}
            aria-controls="cmp-block"
            aria-label={`${hourLabel(block.startHour)}부터 ${hourLabel(end)}까지${tomorrow ? "(내일)" : ""}, 비 올 확률 ${p === null ? "알 수 없음" : `${p}퍼센트`}, 강수량 ${block.amountMm === null ? "알 수 없음" : `${mmText(block.amountMm)}`}${current ? ", 지금" : ""}${past ? ", 지난 시간" : ""}`}
            onClick={(event) => onToggle(key, event.currentTarget)}
          >
            <span className={`nt${nextDay && !current ? " nd" : ""}`} aria-hidden="true">{current ? "지금" : nextDay ? "내일" : ""}</span>
            <span className="gp num" aria-hidden="true">{p === null ? "—" : <>{p}<span>%</span></>}</span>
            <span className="tank" aria-hidden="true">
              {p !== null && p > 0 && (
                <i className="wl" style={{ height: `${p}%` }}>{open === key && <b className="rg" />}</i>
              )}
            </span>
            <span className="gt" aria-hidden="true">{block.startHour}–{end}시</span>
            <span className="gm" aria-hidden="true">{mmText(block.amountMm)}</span>
          </button>
        );
      })}
    </div>
  );
}

function updatedAt(receivedAt: number): string {
  const [hour, minute] = kstStamp(receivedAt).slice(11).split(":").map(Number);
  return `${hour < 12 ? "오전" : "오후"} ${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")}`;
}

export function ForecastView({ forecast, location, receivedAt }: {
  forecast: LocalForecastView;
  location: ChosenForecastLocation;
  receivedAt: number;
}) {
  const { now, refresh, refreshFailed, showChooser } = useForecastSession();
  const days = buildDays(forecast);
  const tabs = days.filter((entry) => entry.day.label === "오늘" || entry.day.label === "내일");
  const [tabIndex, setTabIndex] = useState(0);
  const [openBlock, setOpenBlock] = useState<string | null>(null);
  const [openDay, setOpenDay] = useState<number | null>(null);
  const comparisonRef = useRef<HTMLDivElement>(null);
  const comparisonTriggerRef = useRef<HTMLButtonElement>(null);
  const selected = tabs[Math.min(tabIndex, tabs.length - 1)] ?? days[0];
  const day = selected?.day;
  const p = shownPercent(day?.probability);
  useWaterScene({ mode: "strip", percent: p, demo: false });

  useEffect(() => {
    const comparison = comparisonRef.current;
    const heading = comparison?.querySelector("h3");
    if (!openBlock || !comparison || !heading) return;
    const top = comparison.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight - 120) {
      comparison.scrollIntoView({ block: "start" });
      heading.focus({ preventScroll: true });
    }
  }, [openBlock]);

  useEffect(() => {
    if (openDay === null) return;
    const panel = document.getElementById(`cmp-day-${openDay}`);
    const first = panel?.querySelector("li");
    const trigger = panel?.previousElementSibling;
    if (!trigger || !first) return;
    const viewport = window.visualViewport;
    const offset = viewport?.offsetTop ?? 0;
    const top = Math.floor(trigger.getBoundingClientRect().top - offset);
    const bottom = first.getBoundingClientRect().bottom - offset;
    const overflow = Math.ceil(bottom - (viewport?.height ?? window.innerHeight));
    // Never scroll the focused day offscreen to fit an enlarged comparison.
    if (top < 0 || overflow > 0) {
      window.scrollBy({ top: top < 0 ? top : Math.min(top, overflow), behavior: "instant" });
    }
  }, [openDay]);

  if (!selected || !day) {
    return (
      <div className="strip">
        <div className="wrap pagehead state">
          <h1 className="state-h" id="forecast-heading" tabIndex={-1}>이 위치의 예보를 찾지 못했어요</h1>
          <p className="words">지금은 예보를 내는 곳이 없어요. 잠시 뒤에 다시 불러와 주세요.</p>
          <div className="actions">
            <button type="button" className="btn2 primary" onClick={refresh}>다시 불러오기</button>
            <button type="button" className="btn2" onClick={showChooser}>다른 지역 보기</button>
          </div>
        </div>
      </div>
    );
  }

  const answerDays = tabs.length ? tabs : [selected];
  const description = describeForecastLocationSelection(location.selection);
  const todayDate = days[0]?.day.date;
  const currentDate = kstStamp(now).slice(0, 10);
  const dateChanged = todayDate !== undefined && currentDate > todayDate;
  const consecutive = days.every(({ day }, index) => day.date === shiftDate(currentDate, -index));
  // A stale or silent service is already out of the blocks; say so rather than let the page look complete.
  const degraded = (forecast.hourlyComparison?.sources ?? []).filter((source) => source.status !== "fresh").length;
  const query = placeQuery(location);
  const stationName = forecast.grades?.stationName ?? null;
  const members = day.members.map((member) => member.name);

  // 오늘 rolls: the block the clock is in comes first and tomorrow's blocks follow it.
  // Other days, or a 오늘 with nothing left to show, keep their fixed 0–24 blocks.
  const live = day.label === "오늘" ? rollingBlocks(days.map((entry) => entry.blocks), now) : [];
  const rolling = live.length > 0;
  const strip: StripBlock<AnswerBlock>[] = rolling
    ? live
    : (selected.blocks ?? []).map((block) => ({ block, key: `${block.date}-${block.startHour}`, tomorrow: false }));
  const opened = strip.find((entry) => entry.key === openBlock) ?? null;
  const leader = day.date === forecast.targetDate ? forecast.grades?.leader : null;

  const pick = (index: number) => {
    setTabIndex(index);
    setOpenBlock(null);
  };

  return (
    <>
      <div className="strip">
        <div className="wrap pagehead">
          <div className="tabs" role="group" aria-label="날짜">
            {tabs.map((entry, index) => (
              <button key={entry.day.date} type="button" aria-pressed={entry === selected} onClick={() => pick(index)}>
                {entry.day.label} {percentText(entry.day.probability)}
              </button>
            ))}
          </div>
          <div className="loc">
            <span className="loc-date">
              {answerDays.map((entry) => (
                <span key={entry.day.date} className={entry !== selected ? "inactive-day" : undefined}>
                  {forecast.locationName} · {monthDayWeekday(entry.day.date)}
                </span>
              ))}
            </span>
            <button type="button" className="linkbtn" onClick={showChooser}>다른 지역 보기</button>
          </div>
          <div className="answer">
            {answerDays.map((entry) => {
              const probability = shownPercent(entry.day.probability);
              const umbrella = umbrellaCopy(entry.day.probability);
              const { words, window: rainWindow } = describeRainWindow(entry.blocks);
              const active = entry === selected;
              return (
                <Fragment key={entry.day.date}>
                  <div className={active ? "big num" : "big num inactive-day"} aria-hidden="true">
                    {probability === null ? "—" : <>{probability}<sup>%</sup></>}
                  </div>
                  <div className={active ? "say" : "say inactive-day"} aria-hidden={active ? undefined : true}>
                    <div className="lbl">
                      {entry.day.label} 비가 올 확률 <span className="sr">{probability === null ? "알 수 없음" : `${probability}퍼센트`}</span>
                    </div>
                    {active ? (
                      <h1 id="forecast-heading" tabIndex={-1}>{umbrella?.title ?? "비 올 확률을 아직 알 수 없어요"}</h1>
                    ) : (
                      <div className="answer-title">{umbrella?.title ?? "비 올 확률을 아직 알 수 없어요"}</div>
                    )}
                    {words && <p className="words">{words}{rainWindow ? ` · ${rainWindow}` : ""}</p>}
                    <p className="meta">
                      예상 강수량 {mmText(entry.day.amountMm)} · 최고 {temperatureText(entry.high)} 최저 {temperatureText(entry.low)}
                    </p>
                  </div>
                </Fragment>
              );
            })}
          </div>
          <p className="trust">
            {serviceCount(forecast.comparedProviderCount)}의 예보를 비교했어요. <Link href={`/grades${query}`}>성적표 보기</Link>
          </p>
        </div>
      </div>

      <div className="wrap">
        {(dateChanged || refreshFailed || degraded > 0) && (
          <div className="notes" role="status">
            {dateChanged && <p>날짜가 바뀌었어요. 새로 불러오면 오늘 예보를 볼 수 있어요.</p>}
            {refreshFailed && <p>새 예보를 불러오지 못해 이전 예보를 보여드려요.</p>}
            {degraded > 0 && <p>{serviceCount(degraded)}은 최신 예보를 받지 못해 이전 응답이거나 비교에서 빠져 있어요.</p>}
            {(dateChanged || refreshFailed) && <button type="button" className="btn2" onClick={refresh}>새로 불러오기</button>}
          </div>
        )}

        <section className="blk hourly" aria-labelledby="h-hours" onKeyDown={(event) => {
          if (event.key !== "Escape" || !opened) return;
          event.preventDefault();
          setOpenBlock(null);
          comparisonTriggerRef.current?.focus();
        }}>
          <div className="sech">
            <h2 id="h-hours">{rolling ? hourlyEnd(live[live.length - 1].block, now) : `${day.label} 시간대별`}</h2>
            <p>3시간마다 비 올 확률과 강수량</p>
          </div>
          {strip.length > 0 ? (
            <>
              <Gauge blocks={strip} now={now} open={openBlock} onToggle={(key, button) => {
                comparisonTriggerRef.current = button;
                if (openBlock !== key) {
                  window.dispatchEvent(new window.CustomEvent("product-action", { detail: "interval_opened" }));
                  if (process.env.NEXT_PUBLIC_ACTION_METRICS === "1" && window.va) {
                    track("interval_opened");
                  }
                }
                setOpenBlock(openBlock === key ? null : key);
              }} />
              <div className="gleg">
                <p>물이 찬 높이가 비 올 확률이에요.</p>
                <p>점선은 {UMBRELLA_STRONG}%예요. 이때부터는 우산을 꼭 챙기세요.</p>
              </div>
              <div id="cmp-block" ref={comparisonRef}>
                {opened ? (
                  <BlockComparison day={days.find((entry) => entry.day.date === opened.block.date)?.day ?? day} block={opened.block} />
                ) : (
                  <p className="hint">시간을 누르면 {serviceCount(members.length || forecast.comparedProviderCount)}의 예보를 나란히 볼 수 있어요.</p>
                )}
              </div>
            </>
          ) : (
            <div className="empty" role="status">
              <p>시간대별 예보를 불러오지 못했어요.</p>
              <button type="button" className="btn2" onClick={refresh}>다시 불러오기</button>
            </div>
          )}
          {leader && (
            <p className="badge">요즘 이 지역 내일 하루 비 올 확률을 가장 잘 맞힌 곳: <b>{leader.name}</b></p>
          )}
        </section>

        <section className="blk" aria-labelledby="h-week">
          <div className="sech">
            <h2 id="h-week">{consecutive ? `앞으로 ${days.length}일` : "날짜별 예보"}</h2>
            <p>{forecastRange(days[0].day.date, days[days.length - 1].day.date)}</p>
          </div>
          <ul className="week">
            {days.map((entry, index) => {
              const w = entry.day;
              const wp = shownPercent(w.probability);
              return (
                <li key={w.date}>
                  <button
                    type="button"
                    className="day"
                    aria-expanded={openDay === index}
                    aria-controls={`cmp-day-${index}`}
                    aria-label={`${dayName(w)}, 비 올 확률 ${wp === null ? "알 수 없음" : `${wp}퍼센트`}, 강수량 ${mmText(w.amountMm)}, 최고 ${temperatureText(entry.high)} 최저 ${temperatureText(entry.low)}`}
                    onClick={() => setOpenDay(openDay === index ? null : index)}
                  >
                    <span className="d">{dayName(w)}</span>
                    <span className="lvl" aria-hidden="true"><i style={{ width: `${wp ?? 0}%` }} /></span>
                    <span className="pp num" aria-hidden="true">{wp === null ? "—" : <>{wp}<span>%</span></>}</span>
                    <span className="mm" aria-hidden="true">{mmText(w.amountMm)}</span>
                    <span className="tmp" aria-hidden="true">{temperatureText(entry.high)} / {temperatureText(entry.low)}</span>
                  </button>
                  <div id={`cmp-day-${index}`}>
                    {openDay === index && (
                      <DayComparison day={w} />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {openDay === null && <p className="hint">날짜를 누르면 {serviceCount(members.length || forecast.comparedProviderCount)}의 하루 예보를 나란히 볼 수 있어요.</p>}
        </section>

        <footer className="foot">
          <p>
            {forecast.locationName}
            {location.selection.kind === "device" || forecast.locationName === DEVICE_PLACEHOLDER_NAME
              ? ` · ${description.source} · ${description.precision}`
              : ` · ${description.precision}`}
            {stationName ? ` · ${stationName} 관측소 기준` : ""} · {updatedAt(receivedAt)} 업데이트
          </p>
          <p>예보: {members.length ? members.join(" · ") : "Open-Meteo · 기상청 · Pirate Weather · WeatherAPI · Visual Crossing"}.</p>
          <p>관측 검증: 기상청 ASOS.</p>
          <p>방문과 시간대별 예보 조회를 집계할 때 선택한 지역과 좌표는 보내지 않아요.</p>
        </footer>
      </div>
    </>
  );
}

function BlockComparison({ day, block }: { day: LocalForecastWeekDay; block: AnswerBlock }) {
  const rows = block.members.map((member) => ({ name: member.name, probability: member.probability, amountMm: member.amountMm }));
  const spread = spreadSentence(rows);
  return (
    <Comparison
      id="cmp-block-body"
      headingId="cmp-block-heading"
      title={`${day.label} ${hourLabel(block.startHour)}부터 3시간`}
      sub={<p>{spread ? `같은 시간인데 ${spread}` : "같은 시간에 각 곳이 내놓은 예보예요."}</p>}
      me={{ probability: block.probability, amountMm: block.amountMm }}
      rows={rows}
    />
  );
}

function DayComparison({ day }: { day: LocalForecastWeekDay }) {
  // Whole-day numbers, never the strongest block.
  const rows = day.members.map((member) => ({ name: member.name, probability: member.probability, amountMm: member.amountMm }));
  const spread = spreadSentence(rows);
  return (
    <Comparison
      id={`cmp-day-body-${day.date}`}
      title={`${dayName(day)} 하루 비교`}
      sub={<><p>하루 전체로 본 확률과 강수량이에요.</p>{spread && <p>{spread}</p>}</>}
      me={{ probability: day.probability, amountMm: day.amountMm }}
      rows={rows}
    />
  );
}
