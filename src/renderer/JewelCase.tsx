import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import type { Project } from '$lib/project';
import { Icon } from './Icon';
import { api } from './browser';
import { useMedia } from './Player';

const colors = { orange: 'Tangerine', berry: 'Raspberry', smoke: 'Smoked glass', clear: 'Clear' };

function preference(project: Project, key: 'case' | 'cover'): string {
  return 'disc-composer-' + key + ':' + project.id;
}
export function clearArtwork(project: Project): void {
  localStorage.removeItem(preference(project, 'case'));
  localStorage.removeItem(preference(project, 'cover'));
}

function colorOf(project: Project) {
  const color = localStorage.getItem(preference(project, 'case'));
  return color && Object.hasOwn(colors, color) ? color : 'orange';
}

function preferredCover(project: Project): string | undefined {
  const id = localStorage.getItem(preference(project, 'cover'));
  const films = project.composition.films;
  return films.find(film => film.id === id)?.id ??
    (project.thumbnailPath ? films.find(film => film.thumbnailPath === project.thumbnailPath)?.id : undefined);
}

export function useCasePreview(project: Project) {
  const [color, setColor] = useState(() => colorOf(project));
  const [cover, setCover] = useState(() => preferredCover(project));
  const chooseCover = (id: string) => {
    localStorage.setItem(preference(project, 'cover'), id);
    setCover(id);
  };
  const palette = (
    <div className="swatches" role="group" aria-label="Preview case color">
      {Object.entries(colors).map(([key, label]) => (
        <button
          key={key}
          className="swatch"
          data-color={key}
          title={label + ' case'}
          aria-label={label + ' case'}
          aria-pressed={color === key}
          onClick={() => {
            localStorage.setItem(preference(project, 'case'), key);
            setColor(key);
          }}
        />
      ))}
    </div>
  );
  return { color, cover, chooseCover, palette };
}

export function JewelCase({ color = 'orange', children }: { color?: string; children: ReactNode }) {
  return (
    <span className="jewel">
      <span className="tray" data-color={color} aria-hidden="true">
        <span className="rib">
          <i />
          <i />
        </span>
        <i className="lip" />
        <i className="lip b" />
        <i className="dent" />
        <i className="dent d" />
        <i className="screw" />
        <i className="screw s" />
        <i className="peg" />
      </span>
      <span className="disc-world">{children}</span>
    </span>
  );
}

export function Sleeve({ project }: { project?: Project }) {
  const cover = project && preferredCover(project);
  const films = project?.composition.films;
  const film = films?.find((item) => item.id === cover) ?? films?.[0];
  return (
    <span className="sleeve" aria-hidden="true">
      <JewelCase color={project ? colorOf(project) : undefined}>
        {project && film ? (
          <DiscFace project={project} title={project.name} artwork={film} library />
        ) : (
          <span className="disc-face">
            <span className="disc-foil" />
            <span className="disc-tracks" />
            <span className="disc-lacquer" />
            <span className="disc-hub" />
          </span>
        )}
      </JewelCase>
    </span>
  );
}

export function DiscFace({
  title,
  project,
  artwork,
  library = false,
}: {
  title: string;
  project: Project;
  artwork?: WorkspaceFilm;
  library?: boolean;
}) {
  return (
    <span className="disc-face disc-front" aria-hidden="true">
      <span className="disc-foil" />
      <span className="disc-printed">
        {artwork && <Artwork key={artwork.id} project={project} film={artwork} large library={library} />}
        <span
          className="disc-title"
          title={title}
          style={{ fontSize: Math.max(6.5, Math.min(15, 154 / Math.max(1, title.length))) + 'cqw' }}
        >
          {title}
        </span>
        {artwork && (
          <span className="disc-duration">
            <Icon name="disc" /> Video DVD
          </span>
        )}
      </span>
      <span className="disc-lacquer" />
      <span className="disc-hub" />
      <span className="disc-flash" />
    </span>
  );
}

export function Artwork({
  project,
  film,
  large = false,
  library = false,
}: {
  project: Project;
  film: WorkspaceFilm;
  large?: boolean;
  library?: boolean;
}) {
  const holder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(large && !library);
  // Don't queue a frame extraction for every offscreen film on a long disc.
  useEffect(() => {
    if (visible) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setVisible(true);
    });
    observer.observe(holder.current!);
    return () => observer.disconnect();
  }, [visible]);

  const anchor = film.posterAnchor;
  const clip = anchor ? film.clips.find((item) => item.id === anchor.clipId) : film.clips[0];
  const source = project.composition.mediaAssets.find((asset) => asset.id === clip?.mediaAssetId);
  const time = anchor?.sourceTimeUs ?? clip?.segments[0]?.sourceStartUs;
  // Opening the library should never start decoding a shelf of original movies.
  const path = !library && visible && source?.availability === 'available' ? source.linkedPath : undefined;
  const thumbnail = visible && api.desktop ? film.thumbnailPath : undefined;
  const { url } = useMedia(api.desktop ? (thumbnail ?? undefined) : path);
  const [frame, setFrame] = useState<{ path: string; time: number; url: string }>();
  useEffect(() => {
    if (thumbnail || !api.desktop || !path || time === undefined) return;
    let current = true;
    void api.frameUrl(path, time).then(
      (url) => {
        if (current) setFrame({ path, time, url });
      },
      () => {
        /* A missing preview leaves the title and preflight feedback available. */
      },
    );
    return () => {
      current = false;
    };
  }, [thumbnail, path, time]);
  const image = thumbnail ? url : frame && frame.path === path && frame.time === time ? frame.url : undefined;
  return (
    <span className={large ? 'disc-cover' : 'disc-still'} ref={holder} aria-hidden="true">
      {api.desktop
        ? image && <img className="disc-art" alt="" src={image} />
        : url && (
            <video
              className="disc-art"
              muted
              playsInline
              preload="metadata"
              src={url}
              onLoadedMetadata={(event) => {
                event.currentTarget.currentTime = (time ?? 0) / 1_000_000;
              }}
            />
          )}
    </span>
  );
}
