import { ChildProcess } from 'node:child_process'
import { Effect } from 'effect'
import { expect, it, vi } from 'vitest'
import * as tools from '../tools'
import { Processes } from './process'

it.skipIf(process.platform === 'win32')('reports a denied group cleanup without interrupting exit and close listeners', async () => {
  // No process is launched. Only the exit and close events are exercised.
  const child = new ChildProcess() as ReturnType<typeof tools.spawnSubtitleTool>
  Object.defineProperties(child, { pid: { value: 12345 }, exitCode: { value: 0 } })
  const denied = Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
  const spawn = vi.spyOn(tools, 'spawnSubtitleTool').mockReturnValue(child)
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw denied })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const exit = vi.fn()
    const result = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const { closed } = yield* new Processes().spawn('/test/worker', [])
      child.once('exit', exit)
      try { child.emit('exit', 0, null) }
      finally { child.emit('close', 0, null) }
      return yield* Effect.promise(() => closed)
    })))
    expect(exit).toHaveBeenCalledOnce()
    expect(kill).toHaveBeenCalledWith(-12345, 'SIGKILL')
    expect(result.error).toBe(denied)
    expect(warn).toHaveBeenCalledOnce()
  } finally {
    warn.mockRestore()
    kill.mockRestore()
    spawn.mockRestore()
  }
})
