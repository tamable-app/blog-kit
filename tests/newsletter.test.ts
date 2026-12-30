import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newsletterRoute, visitorIp } from '../src/newsletter'
import { createSignupForm } from '../src/signup-form'

let time = Date.parse('2027-01-04T10:00:00Z')
let answers: Record<string, () => Response>
let calls: Array<{ path: string, init: RequestInit }>

function route(readKey = 'read-key') {
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname.replace('/api/v1', '')
    calls.push({ path, init })
    return answers[path]!()
  }) as typeof globalThis.fetch
  return newsletterRoute({ apiUrl: 'https://api.tamable.test/api/v1', readKey, fetch, now: () => time })
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://blog.test/api/newsletter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

async function tokenFrom(blog: ReturnType<typeof route>): Promise<string> {
  const { token } = await (await blog.GET()).json() as { token: string }
  time += 5_000
  return token
}

const signups = () => calls.filter(call => call.path === '/newsletter/signups')

beforeEach(() => {
  time = Date.parse('2027-01-04T10:00:00Z')
  calls = []
  answers = {
    '/newsletter': () => Response.json({ data: { open: true } }),
    '/newsletter/signups': () => Response.json({ data: { status: 'accepted' } }, { status: 202 }),
  }
})

describe('whether to show the form', () => {
  it('asks Tamable once a minute, however many visits there are', async () => {
    const blog = route()
    const responses = await Promise.all([blog.GET(), blog.GET()])

    expect(await responses[0]!.json()).toMatchObject({ open: true })
    expect(responses[0]!.headers.get('cache-control')).toBe('no-store')
    expect(calls).toHaveLength(1)

    answers['/newsletter'] = () => Response.json({ data: { open: false } })
    time += 61_000
    expect(await (await blog.GET()).json()).toEqual({ open: false })
  })

  it('says no when Tamable does not answer, does not know, or there is no key', async () => {
    answers['/newsletter'] = () => Response.json({}, { status: 500 })
    expect(await (await route().GET()).json()).toEqual({ open: false })

    answers['/newsletter'] = () => Response.json({}, { status: 404 })
    expect(await (await route().GET()).json()).toEqual({ open: false })

    calls = []
    expect(await (await route('').GET()).json()).toEqual({ open: false })
    expect(calls).toHaveLength(0)
  })
})

describe('a signup', () => {
  it('goes to Tamable with the key, the page without its query, and the visitor', async () => {
    const blog = route()
    const token = await tokenFrom(blog)

    const response = await blog.POST(post({ email: ' ana@example.com ', website: '', token, page: 'https://blog.test/blog/hello?email=x#top' }, { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'accepted' })
    expect(signups()).toHaveLength(1)
    expect((signups()[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer read-key')
    expect(JSON.parse(String(signups()[0]!.init.body))).toEqual({ email: 'ana@example.com', page: 'https://blog.test/blog/hello', ip: '203.0.113.9' })
  })

  it('tells a script that filled the hidden field all went well, and passes nothing on', async () => {
    const blog = route()
    const response = await blog.POST(post({ email: 'ana@example.com', website: 'https://spam.test', token: await tokenFrom(blog) }))

    expect(response.status).toBe(202)
    expect(signups()).toHaveLength(0)
  })

  it('needs a token from the form: not made up, too fresh or too old', async () => {
    const blog = route()
    const { token } = await (await blog.GET()).json() as { token: string }
    const status = async (value: unknown) => (await blog.POST(post({ email: 'ana@example.com', token: value }))).status

    expect(await status(token)).toBe(400)
    time += 5_000
    expect(await status(undefined)).toBe(400)
    expect(await status(`${time - 5_000}.${'0'.repeat(64)}`)).toBe(400)
    expect(signups()).toHaveLength(0)
    expect(await status(token)).toBe(202)
    time += 25 * 60 * 60 * 1000
    expect(await status(token)).toBe(400)
  })

  it('refuses what another site could make a browser send, and what is not a form', async () => {
    const blog = route()
    const token = await tokenFrom(blog)

    expect((await blog.POST(post({ email: 'ana@example.com', token }, { 'Content-Type': 'text/plain' }))).status).toBe(422)
    expect((await blog.POST(post('nope'))).status).toBe(422)
    expect((await blog.POST(post('null'))).status).toBe(422)
    expect((await blog.POST(post({ email: ['ana@example.com'], token }))).status).toBe(422)
    expect((await blog.POST(post({ email: 'a'.repeat(20_000), token }))).status).toBe(422)
    expect(signups()).toHaveLength(0)
  })

  it.each([[422, 'invalid', 422], [409, 'closed', 409], [429, 'busy', 429], [500, 'failed', 502], [401, 'failed', 502]])('turns Tamable\'s %i into %s', async (from, status, to) => {
    const blog = route()
    const token = await tokenFrom(blog)
    answers['/newsletter/signups'] = () => Response.json({ message: 'No.' }, { status: from })

    const response = await blog.POST(post({ email: 'ana@example.com', token }))

    expect(response.status).toBe(to)
    expect(await response.json()).toEqual({ status })
    expect(signups()).toHaveLength(1)
  })
})

describe('the visitor\'s address', () => {
  const ip = (headers: Record<string, string>, header?: string) => visitorIp(new Headers(headers), header)

  it('is what the proxy in front added, not what the visitor sent', () => {
    expect(ip({ 'x-forwarded-for': '9.9.9.9, 203.0.113.9' })).toBe('203.0.113.9')
    expect(ip({ 'x-forwarded-for': '::ffff:203.0.113.9' })).toBe('203.0.113.9')
  })

  it('comes only from the header the site names', () => {
    const forged = { 'cf-connecting-ip': '9.9.9.9', 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '203.0.113.9' }
    expect(ip(forged)).toBe('203.0.113.9')
    expect(ip({ 'cf-connecting-ip': '2001:db8::1', 'x-forwarded-for': '1.2.3.4, 172.68.0.1' }, 'cf-connecting-ip')).toBe('2001:db8::1')
    expect(ip({ 'x-forwarded-for': '203.0.113.9' }, 'cf-connecting-ip')).toBeUndefined()
  })

  it('is left out when it is missing, made up or inside a network', () => {
    expect(ip({})).toBeUndefined()
    expect(ip({ 'x-forwarded-for': 'nope' })).toBeUndefined()
    expect(ip({ 'x-forwarded-for': '127.0.0.1' })).toBeUndefined()
    expect(ip({ 'x-forwarded-for': 'fd00::1' })).toBeUndefined()
  })
})

describe('the form in the browser', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('location', { origin: 'https://blog.test', pathname: '/blog/hello' })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function wire(blog: ReturnType<typeof route>) {
    vi.stubGlobal('fetch', async (_: string, init: RequestInit = {}) =>
      init.method === 'POST' ? blog.POST(post(String(init.body))) : blog.GET())
  }

  it('shows when signups are open and sends one', async () => {
    wire(route())
    const form = createSignupForm()

    expect(await form.load()).toBe(true)
    time += 5_000
    expect(await form.submit({ email: 'ana@example.com' })).toBe('sent')
    expect(JSON.parse(String(signups()[0]!.init.body)).page).toBe('https://blog.test/blog/hello')
  })

  it('waits and sends again for a reader who was quicker than a person should be', async () => {
    wire(route())
    const form = createSignupForm()
    await form.load()

    const outcome = form.submit({ email: 'ana@example.com' })
    // The clock the route reads moves with the wait.
    await vi.advanceTimersByTimeAsync(2_400)
    time += 2_500
    await vi.advanceTimersByTimeAsync(200)

    expect(await outcome).toBe('sent')
    expect(signups()).toHaveLength(1)
  })

  it('stays hidden, and says it failed, when the blog does not answer', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed')
    })
    const form = createSignupForm()

    expect(await form.load()).toBe(false)
    expect(await form.submit({ email: 'ana@example.com' })).toBe('failed')
  })
})
