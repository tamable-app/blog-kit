import { createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { createTamableClient, type SignupResult } from './client'

/** What the route tells the form: the answer's code. `accepted` means "check your inbox". */
export type SignupStatus = SignupResult | 'stale' | 'failed'

export interface NewsletterOptions {
  apiUrl: string
  readKey: string
  /** The header your host or CDN puts the visitor's address in, when it isn't the last entry of `x-forwarded-for`. */
  ipHeader?: string
  fetch?: typeof fetch
  now?: () => number
}

const MAX_BODY_BYTES = 5_000
/** Nobody reads a form, types an address and sends it faster than this. */
const MIN_AGE_MS = 2_000
const MAX_AGE_MS = 24 * 60 * 60 * 1000
/** How long an answer about signups being open is kept, so visits don't each ask Tamable. */
const OPEN_FOR_MS = 60_000

const STATUS: Record<SignupStatus, number> = { accepted: 202, invalid: 422, closed: 409, busy: 429, stale: 400, failed: 502 }

/**
 * The blog's own signup route: `GET` says whether to show the form, `POST` passes a signup on to Tamable. It runs on the
 * server, so the read key never reaches the browser.
 */
export function newsletterRoute(options: NewsletterOptions) {
  const now = options.now ?? Date.now
  const client = createTamableClient({ apiUrl: options.apiUrl, readKey: options.readKey, fetch: options.fetch, retries: 0, timeoutMs: 8_000 })

  let open: { answer: Promise<boolean>, until: number } | null = null

  function isOpen(): Promise<boolean> {
    if (!open || open.until <= now()) {
      // No answer means no form: the page itself never fails over this.
      open = { answer: client.signupsOpen().catch(() => false), until: now() + OPEN_FOR_MS }
    }
    return open.answer
  }

  // When the form was shown, signed so a script can't make one up.
  function sign(time: string): string {
    return createHmac('sha256', options.readKey).update(`signup-form:${time}`).digest('hex')
  }

  function ageOf(token: unknown): number | null {
    const [, time, signature] = (typeof token === 'string' && token.match(/^(\d{1,15})\.([0-9a-f]{64})$/)) || []
    if (!time || !signature || !timingSafeEqual(Buffer.from(sign(time)), Buffer.from(signature))) return null
    return now() - Number(time)
  }

  async function signUp(request: Request): Promise<SignupStatus> {
    // A browser only sends JSON to another site when that site agrees, so other pages can't post here for a visitor.
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return 'invalid'

    const form = await readJson(request)
    if (typeof form?.email !== 'string' || !form.email.trim()) return 'invalid'
    // A field people can't see. Whatever fills it in is told all went well.
    if (form.website) return 'accepted'

    const age = ageOf(form.token)
    if (age === null || age < MIN_AGE_MS || age > MAX_AGE_MS) return 'stale'

    try {
      return await client.signUp({ email: form.email.trim(), page: pageAddress(form.page), ip: visitorIp(request.headers, options.ipHeader || undefined) })
    }
    catch {
      return 'failed'
    }
  }

  return {
    async GET(): Promise<Response> {
      if (!options.readKey || !await isOpen()) return answer(200, { open: false })
      const time = String(now())
      return answer(200, { open: true, token: `${time}.${sign(time)}` })
    },

    async POST(request: Request): Promise<Response> {
      const status = options.readKey ? await signUp(request) : 'closed'
      if (status === 'closed') open = null
      return answer(STATUS[status], { status })
    },
  }
}

/**
 * The visitor's address, from the one header the proxy in front of the site writes: a visitor can send any other. Only
 * its last entry counts, since each proxy adds the address it saw at the end. Undefined when there's none, or when it's
 * an address inside a network, which would count every visitor as one.
 */
export function visitorIp(headers: Headers, header = 'x-forwarded-for'): string | undefined {
  const ip = headers.get(header)?.split(',').at(-1)?.trim().replace(/^::ffff:(?=\d+\.)/i, '')
  return ip && isIP(ip) && !isPrivate(ip) ? ip : undefined
}

function isPrivate(ip: string): boolean {
  return /^(0|10|127)\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
    || /^(::1?$|f[cd]|fe[89ab])/i.test(ip)
}

/** The page's address without its query, which can carry anything. */
function pageAddress(page: unknown): string | undefined {
  if (typeof page !== 'string' || !URL.canParse(page)) return undefined
  const url = new URL(page)
  return /^https?:$/.test(url.protocol) ? (url.origin + url.pathname).slice(0, 500) : undefined
}

function answer(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** The body as an object, or null when it isn't one or is over the limit, so a huge request is never held in memory. */
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body || Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null

  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }

  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return body && typeof body === 'object' ? body as Record<string, unknown> : null
  }
  catch {
    return null
  }
}
