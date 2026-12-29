const shapes = {
  films: 'M3 8h18v12H3zM6 4h12M10 12l4 2-4 2z',
  trim: 'M6 3v18M18 3v18M6 7h12M6 17h12M2 10v4m20-4v4',
  chapters: 'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5-7 5Z',
  captions: 'M3 5h18v14H3zM6 12h4m4 0h4M6 15h12',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  inspect: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6M10 7v6M7 10h6',
  convert: 'M3 8h17l-4-4M21 16H4l4 4',
  extract: 'M12 3v12l-5-5m5 5 5-5M4 16v4h16v-4',
  designs: 'M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z',
  motion: 'M2 8h5M2 16h5M1 12h5M10 4l12 8-12 8Z',
  sound: 'M9 17V5l11-2v12M9 9l11-2M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M20 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0',
  layers: 'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  pages: 'M3 4h18v12H3zM6 20h12',
  settings: 'M3 6h9m4 0h5M3 18h4m4 0h10M3 12h2m4 0h12M16 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M9 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  pin: 'M8 3h8m-7 0v6l-4 5v1h14v-1l-4-5V3m-3 12v6',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  collapse: 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6',
  close: 'M5 5l14 14M5 19 19 5',
  copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
  arrow: 'M6 9l6 6 6-6',
  video: 'M3 5h12v14H3zM15 10l6-3v10l-6-3',
  tick: 'M4 12l5 5L20 6',
  warning: 'M12 3 1 21h22ZM12 9v5m0 3v.2',
  activity: 'M2 12h4l3-8 5 16 3-8h5',
  type:'M4 7V4h16v3m-8-3v16m-4 0h8',
  button:'M5 5h14q3 0 3 3v8q0 3-3 3H5q-3 0-3-3V8q0-3 3-3ZM10 9l5 3-5 3Z',
  tv:'M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Zm4 17h8',
  guide:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6M7 7h10v10H7Z',
  move:'M3 12h18M12 3v18M6 9l-3 3 3 3M18 9l3 3-3 3M9 6l3-3 3 3M9 18l3 3 3-3',
  sun: 'M12 3V1m0 22v-2M3 12H1m22 0h-2M5.6 5.6 4 4m16 16-1.6-1.6M5.6 18.4 4 20M20 4l-1.6 1.6M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z',
  moon: 'M20.6 14A9 9 0 0 1 10 3.4 9 9 0 1 0 20.6 14Z',
  picture: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 16l5-5 4 4 4-4 5 5M16 8h.1',
  undo: 'M9 5 3 10l6 5M3 10h11a6 6 0 0 1 6 6v3',
  redo: 'M15 5l6 5-6 5M21 10H10a6 6 0 0 0-6 6v3',
  add: 'M12 5v14M5 12h14',
  save: 'M12 15V3m-5 5 5-5 5 5M4 13v7h16v-7',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l3 3 5-6',
  trash: 'M4 6h16m-11 0V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  next: 'M5 5l10 7-10 7ZM19 5v14',
  prev: 'M19 5 9 12l10 7ZM5 5v14',
  play: 'M6 4l13 8-13 8Z',
  pause: 'M8 5v14m8-14v14',
  right: 'M9 5l7 7-7 7',
  pencil: 'm14 6 4 4M4 20l4-1L20 7l-3-3L5 16z',
  flip: 'M9 6C5 6 2 9 2 12s4 6 10 6 10-3 10-6c0-2-2-4-4-5M6 3l3 3-3 3M12 3v18',
  disc: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M6 12a6 6 0 0 1 6-6m0 12a6 6 0 0 0 6-6',
};

export function Icon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg
      className="glyph"
      viewBox="0 0 24 24"
      fill={name === 'play' ? 'currentColor' : 'none'}
      aria-hidden="true"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={name === 'pause' ? 3 : 1.8}
    >
      <path d={shapes[name]} />
    </svg>
  );
}
