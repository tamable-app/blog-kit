# @tamable/blog-kit

The pieces every [Tamable](https://tamable.app) blog starter shares, whatever the framework: reading posts from Tamable's read API, turning them into what pages need, feeds, redirects, checking Tamable's deploy webhook, newsletter signups, and a fake Tamable for builds and tests without a key.

The starters built on it:

- [tamable-app/nuxt-blog](https://github.com/tamable-app/nuxt-blog)
- [tamable-app/next-blog](https://github.com/tamable-app/next-blog)
- [tamable-app/astro-blog](https://github.com/tamable-app/astro-blog)

It runs on the server only (Node 22 or newer), except `@tamable/blog-kit/signup-form`, which is for the browser. Your read key must never reach browser code.

```sh
npm install @tamable/blog-kit
```

## Read your posts

```ts
import { createContentSource, createTamableClient } from '@tamable/blog-kit'

const client = createTamableClient({
  apiUrl: 'https://api.tamable.app/api/v1',
  readKey: process.env.TAMABLE_READ_KEY!,
})

const content = createContentSource(client)

const posts = await content.allPosts() // every published post in full, newest first
const page = await content.postPage('hello-world') // one post, with its place in a series
const series = await content.seriesSummaries() // series with at least one published post
```

A content source reads each thing once and keeps it, which is what a build wants. In a dev server, pass `{ cache: false }` to always read fresh.

Post HTML comes ready to render: headings get `#` links to themselves and tables scroll inside their own box. Posts live at `/blog/{slug}`, so set Tamable's blog URL pattern to match.

`client` also reads one post (`getPost`, which tells you when a slug moved), one series, Tamable's redirects and previews:

```ts
const draft = await content.previewPage(token) // ready to render, never cached, null once the link expired
```

## Feeds and redirects

```ts
import { BLOG_PATH, buildRedirects, redirectPaths, rssXml, SERIES_PATH, sitemapEntries, sitemapXml } from '@tamable/blog-kit'

const rss = rssXml(posts, { siteUrl, title: 'My blog', description: 'Notes and stories', language: 'en' })
const sitemap = sitemapXml(sitemapEntries(['/', BLOG_PATH, SERIES_PATH], posts, series), siteUrl)

// Every permanent redirect, as path to path, one hop each.
const redirects = buildRedirects({
  posts: await content.postSummaries(),
  renamed: redirectPaths(await client.redirects(), siteUrl), // posts renamed in Tamable
  ghost: false, // true to also answer an old Ghost blog's addresses
})
```

The redirects always include the starters' old series and tag addresses (`/series/<slug>`, `/tags/<tag>`), which now live under `/blog`.

## Addresses

Everything lives under `/blog`: posts at `/blog/<slug>`, and each other section under a word of its own, so a new section never needs a new root.

```ts
import { postPath, seriesPath, tagPath, SERIES_PATH, TAGS_PATH } from '@tamable/blog-kit'

postPath('hello-world') // /blog/hello-world
seriesPath('getting-started') // /blog/series/getting-started
tagPath('work') // /blog/tags/work
```

A section's word can never be a post's address: Tamable doesn't give a blog post a slug in `RESERVED_SLUGS` (`series`, `tags`, `categories`, `page` and a few more). `isReservedSlug(slug)` checks one. Add a section under one of those words, never under a word outside the list.

## The deploy webhook

When published content changes, Tamable calls your site's webhook with a signed request. `@tamable/blog-kit/webhook` checks the signature and the timestamp:

```ts
import { checkWebhook, handleDeploy, SIGNATURE_HEADER } from '@tamable/blog-kit/webhook'

// Rebuild the site through your host's build hook:
const reply = await handleDeploy({
  rawBody, // the request body exactly as received
  signature: request.headers.get(SIGNATURE_HEADER),
  secret: process.env.TAMABLE_WEBHOOK_SECRET!,
  deployHookUrl: process.env.DEPLOY_HOOK_URL!,
})
return Response.json(reply.body, { status: reply.status })

// Or do something else when content changes, like clearing a cache:
const check = checkWebhook({ rawBody, signature, secret })
if (check.kind === 'changed') revalidate()
```

## Signups for posts by email

When a writer turns on signups for a site in Tamable, readers can ask for its posts by email. The form posts to a route on your own blog, which passes it to Tamable with the read key. Tamable emails the reader a link to confirm, and hosts the pages for confirming and unsubscribing. It needs a server, so a fully static site can't use it.

The route takes and gives web `Request` and `Response` objects:

```ts
import { newsletterRoute } from '@tamable/blog-kit/newsletter'

export const { GET, POST } = newsletterRoute({ apiUrl, readKey: process.env.TAMABLE_READ_KEY ?? '' })
```

`GET` says whether signups are open (asked of Tamable at most once a minute), so the form comes and goes without a rebuild. `POST` drops what scripts send (a hidden field, and forms sent within two seconds), and passes on the visitor's IP address, which Tamable uses to limit one visitor's signups.

That address is the last entry of `X-Forwarded-For`, the one the proxy in front of your site adds. Behind a CDN that entry is the CDN's own address, so name the header it writes instead: `newsletterRoute({ ..., ipHeader: 'cf-connecting-ip' })` for Cloudflare, `x-nf-client-connection-ip` for Netlify. Only name a header your host always sets, since a visitor can send any other.

In the browser, `@tamable/blog-kit/signup-form` does the talking and you draw the form:

```ts
import { createSignupForm, SIGNUP_MESSAGES } from '@tamable/blog-kit/signup-form'

const signup = createSignupForm('/api/newsletter')

if (await signup.load()) form.hidden = false // call it when the page opens
const outcome = await signup.submit({ email, website }) // sent, invalid, busy, closed or failed
message.textContent = SIGNUP_MESSAGES[outcome]
```

`website` is the hidden field: put an input people can't see or tab to in the form, and send whatever it holds.

The client has both calls too: `client.signupsOpen()` and `client.signUp({ email, page, ip })`.

## A fake Tamable

The package carries a small set of made-up posts and a server that answers with them like Tamable's read API does. Use it in CI so builds never need a real key:

```sh
npx fake-tamable                       # http://localhost:4010/api/v1, read key "fixture"
npx fake-tamable --port 4020 --fixtures ./my-fixtures
```

Or from code, in tests:

```ts
import { FAKE_READ_KEY, startFakeTamable } from '@tamable/blog-kit/fake'

const server = await startFakeTamable({ port: 4010 })
```

The fixtures themselves are importable too, for example `@tamable/blog-kit/fixtures/posts/hello-world.json`, a post with every kind of block.

## Development

```sh
npm install
npm run lint
npm run typecheck
npm test
npm run build
```

To release, bump the version, merge, and publish a GitHub release: the release workflow publishes to npm.

## License

MIT
