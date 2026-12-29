import { useEffect, useState } from 'react';
import type { MediaToolsAction, MediaToolsPair, MediaToolsStatus } from '$lib/bridge';
import { api, message } from './browser';
import { Icon } from './Icon';
import { Modal } from './MediaDesk';
import './advanced-media-tools.css';

type Action = Exclude<MediaToolsAction, 'cancel'>;
const external = api.externalBuild;

function Pair({ pair, label, blocked }: { pair: MediaToolsPair | null; label: string; blocked?: string }) {
  return <section className="media-pair">
    <div>
      <Icon name={blocked ? 'warning' : pair ? 'check' : 'video'} />
      <strong>{pair ? 'FFmpeg ' + pair.version : blocked ? 'Selection unavailable' : external ? 'No tools selected' : 'Built-in tools'}</strong>
      <span>{label}</span>
    </div>
    {pair && !blocked && external && <>
      <p>Movie export & previews · Ready</p>
      <p>{pair.dvd ? 'DVD authoring & subtitle images · Ready' : 'Add DVDAuthor for menu authoring and DVD subtitle images.'}</p>
      {pair.dvdReader === false && <p className="media-limited">For DVD extraction and complex menu previews, choose FFmpeg and FFprobe with dvdvideo support.</p>}
    </>}
    {pair && <details open={!external}>
      <summary>Executable paths</summary>
      <div className="media-paths">
        <code>{pair.ffmpeg}</code>
        <code>{pair.ffprobe}</code>
        {pair.dvd && <><code>{pair.dvd.dvdauthor}</code><code>{pair.dvd.spuunmux}</code></>}
      </div>
    </details>}
    {blocked && <p role="alert">{blocked}</p>}
  </section>;
}

export function AdvancedMediaTools({ close }: { close: () => void }) {
  const [state, setState] = useState<MediaToolsStatus>();
  const [busy, setBusy] = useState<Action | undefined>('status');
  const [error, setError] = useState('');
  const run = async (action: Action) => {
    setBusy(action);
    setError('');
    try {
      setState(await api.mediaTools(action));
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(undefined);
    }
  };
  useEffect(() => { void run('status'); }, []);
  const cancel = () => void api.mediaTools('cancel').catch(error => setError(message(error)));
  const reset = state && state.next !== null && (state.current || state.next || state.blocked);

  const checking = busy === 'choose' || busy === 'detect' || busy === 'chooseDvd';
  return <Modal title={external ? 'Set up media tools' : 'Advanced media tools'} close={() => {
    if (checking) cancel();
    close();
  }}>
    <div className="advanced-media">
      <div aria-live="polite">
        {state && <Pair pair={state.current} label={state.blocked ? 'Blocked' : external && !state.current ? 'External edition' : 'In use'} blocked={state.blocked} />}
        {state?.next !== undefined && <>
          <Pair pair={state.next} label="After restart" />
          <p className="media-restart">Finish your work, then quit Media Workshop with ⌘Q and reopen it to apply this change.</p>
        </>}
      </div>
      {state && external && <div className="media-setup">
        <h3>Use tools already on this Mac</h3>
        <p>Find FFmpeg 8 or newer and optional DVD tools in Homebrew or MacPorts.
          You’ll review the files before they run. Nothing is downloaded.</p>
        <details>
          <summary>Choosing files yourself</summary>
          <p>Choose <code>ffmpeg</code> with <code>ffprobe</code> beside it.
            For DVDs, also choose <code>dvdauthor</code> with <code>spuunmux</code> beside it.
            Press <kbd>⇧⌘G</kbd> to enter a folder. Each selection replaces the previous set after restart.</p>
        </details>
      </div>}
      {state && !external && <div>
        <h3>Use your own FFmpeg</h3>
        <p>Choose <code>ffmpeg</code> from a trusted local installation of FFmpeg 8 or later with software H.264 encoding.
          Keep the matching <code>ffprobe</code> in the same folder.</p>
        <p>You’ll review both paths before anything runs. If either tool changes, you’ll need to approve the pair again.</p>
        <p>In the file picker, press <kbd>⇧⌘G</kbd> to go directly to a folder.</p>
      </div>}
      {error && <p role="alert">{error}</p>}
      {busy ? <div className="media-controls">
        <span role="status">{checking ? 'Checking your selection…' : busy === 'reset' ? 'Saving…' : 'Checking media tools…'}</span>
        {checking && <button onClick={cancel}>Cancel</button>}
      </div> : state ? <div className="media-controls">
        {reset && <button onClick={() => void run('reset')}>{external ? 'Clear selection' : 'Use built-in tools'}</button>}
        {external ? <>
          <button onClick={() => void run('choose')}>FFmpeg only…</button>
          <button onClick={() => void run('chooseDvd')}>FFmpeg + DVD…</button>
          <button className="primary" onClick={() => void run('detect')}>Find on this Mac</button>
        </> : <button className="primary" onClick={() => void run('choose')}>
          {state.current || state.next ? 'Choose another pair…' : 'Choose FFmpeg…'}
        </button>}
      </div> : <button onClick={() => void run('status')}>Try again</button>}
    </div>
  </Modal>;
}
