export interface BlankDvd {
  drive: string;
  device: string;
  media: string;
  mediaId: string;
  bytes: number;
}

type DriveState =
  | { ready: true; target: BlankDvd }
  | { ready: false; message: string };

const blocked = (message: string): DriveState => ({ ready: false, message });

// drutil reports rounded GB alongside the exact count of 2048-byte DVD sectors.
// Only the explicit blank flag authorizes a write, even on rewritable media.
export function dvdMedia(status: string): DriveState {
  const types = [...status.matchAll(/^\s*Type:\s*([^\r\n]+)/gim)];
  const devices = status.match(/\/dev\/disk\d+\b/g) ?? [];
  if (types.length > 1 || devices.length > 1 || (status.match(/Vendor\s+Product\s+Rev/gi)?.length ?? 0) > 1)
    return blocked('Connect just one DVD writer so we can identify the disc to burn.');
  const drive = status.match(/Vendor\s+Product\s+Rev\s*\r?\n([^\r\n]+)/i)?.[1]?.trim().replace(/\s+/g, ' ')
    || 'DVD drive';
  const description = types[0]?.[1]?.trim();
  if (!description) return blocked('Connect a DVD writer and insert a blank DVD.');
  if (/no media/i.test(description)) return blocked(`${drive} · Insert a blank DVD.`);
  if (/busy/i.test(description)) return blocked(`${drive} is busy. Wait for the drive to finish.`);
  const media = description.split(/\s+Name:/i)[0]!.trim().toUpperCase();
  if (!/^DVD[+-]R(?:W| DL)?$/.test(media))
    return blocked('Insert a blank recordable DVD, such as a DVD-R or DVD+R.');
  const device = devices[0];
  if (!device || !description.endsWith('Name: ' + device))
    return blocked('The drive could not identify this DVD. Reinsert it or try another disc.');
  const flags = status.match(/^\s*Writability:[ \t]*(.*)$/im)?.[1]?.split(/\s*,\s*/);
  if (!flags?.includes('blank') || /(?:Space Used:.*blocks:|Sessions:|Tracks:)\s*[1-9]/i.test(status))
    return blocked('This DVD may contain data. Insert a blank DVD. The app won’t erase anything automatically.');
  const blocks = Number(status.match(/Space Free:.*?blocks:\s*(\d+)\b/i)?.[1]);
  const bytes = blocks * 2048;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 8_600_000_000)
    return blocked('The drive could not confirm free space. Reinsert the DVD or try another blank disc.');
  const mediaId = status.match(/Media ID:[ \t]*(.*)$/im)?.[1]?.trim() ?? '';
  return { ready: true, target: { drive, device, media, mediaId, bytes } };
}
