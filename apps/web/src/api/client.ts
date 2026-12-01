import type { ApiErrorBody } from "./types"

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message || body?.error || `Request failed (${status})`)
    this.name = "ApiError"
    this.status = status
    this.code = body?.error ?? "unknown"
  }
}

/** The request never reached the server (offline, DNS, CORS, aborted). */
export class NetworkError extends Error {
  constructor(cause?: unknown) {
    super("You're offline. Changes are saved on this device and sync when you reconnect.")
    this.name = "NetworkError"
    this.cause = cause
  }
}

const SIGNED_OUT = new Set(["not_authenticated", "session_expired", "session_revoked"])

interface AuthHooks {
  /** Session is gone: clear state and go to the welcome screen. */
  onSignedOut: (code: string) => void
  /** Run the step-up ceremony; resolves once the session is fresh again. */
  stepUp: () => Promise<void>
}

let hooks: AuthHooks = {
  onSignedOut: () => {},
  stepUp: () => Promise.reject(new Error("Step-up is not available")),
}

export function setAuthHooks(next: AuthHooks) {
  hooks = next
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  body?: unknown
  query?: Record<string, string | number | boolean | undefined | null>
  signal?: AbortSignal
  /** Skip the global sign-out redirect on 401 (used for the session probe). */
  quiet401?: boolean
}

function buildUrl(path: string, query?: RequestOptions["query"]): string {
  let url = `/api${path}`
  if (query) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) params.set(k, String(v))
    }
    const qs = params.toString()
    if (qs) url += `?${qs}`
  }
  return url
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const init: RequestInit = {
    method: opts.method ?? "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal: opts.signal,
  }
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body)
    init.headers = { ...init.headers, "Content-Type": "application/json" }
  }
  try {
    return await fetch(buildUrl(path, opts.query), init)
  } catch (e) {
    throw new NetworkError(e)
  }
}

async function readError(res: Response): Promise<ApiError> {
  let body: ApiErrorBody | null = null
  try {
    body = (await res.json()) as ApiErrorBody
  } catch {
    body = null
  }
  return new ApiError(res.status, body)
}

export async function api<T = void>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(path, opts)

  if (res.status === 401) {
    const err = await readError(res)
    if (err.code === "step_up_required") {
      await hooks.stepUp()
      res = await send(path, opts)
      if (!res.ok) throw await readError(res)
    } else {
      if (!opts.quiet401 && SIGNED_OUT.has(err.code)) hooks.onSignedOut(err.code)
      throw err
    }
  } else if (!res.ok) {
    // Gateways answering while the server is down behave like being offline.
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      throw new NetworkError(await readError(res))
    }
    throw await readError(res)
  }

  if (res.status === 204) return undefined as T
  const text = await res.text()
  return (text ? JSON.parse(text) : undefined) as T
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError || e instanceof NetworkError) return e.message
  if (e instanceof Error) return e.message
  return "Something went wrong."
}
