"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { EXAMPLE_FORECAST_LOCATIONS } from "@/lib/exampleLocations";
import type { ForecastLocationSearchResult } from "@/lib/locationSearch";
import { DEVICE_PLACEHOLDER_NAME, type ChosenForecastLocation } from "@/lib/ui/place";
import { useLocationCandidateSearch } from "./useLocationCandidateSearch";

const SEARCH_MESSAGES = {
  "too-short": "지역 이름을 두 글자 이상 입력해 주세요.",
  invalid: "검색어를 알아보지 못했어요. 시·구·동 이름으로 더 짧게 입력해 주세요.",
  "rate-limited": "검색 요청이 많아요. 잠시 뒤에 다시 시도해 주세요.",
  "not-configured": "여기서는 지역 검색을 쓸 수 없어요. 아래 도시를 고르거나 현재 위치를 사용해 주세요.",
  unavailable: "지역 검색이 잠시 원활하지 않아요. 다시 시도해 주세요.",
  empty: "대한민국 안에서 일치하는 행정구역을 찾지 못했어요. 시·구·동을 함께 입력해 보세요.",
} as const;

/**
 * The three ways in: type a Korean place name, use the device location, or pick
 * one of four example places. Search is a combobox; arrow keys move through the
 * matches and Enter picks one.
 */
export function LocationSearch({ onChoose, autoFocus = false }: {
  onChoose(input: ChosenForecastLocation): void;
  autoFocus?: boolean;
}) {
  const search = useLocationCandidateSearch();
  const { query, results } = search;
  const [expanded, setExpanded] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [locating, setLocating] = useState(false);
  const listboxId = useId();
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const revealResult = useRef(false);
  const fixGeneration = useRef(0);
  const composing = useRef(false);
  const [composition, setComposition] = useState<string | null>(null);
  const searching = search.status === "searching";
  const visibleResults = expanded ? results : [];
  const message = notice ?? (composition === null && search.status in SEARCH_MESSAGES
    ? SEARCH_MESSAGES[search.status as keyof typeof SEARCH_MESSAGES]
    : null);
  const messageShown = !searching && message !== null;

  useEffect(() => () => { fixGeneration.current += 1; }, []);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // A tap outside the field does not necessarily move focus in Safari.
  useEffect(() => {
    if (!expanded || (!searching && !results.length)) return;
    const dismiss = (event: PointerEvent) => {
      if (!fieldRef.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [expanded, searching, results.length]);

  // Reveal the initial match and keyboard selections, never chase pointer hover.
  useLayoutEffect(() => {
    const list = listRef.current;
    const option = list?.children[activeIndex];
    if (!expanded || !list || !option) return;
    const viewport = window.visualViewport;
    const reveal = (scrollPage: boolean) => {
      const input = inputRef.current?.getBoundingClientRect();
      if (!input) return;
      const height = viewport?.height ?? window.innerHeight;
      const top = list.getBoundingClientRect().top;
      // On short screens scroll within the list before scrolling the input away.
      const available = Math.max(44, Math.floor(height - (top - input.top)));
      list.style.maxHeight = `min(15rem, ${available}px)`;
      // A tall match can exceed the popup. Reveal its name before its secondary label.
      const target = option.clientHeight > list.clientHeight ? option.querySelector("span") ?? option : option;
      const selected = target.getBoundingClientRect();
      const bottom = top + list.clientHeight;
      if (selected.top < top || selected.height > list.clientHeight) list.scrollTop += Math.floor(selected.top - top);
      else if (selected.bottom > bottom) list.scrollTop += Math.ceil(selected.bottom - bottom);
      if (!scrollPage) return;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + height;
      const visible = target.getBoundingClientRect();
      const room = Math.max(0, Math.floor(input.top - viewportTop));
      if (visible.bottom > viewportBottom) {
        window.scrollBy({ top: Math.min(room, Math.ceil(visible.bottom - viewportBottom)), behavior: "instant" });
      } else if (visible.top < viewportTop) {
        window.scrollBy({ top: visible.top - viewportTop, behavior: "instant" });
      }
    };
    reveal(revealResult.current);
    revealResult.current = false;
    const resize = () => reveal(viewport?.scale === 1 && document.activeElement === inputRef.current);
    viewport?.addEventListener("resize", resize);
    return () => viewport?.removeEventListener("resize", resize);
  }, [activeIndex, expanded, results]);

  // An in-flight search must not land on a place the visitor already committed.
  const commit = (choice: ChosenForecastLocation) => {
    fixGeneration.current += 1;
    search.cancel();
    onChoose(choice);
  };

  const chooseResult = (result: ForecastLocationSearchResult) => {
    commit({
      // The fully qualified label: dozens of Korean towns share a 동 name.
      name: result.label || result.name,
      latitude: result.latitude,
      longitude: result.longitude,
      elevationM: result.elevationM,
      selection: { kind: "area", areaKind: result.kind },
    });
  };

  const useCurrentLocation = () => {
    if (locating) return;
    setLocationNotice(null);
    if (!navigator.geolocation) {
      setLocationNotice("이 브라우저에서는 위치 기능을 쓸 수 없어요. 지역 이름을 검색해 주세요.");
      return;
    }
    setLocating(true);
    const fix = ++fixGeneration.current;
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (fix !== fixGeneration.current) return;
        setLocating(false);
        commit({
          name: DEVICE_PLACEHOLDER_NAME,
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          elevationM:
            position.coords.altitude !== null && Number.isFinite(position.coords.altitude) ? position.coords.altitude : null,
          selection: {
            kind: "device",
            accuracyM: Number.isFinite(position.coords.accuracy) && position.coords.accuracy >= 0 ? position.coords.accuracy : null,
          },
        });
      },
      (error) => {
        if (fix !== fixGeneration.current) return;
        setLocating(false);
        setLocationNotice(
          error.code === 1
            ? "위치 권한이 꺼져 있어요. 지역 이름을 검색해 주세요."
            : "위치를 확인하지 못했어요. 지역 이름을 검색해 주세요.",
        );
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
    );
  };

  const move = (delta: 1 | -1) => {
    if (results.length === 0) return;
    const last = results.length - 1;
    if (!expanded) {
      revealResult.current = true;
      setExpanded(true);
      setActiveIndex(delta === 1 ? 0 : last);
      return;
    }
    const next = delta === 1 ? (activeIndex + 1) % results.length : activeIndex <= 0 ? last : activeIndex - 1;
    revealResult.current = next !== activeIndex;
    setActiveIndex(next);
  };

  return (
    <div className="finder">
      <form
        className="search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (composing.current) return;
          const selected = visibleResults[activeIndex];
          if (selected) chooseResult(selected);
          else if (results.length) move(1);
          else if (query.trim().length < 2) setNotice(SEARCH_MESSAGES["too-short"]);
        }}
      >
        <div
          className="field"
          ref={fieldRef}
          onBlur={(event) => {
            if ((searching || results.length) && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
              setExpanded(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !composing.current && !event.nativeEvent.isComposing) {
              setExpanded(false);
              setActiveIndex(-1);
              setNotice(null);
            }
          }}
        >
          <label className="sr search-label" htmlFor="location-search">지역 검색</label>
          <input
            id="location-search"
            ref={inputRef}
            type="text"
            value={composition ?? query}
            placeholder="동네나 도시"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={80}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={visibleResults.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={visibleResults[activeIndex] ? `${listboxId}-option-${activeIndex}` : undefined}
            aria-busy={searching}
            onChange={(event) => {
              if (composing.current) {
                setComposition(event.target.value);
                return;
              }
              if (event.target.value === query) return;
              revealResult.current = true;
              search.updateQuery(event.target.value);
              setExpanded(true);
              setActiveIndex(0);
              setNotice(null);
            }}
            onCompositionStart={(event) => {
              composing.current = true;
              search.cancel();
              setExpanded(false);
              setComposition(event.currentTarget.value);
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              setComposition(null);
              revealResult.current = true;
              search.updateQuery(event.currentTarget.value);
              setActiveIndex(0);
              setExpanded(true);
              setNotice(null);
            }}
            onKeyDown={(event) => {
              if (composing.current || event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" && results.length > 0) {
                event.preventDefault();
                move(1);
              } else if (event.key === "ArrowUp" && results.length > 0) {
                event.preventDefault();
                move(-1);
              } else if (event.key === "Enter" && visibleResults[activeIndex]) {
                event.preventDefault();
                chooseResult(visibleResults[activeIndex]);
              }
            }}
          />
          <button type="submit" aria-disabled={searching || undefined}>{searching ? "찾는 중" : "검색"}</button>
          <ul
            id={listboxId}
            ref={listRef}
            className="results"
            aria-label="대한민국 행정구역 검색 결과"
            role="listbox"
            tabIndex={-1}
            hidden={visibleResults.length === 0}
          >
            {visibleResults.map((result, index) => (
              <li
                id={`${listboxId}-option-${index}`}
                key={result.id}
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseResult(result)}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span>{result.label}</span>
                <small>{result.alternateName ? `법정동 ${result.alternateName}` : "대표 위치"}</small>
              </li>
            ))}
          </ul>
        </div>
        <button type="button" className="btn2" onClick={useCurrentLocation} aria-disabled={locating || undefined} aria-busy={locating}>
          <i aria-hidden="true" />
          {locating ? "위치 확인 중" : "현재 위치 사용"}
        </button>
      </form>

      <div className="finder-notes" role="status" aria-live="polite">
        {searching && <p>지역을 찾는 중이에요.</p>}
        {messageShown && (
          <p>
            {message}
            {search.retryAvailable && (
              <>
                {" "}
                <button type="button" className="linkbtn" onClick={() => {
                  inputRef.current?.focus();
                  revealResult.current = true;
                  setExpanded(true);
                  setActiveIndex(0);
                  setNotice(null);
                  search.retry();
                }}>다시 시도</button>
              </>
            )}
          </p>
        )}
        {locationNotice && <p>{locationNotice}</p>}
      </div>

      <ul className="chips" aria-label="자주 찾는 도시">
        {EXAMPLE_FORECAST_LOCATIONS.map((example) => (
          <li key={example.name}>
            <button
              type="button"
              className="chip"
              onClick={() => commit({
                name: example.name,
                latitude: example.latitude,
                longitude: example.longitude,
                // An area's representative point carries no elevation; inventing one would feed the station gate a number nobody measured.
                elevationM: null,
                selection: example.selection,
              })}
            >
              {example.short}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
