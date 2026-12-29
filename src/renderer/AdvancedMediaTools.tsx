import { useEffect, useState } from 'react';
import type { MediaToolsPair, MediaToolsStatus } from '$lib/bridge';
import { api, message } from './browser';
import { Icon } from './Icon';
import { Modal } from './MediaDesk';
import './advanced-media-tools.css';

function Pair({ pair, label, blocked }: { pair: MediaToolsPair | null; label: string; blocked?: string }) {
  return <section className="media-pair">
    <div>
      <Icon name={blocked ? 'warning' : pair ? 'check' : 'video'} />
      <strong>{pair ? 'FFmpeg ' + pair.version : blocked ? 'Selection unavailable' : 'Built-in tools'}</strong>
      <span>{label}</span>
    </div>
    {pair && <div className="media-paths">
      <code>{pair.ffmpeg}</code>
      <code>{pair.ffprobe}</code>
    </div>}
    {blocked && <p role="alert">{blocked}</p>}
  </section>;
}

export function AdvancedMediaTools({ close }: { close: () => void }) {
  const [state, setState] = useState<MediaToolsStatus>();
  const [busy, setBusy] = useState<'choose' | 'reset' | 'status' | undefined>('status');
  const [error, setError] = useState('');
  const run = async (action: 'choose' | 'reset' | 'status') => {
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

  return <Modal title="Advanced media tools" close={() => {
    if (busy === 'choose') cancel();
    close();
  }}>
    <div className="advanced-media">
      <div aria-live="polite">
        {state && <Pair pair={state.current} label={state.blocked ? 'Blocked' : 'In use'} blocked={state.blocked} />}
        {state?.next !== undefined && <>
          <Pair pair={state.next} label="After restart" />
          <p className="media-restart">Finish your work, then quit Media Workshop with ⌘Q and reopen it to apply this change.</p>
        </>}
      </div>
      {state && <div>
        <h3>Use your own FFmpeg</h3>
        <p>Choose <code>ffmpeg</code> from a trusted local installation of FFmpeg 8 or later with software H.264 encoding.
          Keep the matching <code>ffprobe</code> in the same folder.</p>
        <p>You’ll review both paths before anything runs. If either tool changes, you’ll need to approve the pair again.</p>
        <p>In the file picker, press <kbd>⇧⌘G</kbd> to go directly to a folder.</p>
      </div>}
      {error && <p role="alert">{error}</p>}
      {busy ? <div className="media-controls">
        <span role="status">{busy === 'choose' ? 'Checking your selection…' : busy === 'reset' ? 'Saving…' : 'Checking media tools…'}</span>
        {busy === 'choose' && <button onClick={cancel}>Cancel</button>}
      </div> : state ? <div className="media-controls">
        {reset && <button onClick={() => void run('reset')}>Use built-in tools</button>}
        <button className="primary" onClick={() => void run('choose')}>
          {state.current || state.next ? 'Choose another pair…' : 'Choose FFmpeg…'}
        </button>
      </div> : <button onClick={() => void run('status')}>Try again</button>}
    </div>
  </Modal>;
}
