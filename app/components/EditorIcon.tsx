import type { SVGProps } from "react";

const paths = {
  edit: "M16 3l5 5M4 20l4-1L21 6a2.1 2.1 0 0 0-3-3L5 16l-1 4z",
  check: "M5 12l4 4L19 6",
  close: "M6 6l12 12M6 18L18 6",
  plus: "M12 5v14M5 12h14",
  trash: "M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6",
  search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8",
  phone: "M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 8V5z",
  stop: "M6 6h12v12H6z",
  loader: "M21 12a9 9 0 1 1-9-9",
  attachment: "M8 13l7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l10-10M7 14l8-8",
  file: "M14 2H5v20h14V7l-5-5zM14 2v6h5M8 12h8M8 16h6",
  external: "M14 3h7v7M21 3L10 14M10 3H3v18h18v-7",
  calendar: "M4 5h16v16H4zM4 10h16M8 3v4M16 3v4",
  products: "M12 3l9 5-9 5-9-5 9-5zM3 8v9l9 5 9-5V8M12 13v9",
  tag: "M3 3h8l10 10-8 8L3 11V3zM7 7h.01",
  remarks: "M4 4h16v13H9l-5 4V4zM8 8h8M8 12h6",
  refresh: "M20 7V3l-4 4M20 7A9 9 0 1 0 21 14",
  alert: "M12 3L2 21h20L12 3zM12 9v5M12 17h.01",
  zoomIn: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0M10 6v8M6 10h8",
  zoomOut: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0M6 10h8",
  previous: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  download: "M12 3v12M7 10l5 5 5-5M4 16v5h16v-5",
} as const;

export default function EditorIcon({ name, className = "h-4 w-4", ...props }: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
    strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} {...props}><path d={paths[name]} /></svg>;
}
