import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: "var(--accent)",
          hover: "var(--accent-hover)",
          subtle: "var(--accent-bg)",
          border: "var(--accent-border)",
        },
        surface: {
          canvas: "var(--bg)",
          card: "var(--surface)",
          muted: "var(--surface-2)",
        },
        ink: {
          DEFAULT: "var(--text)",
          secondary: "var(--text-secondary)",
          muted: "var(--muted)",
        },
        line: "var(--border)",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "var(--font-sans)"],
        mono: ["var(--font-mono)"],
      },
      boxShadow: {
        card: "var(--shadow-xs)",
        float: "var(--shadow-md)",
      },
      borderRadius: {
        card: "var(--radius-lg)",
      },
    },
  },
} satisfies Config;
