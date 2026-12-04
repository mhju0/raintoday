import { ImageResponse } from "next/og";

export const alt = "오늘비 (raintoday): Korea rain forecast, compared and graded";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * Latin only on purpose: `next/og` renders with a bundled Latin face, and any
 * Hangul here would come out as tofu unless a Korean font were embedded in the
 * build. The page itself stays Korean. The rings echo the water on the site.
 */
export default function OpengraphImage() {
  const rings = [220, 400, 600, 820];
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          position: "relative",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "linear-gradient(160deg, #0b2036 0%, #06121f 70%)",
          color: "#eaf3fb",
          fontFamily: "sans-serif",
          overflow: "hidden",
        }}
      >
        {rings.map((diameter, index) => (
          <div
            key={diameter}
            style={{
              position: "absolute",
              right: 120 - diameter / 2,
              bottom: 120 - diameter / 2,
              width: diameter,
              height: diameter,
              borderRadius: diameter,
              border: `${3 - index * 0.5}px solid rgba(116, 184, 247, ${0.75 - index * 0.17})`,
            }}
          />
        ))}
        <div style={{ display: "flex", fontSize: 30, fontWeight: 700, letterSpacing: 6 }}>RAIN TODAY</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", fontSize: 84, fontWeight: 700, letterSpacing: -2, maxWidth: 760 }}>
            Will it rain? One answer.
          </div>
          <div style={{ display: "flex", fontSize: 28, color: "#a9bdcf" }}>
            Five forecasts, graded against the rain that fell.
          </div>
        </div>
        <div style={{ display: "flex", fontSize: 22, color: "#74b8f7", letterSpacing: 1 }}>
          Open-Meteo · KMA · Pirate Weather · WeatherAPI · Visual Crossing
        </div>
      </div>
    ),
    size,
  );
}
