import { useState, type ComponentProps, type ReactNode } from 'react';
import { errorMessage, type Conflict, type DesktopApi, type Picker, type Workflow } from '$lib/subtitles/contracts';
import { Icon } from '../Icon';

export const workflows = {
  extract: {
    label: 'Extract', icon: 'extract', title: 'Extract a track', action: 'Extract track',
    hint: 'Save one subtitle track from a video. Choose a track or use the first match.',
  },
  extract_batch: {
    label: 'Batch', icon: 'layers', title: 'Batch extraction', action: 'Extract all tracks',
    hint: 'Save every matching subtitle track from the videos in a folder.',
  },
  embed: {
    label: 'Embed', icon: 'save', title: 'Embed tracks', action: 'Embed tracks',
    hint: 'Add selectable subtitles to a new MKV copy. Existing tracks stay in place.',
  },
  convert: {
    label: 'Convert', icon: 'convert', title: 'Convert subtitles', action: 'Convert subtitles',
    hint: 'Make a copy in another format. Some styling and positioning may change.',
  },
  sync: {
    label: 'Timing', icon: 'motion', title: 'Adjust timing', action: 'Adjust timing',
    hint: 'Shift every cue, align the first and last cues or match a different frame rate.',
  },
  quality_check: {
    label: 'Scan', icon: 'check', title: 'Quality scan', action: 'Run quality scan',
    hint: 'Find timing and text issues without changing the file.',
  },
  sdh_cleanup: {
    label: 'Clean SDH', icon: 'sound', title: 'Clean subtitles', action: 'Clean subtitles',
    hint: 'Remove familiar sound descriptions and selected speaker labels from a copy.',
  },
  ocr: {
    label: 'OCR', icon: 'guide', title: 'Image to text', action: 'Recognize text',
    hint: 'Read PGS or VobSub subtitles locally and save the recognized text as SRT.',
  },
} satisfies Record<Workflow, { label: string; icon: ComponentProps<typeof Icon>['name']; title: string; action: string; hint: string }>;

export const filename = (path: string) => path.split(/[\\/]/).at(-1) || path;
export const conflictLabels = {
  ask: 'Stop on conflict', skip: 'Skip existing', move_to_subfolder: 'Back up existing',
} satisfies Record<Conflict, string>;

export function ConflictOptions() {
  return Object.entries(conflictLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="ss-field"><span>{label}</span>{children}</label>;
}

export function PickButton({ api, options, onPick, onError, label, children, ...props }: {
  api: DesktopApi;
  options: Picker;
  onPick: (path: string) => void;
  onError: (message: string) => void;
  label: string;
  children?: ReactNode;
} & Pick<ComponentProps<'button'>, 'className' | 'disabled' | 'title'>) {
  const [picking, setPicking] = useState(false);
  async function pick() {
    setPicking(true);
    try {
      const path = await api.pick(options);
      if (path) onPick(path);
    } catch (error) {
      onError(errorMessage(error));
    } finally {
      setPicking(false);
    }
  }
  return <button type="button" {...props} aria-label={label} disabled={props.disabled || picking}
    onClick={() => void pick()}>{children ?? label}</button>;
}

export function FileChoice({ api, label, value, onPick, onError, options, fallback, disabled }: {
  api: DesktopApi;
  label: string;
  value: string;
  onPick: (path: string) => void;
  onError: (message: string) => void;
  options: Picker;
  fallback: string;
  disabled?: boolean;
}) {
  return <div className="ss-field">
    <span>{label}</span>
    <div className="ss-file-choice">
      <span className="ss-truncate" title={value || fallback}>{value ? filename(value) : fallback}</span>
      {value && <button type="button" className="ss-quiet" aria-label={'Clear ' + label.toLowerCase()}
        onClick={() => onPick('')}><Icon name="close" /></button>}
      <PickButton api={api} options={options} label={'Browse ' + label.toLowerCase()} disabled={disabled}
        onPick={onPick} onError={onError}>{value ? 'Change' : 'Browse…'}</PickButton>
    </div>
  </div>;
}

export function Failure({ message, dismiss }: { message: string; dismiss?: () => void }) {
  return <div className="ss-error" role="alert">
    <Icon name="warning" /><span>{message}</span>
    {dismiss && <button className="ss-quiet" type="button" aria-label="Dismiss error" onClick={dismiss}><Icon name="close" /></button>}
  </div>;
}
