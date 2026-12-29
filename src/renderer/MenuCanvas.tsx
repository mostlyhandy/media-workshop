import {
  Montage,
  MovieBackdrop,
  MovieLayer,
  MotionSound,
  pageClock,
  useRun,
  type PageClock,
} from './MotionPlayback';
import {
  titleTrack,
  buttonTrack,
  cameraTrack,
  movingChapter,
  sampleTrack,
  trackFor,
} from '$lib/menuSequence';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { snapBox } from '$lib/menuLayers';
import { camera, filmBurn, lightArt, lightTravel, pageEntrance } from '$lib/menuMotion';
import { dvdRate } from '$lib/dvd';
import { chapterThumbnail, type Project } from '$lib/project';
import { microseconds } from '$lib/types/filmComposition.types';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import { projectFilmToSource, projectSourceToFilm } from '$lib/services/filmTimeline';
import { buttonArt, plainTitleBox, crop, headline, mat, prints, treatment, type Picture } from '$lib/menuArt';
import { constrainMenuElement, type MenuElementGeometry } from '$lib/utils/menu-geometry';
import { menuElementPlane, type MenuPageState, type MenuMediaSource } from '$lib/types/menu.types';
import { api } from './browser';
import { Player, useMedia } from './Player';

const requests = new Map<string, Promise<string>>();
function frameUrl(path: string, time: number) {
  const key = JSON.stringify([path, time]);
  const pending = requests.get(key);
  if (pending) return pending;
  const request = api.frameUrl(path, time).finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

function Cover({ path }: { path?: string }) {
  const { url, error } = useMedia(path);
  if (error) return <span role="status">{error}</span>;
  return url ? <img src={url} alt="" /> : null;
}

export function FilmArt({
  project,
  source,
  playing,
  clock,
  durationUs,
  moving,
}: {
  clock?: PageClock;
  durationUs?: number;
  moving?: boolean;
  project: Project;
  source: MenuMediaSource;
  playing: boolean;
}) {
  const film = project.composition.films.find((film) => film.id === source.filmId);
  const rate = dvdRate(project.settings.format);
  const timeline = useMemo(
    () => film && compileFilmSafely(film, project.composition.mediaAssets, rate),
    [film, project.composition.mediaAssets, rate],
  );
  if (moving && timeline && film) source = movingChapter(source, film, timeline);
  const anchor =
    source.type === 'film_poster'
      ? film?.posterAnchor
      : source.type === 'chapter_still'
        ? film?.chapters.find((chapter) => chapter.id === source.chapterId)?.anchor
        : undefined;
  const point =
    timeline &&
    (source.type === 'film_motion' || (source.type === 'chapter_still' && source.chapterId === 'start')
      ? projectFilmToSource(timeline, microseconds(source.type === 'film_motion' ? source.sourceInUs : 0))
      : anchor && projectSourceToFilm(timeline, anchor.clipId, anchor.sourceTimeUs));
  const asset = project.composition.mediaAssets.find((asset) => asset.id === point?.mediaAssetId);
  const path = asset?.linkedPath;
  const thumbnail = film && source.type === 'chapter_still' && chapterThumbnail(film, source.chapterId);
  const time = point?.sourceTimeUs;
  if (thumbnail) return <Cover path={thumbnail} />;
  if (source.type === 'film_motion' && path && point && timeline) {
    if (clock && durationUs)
      return (
        <MovieLayer
          timeline={timeline}
          project={project}
          start={source.sourceInUs}
          end={source.sourceOutUs}
          durationUs={durationUs}
          playing={playing}
          clock={clock}
        />
      );
    const span = timeline.spans.find((span) => span.segmentId === point.segmentId);
    if (span)
      return (
        <Player
          path={path}
          audio={null}
          startUs={point.sourceTimeUs}
          playing={playing}
          controls={false}
          loop
          endUs={Math.min(span.sourceEndUs, point.sourceTimeUs + source.sourceOutUs - source.sourceInUs)}
        />
      );
  }
  return path && time !== undefined ? <Still path={path} time={time} /> : null;
}

function Still({ path, time }: { path: string; time: number }) {
  const { url } = useMedia(api.desktop ? undefined : path);
  const [frame, setFrame] = useState<{ path: string; time: number; url?: string; error?: string }>();
  useEffect(() => {
    if (!api.desktop) return;
    let active = true;
    void frameUrl(path, time).then(
      (url) => {
        if (active) setFrame({ path, time, url });
      },
      (error) => {
        if (active) setFrame({ path, time, error: String(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [path, time]);
  if (url)
    return (
      <video
        src={url}
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => {
          e.currentTarget.currentTime = time / 1_000_000;
        }}
      />
    );
  if (!frame || frame.path !== path || frame.time !== time) return null;
  return frame.error ? <span role="status">{frame.error}</span> : <img src={frame.url} alt="" />;
}

const Vector = memo(function Vector({ art, w = 720, h = 480 }: { art: string; w?: number; h?: number }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${art}</svg>`;
  return (
    <img
      className="studio-vector"
      draggable={false}
      alt=""
      src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}
    />
  );
});
function position({ x, y, width, height }: MenuElementGeometry) {
  return { left: x / 7.2 + '%', top: y / 4.8 + '%', width: width / 7.2 + '%', height: height / 4.8 + '%' };
}
function MountedPhoto({ pic, children }: { pic: Picture; children: ReactNode }) {
  const { rotation, rim, tape } = mat(pic);
  return (
    <span className="photo-mount" style={{ transform: 'rotate(' + rotation + 'deg)' }}>
      {rim > 0 && (
        <span
          style={{
            position: 'absolute',
            inset: `${(-rim * 100) / pic.height}% ${(-rim * 100) / pic.width}% ${(-rim * 200) / pic.height}%`,
            background: '#fff9eb',
            boxShadow: '0 .4cqw 1cqw #140b0733',
          }}
        />
      )}
      {children}
      {tape && (
        <span
          className="mount-tape"
          style={{ top: (-rim * 200) / pic.height + '%', height: (rim * 260) / pic.height + '%' }}
        />
      )}
    </span>
  );
}

export const titleId = titleTrack;
interface CanvasProps {
  project: Project;
  page: MenuPageState;
  aspect: Project['settings']['aspect'];
  selected?: string | null;
  onChoose?: (id: string) => void;
  preview?: boolean;
  proofUrl?: string;
  posterUrl?: string;
  mini?: boolean;
  commit?: (page: MenuPageState) => void;
  safe?: boolean;
  animate?: boolean;
  transport?: PageClock;
  scrub?: boolean;
  onFinish?: () => void;
  pressed?: boolean;
  pinned?: ReadonlySet<string>;
}
interface Gesture {
  id: string;
  resize: boolean;
  box: MenuElementGeometry;
  left: number;
  top: number;
  scaleX: number;
  scaleY: number;
  pointer: number;
}
const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));

export function MenuCanvas({
  project,
  page: source,
  aspect,
  selected,
  onChoose,
  preview,
  proofUrl,
  posterUrl,
  mini,
  commit,
  safe,
  animate,
  transport,
  scrub,
  onFinish,
  pressed,
  pinned,
}: CanvasProps) {
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<Gesture | null>(null);
  const draft = useRef<MenuPageState | null>(null);
  const [display, setDisplay] = useState<MenuPageState>();
  const [inline, setInline] = useState('');
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const backdrop = useRef<HTMLDivElement>(null);
  const light = useRef<HTMLDivElement>(null);
  const curtain = useRef<HTMLDivElement>(null);
  const page = display ?? source;
  const { background: bg, titleConfig: title } = page;
  const framing = crop(bg);
  const editable = !!commit && !mini && !preview;
  const playing = Boolean(preview || animate);
  const focused = preview && page.elements.find((item) => item.id === selected);
  const entry = pageEntrance(bg);
  const negative = useMemo(() => lightArt(bg.light), [bg.light]);
  const ownClock = useMemo(() => pageClock(), [page.id]);
  const clock = transport ?? ownClock;
  const watching = Boolean((playing || scrub) && !proofUrl && !mini);
  const still = !bg.video && !bg.sequence?.montage && !!(bg.filmId || bg.imagePath);
  useRun(clock, playing && !proofUrl, page.durationUs, page.loopPlayback, onFinish);
  useLayoutEffect(() => {
    if (!watching || !board.current) return;
    const nodes = Array.from(board.current.querySelectorAll<HTMLElement>('[data-motion]')).flatMap((node) => {
      const frames = trackFor(bg, node.dataset.motion!)?.frames;
      return frames ? [{ node, frames }] : [];
    });
    const cameraKeys = trackFor(bg, cameraTrack)?.frames;
    const scene = backdrop.current;
    const lamp = light.current;
    const move = camera(bg.motion);
    const paint = () => {
      const at = clock.read();
      for (const { node, frames } of nodes) {
        const v = sampleTrack(frames, at);
        node.style.transform = `translate(${v.x / 7.2}cqw,${(v.y / 7.2 / (aspect === '16:9' ? 16 / 9 : 4 / 3)) * 1.5}cqw) rotate(${v.rotation}deg) scale(${v.scale})`;
        node.style.opacity = String(v.opacity * Number(node.dataset.alpha ?? 1));
      }
      if (lamp)
        lamp.style.transform = `translateX(${(lightTravel(bg.light) * (Math.cos(2 * Math.PI * at) - 1)) / 28.8}%)`;
      if (scene) {
        if (cameraKeys) {
          const v = sampleTrack(cameraKeys, at);
          const offset = (n: number, extent: number) =>
            Math.min((v.scale - 1) * 50, Math.max((1 - v.scale) * 50, (n * 100) / extent));
          scene.style.transform = `translate(${offset(v.x, 720)}%,${offset(v.y, 480)}%) scale(${v.scale})`;
        } else if (still) scene.style.transform = move.at(at).transform;
      }
      if (curtain.current && entry) {
        const p = Math.min(1, (at * page.durationUs) / 1000 / entry.ms);
        for (const [index, node] of Array.from(curtain.current.children).entries()) {
          if (!(node instanceof HTMLElement)) continue;
          if (entry.kind === 'burn') node.style.transform = `translateX(${-50 + 75 * p}%)`;
          else if (entry.kind === 'wipe' || entry.kind === 'curtain')
            node.style.transform = `translateX(${p * (index === 0 && entry.kind === 'curtain' ? -100 : 100)}%)`;
          else node.style.opacity = String(1 - p);
        }
      }
    };
    paint();
    const unsubscribe = clock.subscribe(paint);
    return () => {
      unsubscribe();
      if (scene) scene.style.transform = '';
      if (lamp) lamp.style.transform = '';
      for (const { node } of nodes) {
        node.style.transform = '';
        node.style.opacity = node.dataset.alpha ?? '';
      }
    };
  }, [clock, watching, page, aspect, pinned, inline]);
  const cancel = () => {
    drag.current = null;
    draft.current = null;
    setDisplay(undefined);
    setGuides({});
  };
  const transform = (
    id: string,
    box: MenuElementGeometry,
    dx: number,
    dy: number,
    resize: boolean,
    snap: boolean,
  ) => {
    let { x, y, width, height } = box;
    if (resize) {
      width = Math.max(20, Math.min(720 - x, width + dx));
      height = Math.max(14, Math.min(480 - y, height + dy));
    } else {
      x = clamp(x + dx, 720 - width);
      y = clamp(y + dy, 480 - height);
    }
    if (snap && !(resize && id === titleId)) {
      const peers: MenuElementGeometry[] = source.elements.filter((item) => item.id !== id);
      if (id !== titleId && title.text) peers.push(mark ?? basic);
      const snapped = snapBox({ x, y, width, height }, peers, resize);
      ({ x, y, width, height } = snapped);
      setGuides(snapped.guides);
    } else if (drag.current) setGuides({});
    if (id === titleId) {
      const t = source.titleConfig;
      const ratio = Math.abs(dx) > Math.abs(dy) ? width / box.width : height / box.height;
      const fontSize = resize ? Math.round(Math.max(12, Math.min(160, t.fontSize * ratio))) : t.fontSize;
      const align = source.background.look || t.align === 'center' ? 0.5 : t.align === 'right' ? 1 : 0;
      return { ...source, titleConfig: { ...t, fontSize, x: (x + width * align) / 7.2, y: y / 4.8 } };
    }
    return {
      ...source,
      elements: source.elements.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, x, y, width, height };
        if (next.slot === 'button' && !resize) next.y = Math.round(y / 2) * 2;
        if (next.slot === 'decor' && next.type === 'text' && resize)
          next.styles = {
            ...next.styles,
            fontSize: Math.max(10, Math.round(((next.styles?.fontSize ?? 22) * height) / box.height)),
          };
        return constrainMenuElement(next);
      }),
    };
  };
  const start = (event: PointerEvent, id: string, box: MenuElementGeometry, resize: boolean) => {
    if (!editable || event.button !== 0 || !event.isPrimary || inline) return;
    const rect = board.current!.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id,
      resize,
      box,
      left: event.clientX,
      top: event.clientY,
      scaleX: 720 / rect.width,
      scaleY: 480 / rect.height,
      pointer: event.pointerId,
    };
    onChoose?.(id);
  };
  function layer(
    id: string,
    box: MenuElementGeometry,
    label: string,
    content: ReactNode,
    style: CSSProperties,
    kind: string,
    copy?: string,
  ) {
    const active = id === selected;
    const target = kind === 'art-button' ? buttonTrack : id;
    const layout = { ...position(box), ...style };
    const cls = 'art-element ' + kind + (active && editable ? ' art-selected' : '');
    if (mini || (editable && pinned?.has(id)) || (!editable && kind !== 'art-button'))
      return (
        <div
          className={cls}
          data-motion={target}
          data-alpha={style.opacity}
          key={id}
          style={{ ...layout, pointerEvents: 'none' }}
        >
          {content}
        </div>
      );
    const editing = inline === id && editable;
    return (
      <div
        key={id}
        className="studio-layer"
        data-motion={target}
        style={{ ...position(box), zIndex: style.zIndex }}
      >
        {editing ? (
          <input
            aria-label="Edit on canvas"
            defaultValue={copy}
            ref={(el) => {
              if (el && el !== document.activeElement) el.select();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.currentTarget.value = copy ?? '';
                e.currentTarget.blur();
              }
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              setInline('');
              const text = e.currentTarget.value.trim();
              if (!text || text === copy) return;
              if (id === titleId) commit?.({ ...page, titleConfig: { ...title, text } });
              else
                commit?.({
                  ...page,
                  elements: page.elements.map((item) =>
                    item.id !== id
                      ? item
                      : item.slot === 'button'
                        ? { ...item, label: text }
                        : item.type === 'text'
                          ? { ...item, text }
                          : item,
                  ),
                });
            }}
          />
        ) : (
          <button
            aria-label={label}
            className={cls}
            style={{ ...style, zIndex: undefined }}
            onClick={() => onChoose?.(id)}
            onDoubleClick={() => {
              if (editable && copy !== undefined) setInline(id);
            }}
            onPointerDown={(e) => start(e, id, box, false)}
            onKeyDown={(e) => {
              if (!editable) return;
              if (e.key === 'Enter' && copy !== undefined) {
                e.preventDefault();
                setInline(id);
                return;
              }
              if (!e.key.startsWith('Arrow')) return;
              e.preventDefault();
              const step = e.shiftKey ? 10 : kind === 'art-button' ? 2 : 1;
              onChoose?.(id);
              commit?.(
                transform(
                  id,
                  box,
                  e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
                  e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0,
                  e.altKey,
                  false,
                ),
              );
            }}
          >
            {content}
          </button>
        )}
        {active && editable && !editing && (
          <button
            className="resize-corner"
            aria-label={'Resize ' + label}
            title="Drag to resize or use Alt + arrow keys on the artwork"
            onPointerDown={(e) => start(e, id, box, true)}
            onKeyDown={(e) => {
              if (!e.key.startsWith('Arrow')) return;
              e.preventDefault();
              commit?.(
                transform(
                  id,
                  box,
                  e.key === 'ArrowLeft' ? -4 : e.key === 'ArrowRight' ? 4 : 0,
                  e.key === 'ArrowUp' ? -4 : e.key === 'ArrowDown' ? 4 : 0,
                  true,
                  false,
                ),
              );
            }}
          />
        )}
      </div>
    );
  }
  const mark = bg.look && title.text && !proofUrl ? headline(title, bg) : null;
  const basic = plainTitleBox(title);

  return (
    <div
      ref={board}
      className={'artboard' + (editable ? ' editing' : '') + (mini ? ' miniature' : '')}
      style={{ aspectRatio: aspect.replace(':', '/'), backgroundColor: bg.color }}
      aria-label={page.name}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g || g.pointer !== e.pointerId) return;
        const dx = (e.clientX - g.left) * g.scaleX,
          dy = (e.clientY - g.top) * g.scaleY;
        if (Math.hypot(dx, dy) < 2 && !draft.current) return;
        draft.current = transform(g.id, g.box, dx, dy, g.resize, !e.altKey);
        setDisplay(draft.current);
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointer !== e.pointerId) return;
        const value = draft.current;
        cancel();
        if (value) commit?.(value);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={() => {
        if (drag.current) cancel();
      }}
      onKeyDown={(e) => {
        if (editable && e.key === 'Escape') {
          cancel();
          onChoose?.('');
        }
      }}
      onClick={(e) => {
        if (editable && e.target === e.currentTarget) onChoose?.('');
      }}
    >
      {proofUrl ? (
        <div className="art-background">
          <video
            src={proofUrl}
            aria-label="Compiled menu playback"
            autoPlay
            playsInline
            loop={page.loopPlayback}
          />
        </div>
      ) : (
        <>
          <div
            className="art-background hero-art"
            style={{
              transform: 'scale(' + framing.zoom + ')',
              transformOrigin: framing.pan * 100 + '% 50%',
              filter: bg.look === 'Silver screen' ? 'grayscale(1)' : undefined,
            }}
          >
            <div className="art-background" ref={backdrop}>
              {posterUrl ? <img alt="" src={posterUrl} /> : bg.sequence?.montage && !mini ? (
                <Montage
                  sequence={bg.sequence}
                  project={project}
                  clock={clock}
                  durationUs={page.durationUs}
                  playing={playing}
                />
              ) : bg.video ? (
                mini ? (
                  <Still path={bg.video.path} time={bg.video.sourceInUs} />
                ) : (
                  <MovieBackdrop
                    clock={clock}
                    durationUs={page.durationUs}
                    playing={playing}
                    path={bg.video.path}
                    start={bg.video.sourceInUs}
                    end={bg.video.sourceOutUs}
                  />
                )
              ) : bg.imagePath ? (
                <Cover path={bg.imagePath} />
              ) : bg.filmId ? (
                <FilmArt
                  project={project}
                  source={{ type: 'chapter_still', chapterId: 'start', filmId: bg.filmId }}
                  playing={false}
                />
              ) : null}
            </div>
          </div>
          {negative && (
            <div className="art-background" ref={light} style={{ width: '200%', zIndex: -2 }}>
              <Vector art={negative} w={1440} />
            </div>
          )}
          <Vector art={treatment(bg)} />
          {bg.look === 'Keepsake' &&
            prints(project.composition.films.map((f) => f.id)).map((pic) => (
              <div className="art-element print" key={pic.x} style={position(pic)}>
                <MountedPhoto pic={pic}>
                  <FilmArt
                    project={project}
                    source={{ type: 'chapter_still', chapterId: 'start', filmId: pic.filmId }}
                    playing={false}
                  />
                </MountedPhoto>
              </div>
            ))}
          {title.text &&
            layer(
              titleId,
              mark ?? basic,
              'Menu title',
              mark ? <Vector art={mark.paths} w={mark.width} h={mark.height} /> : title.text,
              {
                color: title.color,
                fontSize: title.fontSize / 7.2 + 'cqw',
                fontFamily: title.fontFamily,
                fontWeight: title.weight,
                fontStyle: title.style,
                textAlign: title.align,
              },
              'art-heading',
              title.text,
            )}
        </>
      )}
      {page.elements.map((item) => {
        const style: CSSProperties = { zIndex: menuElementPlane(item) < 0 ? -1 : item.zIndex + 1 };
        if (item.slot === 'button') {
          const s = item.style;
          return layer(
            item.id,
            item,
            item.label,
            proofUrl ? null : (
              <>
                {item.thumbnailPath && <Cover path={item.thumbnailPath} />}
                {bg.look ? (
                  <>
                    <Vector art={buttonArt(item)} w={item.width} h={item.height} />
                    <span className="sr-only">{item.label}</span>
                  </>
                ) : (
                  <span>{item.label}</span>
                )}
              </>
            ),
            {
              ...style,
              fontSize: s.fontSize / 7.2 + 'cqw',
              fontFamily: s.fontFamily,
              fontWeight: s.fontWeight,
              color: proofUrl ? 'transparent' : s.fontColor,
              backgroundColor: proofUrl
                ? 'transparent'
                : /^#[\da-f]{6}$/i.test(s.backgroundColor)
                  ? s.backgroundColor +
                    Math.round(s.backgroundOpacity * 255)
                      .toString(16)
                      .padStart(2, '0')
                  : s.backgroundColor,
              borderColor: proofUrl ? 'transparent' : s.borderColor,
              borderWidth: (s.borderWidth ?? 0) / 7.2 + 'cqw',
              borderRadius:
                s.shape === 'circle'
                  ? '50%'
                  : s.shape === 'rounded'
                    ? (s.borderRadius ?? 0) / 7.2 + 'cqw'
                    : 0,
            },
            'art-button',
            item.label,
          );
        }
        if (proofUrl) return null;
        if (item.type === 'image')
          return layer(
            item.id,
            item,
            'Select image artwork',
            <MountedPhoto pic={item}>
              {item.imagePath ? (
                <Cover path={item.imagePath} />
              ) : item.mediaSource && (!mini || item.mediaSource.type !== 'film_motion') ? (
                <FilmArt
                  project={project}
                  source={item.mediaSource}
                  playing={playing}
                  clock={clock}
                  durationUs={page.durationUs}
                  moving={
                    !mini && page.kind === 'chapter' && bg.sequence?.chapterMotion && !trackFor(bg, item.id)
                  }
                />
              ) : null}
            </MountedPhoto>,
            style,
            'art-photo',
          );
        if (item.type === 'shape')
          return layer(
            item.id,
            item,
            'Select shape artwork',
            null,
            {
              ...style,
              backgroundColor: item.styles?.backgroundColor,
              opacity: item.styles?.backgroundOpacity,
            },
            'art-shape',
          );
        return layer(
          item.id,
          item,
          'Select text artwork',
          item.text,
          {
            ...style,
            fontSize: (item.styles?.fontSize ?? 22) / 7.2 + 'cqw',
            color: item.styles?.color ?? '#ffffff',
            fontFamily: item.styles?.fontFamily ?? page.fontFamily,
            fontWeight: item.styles?.fontWeight,
          },
          'art-copy',
          item.text,
        );
      })}
      {watching && page.audio && (
        <MotionSound clock={clock} durationUs={page.durationUs} playing={playing} audio={page.audio} />
      )}
      {watching && entry && (
        <div className="menu-entrance" key={entry.kind} ref={curtain} aria-hidden="true">
          {entry.kind === 'burn' ? (
            <span style={{ flex: '0 0 200%', position: 'relative' }}>
              <Vector art={filmBurn} w={1440} />
            </span>
          ) : (
            <span style={{ background: entry.color }} />
          )}
          {entry.kind === 'curtain' && <span style={{ background: entry.color }} />}
        </div>
      )}
      {focused && focused.slot === 'button' && (
        <span
          className="dvd-highlight"
          style={{
            ...position(focused),
            borderColor: pressed
              ? focused.style.dvdStates.activatedColor
              : focused.style.dvdStates.focusedColor,
            borderRadius:
              focused.style.shape === 'circle'
                ? '50%'
                : focused.style.shape === 'rounded'
                  ? (focused.style.borderRadius ?? 0) / 7.2 + 'cqw'
                  : 0,
          }}
        />
      )}
      {safe && <span className="safe-margin" />}
      {guides.x != null && <span className="snap-v" style={{ left: guides.x / 7.2 + '%' }} />}
      {guides.y != null && <span className="snap-h" style={{ top: guides.y / 4.8 + '%' }} />}
    </div>
  );
}
