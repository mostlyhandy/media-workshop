import { expect, it } from 'vitest';
import { codecNames, reviewedDecoders, reviewedEncoders, verifyStandardCodecs } from '../../scripts/codec-inventory';

it('parses only actual registrations, including duplicate names and alternate implementations', () => {
  const listing = 'Decoders:\r\n V..... = Video\r\n ------\r\n V....D hevc_workshop Apple (codec hevc)\r\n' +
    ' A..... aac_at Apple\r\n A..... aac_at Apple\r\n V..... hevc_alt New\r\n';
  expect(codecNames(listing)).toEqual(['aac_at', 'aac_at', 'hevc_alt', 'hevc_workshop']);
  expect(() => codecNames(' V....D hevc_workshop')).toThrow(/Missing/);
  expect(() => codecNames(' ------\n ?..... unknown')).toThrow(/Unrecognized/);
});

it('rejects extra decoders, missing encoders and incompatible build options independently', () => {
  const table = (names: readonly string[]) => ' ------\n' + names.map(name => ' V..... ' + name).join('\n');
  const baseline: Record<string, string> = {
    '-encoders': table(reviewedEncoders), '-decoders': table(reviewedDecoders), '-buildconf': '--enable-gpl',
  };
  const verify = (overrides: Record<string, string>) => verifyStandardCodecs('ffprobe',
    option => overrides[option] ?? baseline[option] ?? '');
  verify({});
  expect(() => verify({ '-decoders': table([...reviewedDecoders, 'hevc_alt']) })).toThrow(/ffprobe -decoders/);
  expect(() => verify({ '-encoders': table(reviewedEncoders.filter(name => name !== 'aac_at')) }))
    .toThrow(/ffprobe -encoders/);
  for (const config of ['', '--enable-gpl --enable-nonfree', '--enable-gpl --enable-libx264']) {
    expect(() => verify({ '-buildconf': config })).toThrow();
  }
});
