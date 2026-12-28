import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Probes } from '#tests/helpers/child_app'

/** After which the process is killed */
const TIME_LIMIT = 25_000

const SCRIPT = fileURLToPath(new URL('./child_app.ts', import.meta.url))

/** Runs one probe of "child_app.ts" in a process of its own */
export function start(probe: keyof Probes, env: Record<string, string>) {
  return new Promise<{ failed: boolean; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import=@poppinss/ts-exec', SCRIPT, probe],
      { env: { ...process.env, ...env }, timeout: TIME_LIMIT },
      (error, stdout, stderr) => resolve({ failed: error !== null, output: stdout + stderr })
    )
  })
}

/** What the probe found. The process has to end by itself, and well */
export async function found<K extends keyof Probes>(probe: K, env: Record<string, string>) {
  const { failed, output } = await start(probe, env)
  const result = output.match(/^RESULT (.*)$/m)
  if (failed || !result) throw new Error(`The app did not answer:\n${output}`)

  return JSON.parse(result[1]) as Awaited<ReturnType<Probes[K]>>
}
