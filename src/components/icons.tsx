/** Line icons of the editor, all on a 24 px grid */
const PATHS = {
  select: "M5 3l14 8-6 2-2 6L5 3z",
  blade: "M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12M9 6a3 3 0 11-6 0 3 3 0 016 0zM9 18a3 3 0 11-6 0 3 3 0 016 0z",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3",
  split: "M12 3v18M8 7H4v10h4M16 7h4v10h-4",
  trimLeft: "M9 4v16M13 7h7v10h-7M5 9l-2 3 2 3",
  trimRight: "M15 4v16M11 7H4v10h7M19 9l2 3-2 3",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  freeze: "M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9",
  marker: "M6 21V4h12l-3 4 3 4H6",
  magnet: "M6 4v8a6 6 0 0012 0V4h-4v8a2 2 0 01-4 0V4H6zM6 8h4M14 8h4",
  ripple: "M4 5v14M20 5v14M8 12h8M10.5 9L8 12l2.5 3M13.5 9l2.5 3-2.5 3",
  gaps: "M3 7h6v10H3zM15 7h6v10h-6M12 9v6",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  chevron: "M6 9l6 6 6-6",
  search: "M17 11a6 6 0 11-12 0 6 6 0 0112 0zM20 20l-4.5-4.5",
  eye: "M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM14.8 12a2.8 2.8 0 11-5.6 0 2.8 2.8 0 015.6 0z",
  eyeOff: "M4 4l16 16M9.5 5.8A10 10 0 0112 5.5c6.4 0 10 6.5 10 6.5a17 17 0 01-3 3.700M6 7.600A17 17 0 002 12s3.600 6.500 10 6.500a10 10 0 004-.8",
  sound: "M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4zM15.500 9a4 4 0 010 6M18 6.500a8 8 0 010 11",
  soundOff: "M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4zM16 9.500l5 5M21 9.500l-5 5",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 017 0v3",
  unlock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 016.700-1.400",
  spark: "M12 3l1.900 5.600L19.500 10.500l-5.600 1.900L12 18l-1.900-5.600L4.500 10.500l5.600-1.900L12 3zM19 16v4M17 18h4",
  arrow: "M7 17L17 7M9 7h8v8",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  prev: "M7 5v14M18 6l-8 6 8 6V6z",
  next: "M17 5v14M6 6l8 6-8 6V6z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  link: "M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1",
  play: "M8 5v14l11-7L8 5z",
  more: "M4.500 12a1 1 0 102 0 1 1 0 10-2 0M11 12a1 1 0 102 0 1 1 0 10-2 0M17.500 12a1 1 0 102 0 1 1 0 10-2 0",
  phone: "M7 3h10v18H7zM10 6h4M10 17h2",
  back: "M19 12H5M11 6l-6 6 6 6",
  text: "M5 6h14M12 6v13M8.5 19h7",
  sticker: "M4 12a8 8 0 1116 0v3l-5 5H7a3 3 0 01-3-3v-5zM15 20v-4a1 1 0 011-1h4",
  layers: "M12 4l9 5-9 5-9-5 9-5zM4 14l8 4.5 8-4.5",
  film: "M4 5h16v14H4zM8 5v14M16 5v14M4 9.7h4M4 14.300h4M16 9.700h4M16 14.300h4",
  music: "M9 18V6l11-2v12M9 18a2.500 2.500 0 11-5 0 2.500 2.500 0 015 0zM20 16a2.500 2.500 0 11-5 0 2.500 2.500 0 015 0z",
  cut: "M4 6l8 6-8 6V6zM20 6l-8 6 8 6V6z",
  tracks: "M4 5h16M4 19h16M12 8.500v7M9.500 10.500L12 8l2.500 2.500M9.500 13.500L12 16l2.500-2.500",
  full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "w-4 h-4" }: { name: IconName; className?: string }) {
  return (
    <svg className={`${className} shrink-0`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function GitHubMark({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 .2a8 8 0 00-2.530 15.590c.4.070.550-.170.550-.380l-.010-1.490c-2.010.370-2.530-.490-2.690-.940-.090-.230-.480-.940-.820-1.130-.280-.150-.680-.520-.010-.530.630-.010 1.080.580 1.230.820.720 1.210 1.870.870 2.330.660.070-.520.280-.870.510-1.070-1.780-.200-3.640-.890-3.640-3.950 0-.870.310-1.590.820-2.150-.080-.200-.360-1.020.080-2.120 0 0 .670-.210 2.200.820a7.600 7.600 0 014 0c1.530-1.040 2.200-.820 2.200-.820.440 1.100.160 1.920.080 2.120.510.560.820 1.270.820 2.150 0 3.070-1.870 3.750-3.650 3.950.290.250.540.730.540 1.480l-.010 2.200c0 .210.150.460.550.380A8 8 0 008 .2z" />
    </svg>
  );
}
