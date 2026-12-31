import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "Pyro — PyrexxAI Lead Engine";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 80,
          background: "linear-gradient(160deg, #f1f7fe 0%, #f5f8fc 46%, #faf6ff 100%)",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 24 }}>
          <div
            style={{
              width: 84,
              height: 84,
              borderRadius: 22,
              background: "linear-gradient(135deg, #0369a1 0%, #0ea5e9 48%, #7c5cc4 100%)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#ffffff",
              fontSize: 46,
              fontWeight: 700,
            }}
          >
            P
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <span style={{ fontSize: 60, fontWeight: 700, color: "#0f172a", letterSpacing: -1 }}>Pyro</span>
            <span style={{ fontSize: 24, color: "#64748b" }}>PyrexxAI Lead Engine</span>
          </div>
        </div>
        <div style={{ marginTop: 44, fontSize: 34, lineHeight: 1.35, color: "#334155", maxWidth: 980 }}>
          Clinic discovery, verified decision-maker contacts, and auditable exports from one operator console.
        </div>
      </div>
    ),
    size
  );
}
