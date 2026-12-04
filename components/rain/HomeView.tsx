"use client";

import { ErrorScreen, LoadingScreen } from "./StateScreens";
import { ForecastView } from "./ForecastView";
import { useForecastSession } from "./ForecastSession";
import { LocationSearch } from "./LocationSearch";
import { useWaterScene } from "./RainShell";

function Landing() {
  const { choose, notice, hasPrevious, goBack, session } = useForecastSession();
  useWaterScene({ mode: "full", percent: null, demo: true });
  return (
    <div className="wrap landing">
      <h1>
        <span>다섯 곳의 예보를 비교해서,</span> <span>우산이 필요한 날만 알려드려요</span>
      </h1>
      <p className="lede">실제로 내린 비와 맞춰 본 결과로, 하나의 답을 드려요.</p>
      {notice && <p className="calm" role="status">{notice}</p>}
      <LocationSearch onChoose={choose} autoFocus={session.kind === "idle" && hasPrevious} />
      <p className="cap">지금 물결은 예시예요. 지역을 고르면 그곳의 예보대로 내려요.</p>
      {hasPrevious && (
        <button type="button" className="linkbtn back" onClick={goBack}>이전 예보로 돌아가기</button>
      )}
      <div className="privacy">
        <p>현재 위치 좌표는 예보를 위해 서버와 날씨 제공사에 보내고, 계정이나 DB에는 저장하지 않아요.</p>
        <p>다시 열었을 때 바로 보여드리려고 마지막으로 고른 위치만 이 기기에 저장해요.</p>
        <p>지역 검색어는 Kakao에 전달되고, 검색 응답은 저장하지 않아요.</p>
      </div>
    </div>
  );
}

export function HomeView() {
  const { session } = useForecastSession();
  if (session.kind === "loading") return <LoadingScreen label={session.label} />;
  if (session.kind === "error") return <ErrorScreen error={session.error} canRetry={session.retry !== null} />;
  if (session.kind === "ready") return <ForecastView forecast={session.forecast} location={session.location} receivedAt={session.receivedAt} />;
  return <Landing />;
}
