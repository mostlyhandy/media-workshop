import fs from 'node:fs/promises'
import { mkdtemp, realpath, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { expect, it, vi } from 'vitest'
import { Outputs, stage } from './files'

vi.mock('node:fs/promises', { spy: true })

it.each(['unchanged', 'replaced', 'edited', 'changed during rollback'])('rolls back a partial pair with a %s first output', async (state) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'subtitle-pair-')))
  try {
    const first = join(directory, 'movie.sub')
    const second = join(directory, 'movie.idx')
    await writeFile(first, 'old subtitles')
    await writeFile(second, 'old index')
    if (state === 'changed during rollback') {
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      vi.mocked(rename).mockImplementationOnce(fs.rename).mockImplementationOnce(async (from, to) => {
        if (to === first) await fs.writeFile(first, 'user edit')
        await fs.rename(from, to)
        if (from === first) await fs.writeFile(first, 'user edit', { flag: 'wx' })
      })
    } else if (state !== 'unchanged') {
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      vi.mocked(rename).mockImplementationOnce(async (from, to) => {
        await fs.rename(from, to)
        if (state === 'replaced') {
          const edit = join(directory, 'edit')
          await fs.writeFile(edit, 'user edit')
          await fs.rename(edit, to)
        } else await fs.writeFile(to, 'user edit')
      })
    }
    const outcome = await Effect.runPromise(Effect.result(stage(first, (scratch) => Effect.gen(function* () {
      const temporary = join(scratch, 'movie.sub')
      yield* Effect.promise(() => writeFile(temporary, 'new subtitles'))
      yield* new Outputs().publish([{ temporary, destination: first },
        { temporary: join(scratch, 'missing.idx'), destination: second }],
      { mode: 'move_to_subfolder', subfolder: 'conflicts' }, new AbortController().signal)
    }))))
    expect(outcome._tag).toBe('Failure')
    expect(await readFile(first, 'utf8')).toBe(state === 'unchanged' ? 'old subtitles' : 'user edit')
    expect(await readFile(second, 'utf8')).toBe('old index')
    const other = await readdir(join(directory, 'conflicts'))
    if (state !== 'unchanged') {
      expect(outcome).toMatchObject({ failure: { message: expect.stringContaining('rollback failed') } })
      const backup = other.find((name) => name.endsWith('.sub'))
      expect(backup).toBeDefined()
      expect(await readFile(join(directory, 'conflicts', backup!), 'utf8')).toBe('old subtitles')
    } else expect(other).toEqual([])
  } finally {
    vi.mocked(rename).mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])('saves, backs up and rolls back pairs via exclusive copies on %s', async code => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'subtitle-volume-')))
  const first = join(directory, 'movie.sub')
  const second = join(directory, 'movie.idx')
  const policy = { mode: 'move_to_subfolder', subfolder: 'backups' } as const
  const outputs = new Outputs()
  const signal = new AbortController().signal
  const link = vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error(code), { code }))
  try {
    const pair = () => Effect.runPromise(stage(first, scratch => Effect.gen(function* () {
      const temporary = join(scratch, 'movie.sub')
      yield* Effect.promise(() => writeFile(temporary, 'new'))
      yield* outputs.publish([{ temporary, destination: first }, { temporary: join(scratch, 'absent.idx'), destination: second }], policy, signal)
    })))
    await expect(pair()).rejects.toThrow(/ENOENT/)
    expect(await readdir(directory)).toEqual([])
    await Effect.runPromise(outputs.text(first, 'old', policy, signal))
    await expect(pair()).rejects.toThrow(/ENOENT/)
    expect(await readFile(first, 'utf8')).toBe('old')
    expect(await readdir(join(directory, 'backups'))).toEqual([])
    await Effect.runPromise(outputs.text(first, 'replacement', policy, signal))
    await Effect.runPromise(outputs.text(first, 'latest', policy, signal))
    expect(await readFile(join(directory, 'backups/movie.sub'), 'utf8')).toBe('old')
    expect(await readFile(join(directory, 'backups/movie.1.sub'), 'utf8')).toBe('replacement')
    expect(await readFile(first, 'utf8')).toBe('latest')
    expect(link).toHaveBeenCalled()
  } finally {
    link.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})
