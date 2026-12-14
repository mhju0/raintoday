"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useForecastSession } from "./ForecastSession";
import { useWaterScene } from "./RainShell";

/** A calm full-width head on the water strip, shared by the loading and error states. */
function StateScreen({ place, heading, headingId, loading, children }: {
  place?: string;
  heading: string;
  headingId?: string;
  loading?: boolean;
  children: React.ReactNode;
}) {
  useWaterScene({ mode: "strip", percent: null, demo: false });
  return (
    <div className={loading ? "strip loading-state" : "strip"}>
      <div className="wrap pagehead state">
        {place && <p className="loc">{place}</p>}
        <h1 className="state-h" id={headingId} tabIndex={-1}>{heading}</h1>
        {children}
      </div>
    </div>
  );
}

export function LoadingScreen({ label }: { label: string }) {
  const { hasPrevious, goBack } = useForecastSession();
  return (
    <StateScreen place={label} heading="예보를 불러오는 중이에요" loading>
      <p className="words">다섯 곳의 예보를 모으고 있어요. 응답하지 않는 곳은 비교에서 빠져요.</p>
      <div className="actions">
        <button type="button" className="btn2" id="forecast-cancel" onClick={goBack}>
          {hasPrevious ? "취소하고 이전 예보 보기" : "취소"}
        </button>
      </div>
    </StateScreen>
  );
}

export function ErrorScreen({ error, canRetry }: { error: "out-of-area" | "busy" | "failed"; canRetry: boolean }) {
  const { hasPrevious, goBack, retry, showChooser } = useForecastSession();
  const pathname = usePathname();
  const chooserClass = canRetry ? "btn2" : "btn2 primary";
  const chooserLabel = canRetry ? "다른 지역 보기" : "지역 다시 고르기";
  const copy = {
    "out-of-area": {
      heading: "이 위치는 서비스 지역 밖이에요",
      body: "대한민국 안의 지역을 고르면 바로 예보를 볼 수 있어요. 이 좌표는 기기에 저장하지 않았어요.",
    },
    busy: {
      heading: "요청이 많아서 잠시 쉬고 있어요",
      body: "잠시 뒤에 다시 시도해 주세요. 저장된 위치는 지우지 않았어요.",
    },
    failed: {
      heading: "이 위치의 예보를 불러오지 못했어요",
      body: "네트워크나 예보 서비스 쪽 문제일 수 있어요. 저장된 위치는 지우지 않았어요.",
    },
  }[error];
  return (
    <StateScreen heading={copy.heading} headingId="forecast-error">
      <p className="words">{copy.body}</p>
      <div className="actions">
        {canRetry && <button type="button" className="btn2 primary" onClick={retry}>다시 시도</button>}
        {pathname && pathname !== "/" ? (
          <Link className={chooserClass} href="/?choose=1">{chooserLabel}</Link>
        ) : (
          <button type="button" className={chooserClass} onClick={showChooser}>{chooserLabel}</button>
        )}
        {hasPrevious && <button type="button" className="btn2" onClick={goBack}>이전 예보로 돌아가기</button>}
      </div>
    </StateScreen>
  );
}

/** The 성적표 and forecast pages when nothing has been chosen yet. */
export function NoPlaceScreen({ page }: { page: "grades" | "forecast" }) {
  return (
    <StateScreen heading={page === "grades" ? "성적표는 지역을 고른 뒤에 볼 수 있어요" : "지역을 먼저 골라 주세요"}>
      <p className="words">성적은 가까운 관측소의 실제 비와 맞춰 본 기록이라, 어느 지역인지 알아야 보여드릴 수 있어요.</p>
      <div className="actions">
        <Link className="btn2 primary" href="/?choose=1">지역 고르기</Link>
        <Link className="btn2" href="/grades/method">채점 방식 보기</Link>
        <Link className="btn2" href="/seoul">서울 예보 예시</Link>
      </div>
    </StateScreen>
  );
}

/** Unknown address: the same calm head, with the way back. */
export function MissingPageScreen() {
  return (
    <StateScreen place="404" heading="찾는 페이지가 없어요">
      <p className="words">주소를 다시 확인하거나, 예보 화면에서 지역을 골라 주세요.</p>
      <div className="actions">
        <Link className="btn2 primary" href="/">예보로 돌아가기</Link>
      </div>
    </StateScreen>
  );
}
