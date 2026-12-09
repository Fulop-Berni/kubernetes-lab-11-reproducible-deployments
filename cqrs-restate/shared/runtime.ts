export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback
  if (value === undefined) throw new Error(`Missing required environment variable ${name}`)
  return value
}

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a number, got ${raw}`)
  return parsed
}

export function log(scope: string, ...args: unknown[]) {
  console.log(`[${scope}]`, ...args)
}

/**
 * Run a task in the background and retry it forever until it succeeds.
 *
 * Used for the demo seeds: they are commands on a Restate object, so they must
 * go through the ingress, and the ingress may not be reachable yet when the pod
 * starts.
 */
export function retryInBackground(label: string, task: () => Promise<void>) {
  void (async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        await task()
        log(label, 'done')
        return
      } catch (error) {
        if (attempt === 1 || attempt % 15 === 0) log(label, 'still waiting:', String(error))
        await sleep(2000)
      }
    }
  })()
}

/** Graceful shutdown: Kubernetes sends SIGTERM and waits `terminationGracePeriodSeconds`. */
export function onShutdown(handler: () => Promise<void> | void) {
  let started = false
  const run = async (signal: string) => {
    if (started) return
    started = true
    log('shutdown', `received ${signal}`)
    try {
      await handler()
    } finally {
      process.exit(0)
    }
  }
  process.on('SIGTERM', () => void run('SIGTERM'))
  process.on('SIGINT', () => void run('SIGINT'))
}
