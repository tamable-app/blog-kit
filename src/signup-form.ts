/** What a signup form shows after sending. */
export type SignupOutcome = 'sent' | 'invalid' | 'busy' | 'closed' | 'failed'

export interface SignupFields {
  email: string
  /** What's in the field people can't see. */
  website?: string
}

/** The browser's half of a signup form, for whatever draws it. It only talks to the blog's own route. */
export function createSignupForm(endpoint = '/api/newsletter') {
  let token = ''

  /** Whether to show the form. Also starts the clock that tells people from scripts, so call it when the page opens. */
  async function load(): Promise<boolean> {
    try {
      const response = await fetch(endpoint, { cache: 'no-store' })
      const body = await response.json() as { open?: boolean, token?: string }
      token = body.token ?? ''
      return response.ok && body.open === true
    }
    catch {
      return false
    }
  }

  async function send(fields: SignupFields): Promise<string | undefined> {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, token, page: location.origin + location.pathname }),
    })
    return (await response.json() as { status?: string }).status
  }

  async function submit(fields: SignupFields): Promise<SignupOutcome> {
    try {
      let status = await send(fields)
      // Sent within a moment of opening the page, or from one left open for days: ask again, wait, send once more.
      if (status === 'stale' && await load()) {
        await new Promise(resolve => setTimeout(resolve, 2_500))
        status = await send(fields)
      }
      if (status === 'accepted') return 'sent'
      return status === 'invalid' || status === 'busy' || status === 'closed' ? status : 'failed'
    }
    catch {
      return 'failed'
    }
  }

  return { load, submit }
}

/** What to tell the reader. The starters use these words; a blog in another language brings its own. */
export const SIGNUP_MESSAGES: Record<SignupOutcome, string> = {
  sent: 'Check your inbox and press the button in the email to confirm.',
  invalid: 'That doesn’t look like an email address.',
  busy: 'Too many signups from here. Try again in an hour.',
  closed: 'Signups are closed right now.',
  failed: 'Something went wrong. Please try again.',
}
