import { Elysia, prefix, sse } from 'elysia'
import { startSpan } from '@elysia/opentelemetry'

import { powMacro } from '@arona/modules/pow'
import {
	cache,
	DOCS_URL,
	isDev,
	log,
	rateLimitMacro,
	redis,
	retry,
	structure,
	turnstileMacro
} from '@arona/libs'

import { AI } from './service'
import { createCacheKey, deduplicateReferences, SemanticCache } from './libs'
import { Models, type Reference } from './model'

const busy =
	'Elysia chan is feeling a bit under the weather right now. Please try again later!'

// JSON keeps data on one line so the client gets back the exact text the checksum signed
const event = (
	event: 'text' | 'reasoning' | 'tool' | 'done' | 'error',
	data: unknown
) => sse({ event, data: JSON.stringify(data) })

export const ai = new Elysia()
	.model(prefix.capitalize('AI', Models))
	.decorate({ AI })
	.use(powMacro)
	.use(rateLimitMacro)
	.use(turnstileMacro)
	.post(
		'/ask',
		{
			body: 'AI.Ask',
			parse: 'json',
			turnstile: true,
			pow: !isDev as true,
			beforeHandle({ body: { history, anchor }, status }) {
				if (history?.length && !AI.Checksum.verify(history, anchor))
					return status(
						422,
						'Invalid history. Please start a new conversation.'
					)
			}
		},
		async function* ({
			AI,
			body,
			body: { seed, message, history, reference, think, anchor },
			ip,
			request
		}) {
			// every chunk of text the client renders, signed at the end
			let response = ''
			const text = (chunk: string) => {
				response += chunk

				return event('text', chunk)
			}

			try {
				const responseCache = await AI.getCache(body, ip)

				if (responseCache) yield text(responseCache)
				else {
					const references: Reference[] = []
					if (reference)
						await cache(`page:${reference}`, () =>
							retry(
								() =>
									AI.readPage(
										reference
									) as unknown as Reference[]
							)
						).then((pages) => {
							if (pages.length)
								references.push(
									...pages.map((page) => ({
										...page,
										score: 1
									}))
								)
						})

					const stream = AI.ask({
						abortSignal: request.signal,
						seed,
						message,
						history,
						references,
						ip,
						think:
							message.includes('```') || message.length > 1024
								? true
								: think,
						onFinish({ usage, text, reasoning }) {
							const ai = startSpan('AI Log')
							ai.setAttributes({
								'ai.question': message,
								'ai.response': text,
								'ai.reasoning': reasoning,
								'ai.references': references.map((x) => x.link),
								'ai.input_tokens': usage.inputTokens,
								'ai.cached_input_tokens':
									usage.cachedInputTokens,
								'ai.output_tokens': usage.outputTokens,
								'ai.reasoning_tokens': usage.reasoningTokens,
								'ai.total_tokens': usage.totalTokens
							})
							ai.end()
						}
					})

					const streamSpan = startSpan('Stream')

					// text resuming after a tool call starts a new paragraph
					let afterTool = false

					for await (const part of stream)
						if (part.type === 'text') {
							yield text(
								afterTool && response
									? '\n\n' + part.text
									: part.text
							)
							afterTool = false
						} else if (part.type === 'reasoning')
							yield event('reasoning', part.text)
						else {
							afterTool = true
							yield event('tool', {
								name: part.name,
								input: part.input
							})
						}

					streamSpan.end()

					if (!response.trim()) {
						yield event('error', busy)
						return
					}

					const sources = deduplicateReferences(references).toSorted(
						(a, b) => b.score - a.score
					)

					if (sources.length)
						yield text(
							'\n\n' +
								sources
									.map(
										(source) =>
											`- [${source.title}](${DOCS_URL}/${source.link})`
									)
									.join('\n')
						)

					// Intentionally no await the rest to not block the response
					const key = createCacheKey({
						message,
						seed,
						history,
						think,
						page: reference
					})

					if (key)
						redis.set(
							key,
							response,
							'EX',
							// shorter expiration for long messages
							message.length > 256 ? 1_800 : 10_800
						)

					if (history?.length)
						AI.VolatileHistoryCache.set(body, response)
					else if (seed && !reference)
						AI.NoHistoryWithSeedCache.set(
							{ message, seed },
							response
						)

					AI.FallbackCache.set(body, response)

					if (!reference)
						SemanticCache.normalize(message, ip).then(
							(normalized) => {
								if (normalized)
									SemanticCache.set(normalized, response)
							}
						)
				}

				yield event('done', {
					checksum: AI.Checksum.sign(
						history?.at(-1)?.checksum ?? anchor ?? '',
						message,
						response
					)
				})
			} catch (error) {
				log(error)

				yield event('error', busy)
			}
		}
	)

const reIndexWebhookEndpoint = process.env.REINDEX_ENDPOINT
const reIndexSecret = process.env.REINDEX_SECRET

if (reIndexWebhookEndpoint && reIndexSecret)
	ai.patch(
		reIndexWebhookEndpoint,
		{
			beforeHandle({ headers, status }) {
				if (headers['reindex_secret'] !== reIndexSecret)
					return status(404, 'NOT_FOUND')
			}
		},
		async function* () {
			yield 'Indexing...'

			await structure()

			yield 'Done'
		}
	)

// Separate from main app so it doesn't has type inference
// ai.use((app) => {
// 	const GATEWAY_ID = process.env.AI_GATEWAY_ID
// 	const ACCOUNT_ID = process.env.CF_ACCOUNT_ID

// 	if (!ACCOUNT_ID || !GATEWAY_ID) return app

// 	return app.post(
// 		'/feedback/:id',
// 		({ body, status, params: { id } }) =>
// 			retry(() =>
// 				fetch(
// 					`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai-gateway/gateways/${GATEWAY_ID}/logs/${id}`,
// 					{
// 						method: 'PATCH',
// 						headers: {
// 							'Content-Type': 'application/json',
// 							Authorization: `Bearer ${process.env.AI_GATEWAY_KEY}`
// 						},
// 						body: JSON.stringify({
// 							feedback: body ? 1 : -1
// 						})
// 					}
// 				)
// 			)
// 				.then(() => body)
// 				.catch(() => status(418)),
// 		{
// 			parse: 'text',
// 			body: t.Boolean()
// 		}
// 	)
// })
