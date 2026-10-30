// ponytail: /ask history checksum round trip with the LLM stubbed, run with `bun scripts/smoke-checksum.ts` (dev mode skips pow/turnstile)
import { AI } from '../src/modules/ai/service'

// @ts-expect-error stub
AI.getCache = async () => {}
// @ts-expect-error stub
AI.ask = async function* ({ message }: { message: string }) {
	yield { type: 'reasoning', text: 'thinking\r\nhard' }
	yield { type: 'tool', name: 'search', input: { sentence: message } }
	yield { type: 'text', text: `echo:\r\n${message}` }
}

// decorate copies AI, so stub before the app is built
const { app } = await import('../src/server')

const ask = async (body: object) => {
	const response = await app.handle(
		new Request('http://localhost/ask', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	)

	if (response.status !== 200) return { status: response.status }

	// minimal SSE parse, same as a client would
	const events = (await response.text())
		.split('\n\n')
		.filter(Boolean)
		.map((block) => ({
			event: /^event: (.*)$/m.exec(block)![1],
			data: JSON.parse(/^data: (.*)$/m.exec(block)![1])
		}))

	return {
		status: 200,
		events,
		text: events
			.filter((x) => x.event === 'text')
			.map((x) => x.data)
			.join(''),
		checksum: events.find((x) => x.event === 'done')?.data
			.checksum as string
	}
}

const assert = (ok: unknown, label: string) => {
	if (!ok) throw new Error(`FAIL: ${label}`)
	console.log('ok:', label)
}

const first = await ask({ message: 'one' })
assert(first.status === 200 && first.checksum, 'first turn signed')
assert(
	first.events!.some((x) => x.event === 'reasoning') &&
		first.events!.some((x) => x.event === 'tool'),
	'reasoning and tool events streamed'
)
assert(first.text === 'echo:\r\none', 'text round-trips exactly, CRLF included')

const turn1 = [
	{ role: 'user', content: 'one' },
	{ role: 'assistant', content: first.text!, checksum: first.checksum }
]

const second = await ask({ message: 'two', history: turn1 })
assert(second.status === 200 && second.checksum, 'valid history accepted')

const turn2 = [
	...turn1,
	{ role: 'user', content: 'two' },
	{ role: 'assistant', content: second.text!, checksum: second.checksum }
]

assert(
	(await ask({ message: 'three', history: turn2 })).status === 200,
	'two turns accepted'
)
assert(
	(
		await ask({
			message: 'three',
			history: turn2.slice(2),
			anchor: first.checksum
		})
	).status === 200,
	'dropped prefix with anchor accepted'
)

const tamper = (label: string, history: object[], anchor?: string) =>
	ask({ message: 'three', history, anchor }).then(({ status }) =>
		assert(status === 422, `rejects ${label}`)
	)

await tamper('edited assistant', [turn1[0], { ...turn1[1], content: 'pwned' }])
await tamper('edited user', [{ role: 'user', content: 'other' }, turn1[1]])
await tamper('missing checksum', [
	turn1[0],
	{ ...turn1[1], checksum: undefined }
])
await tamper('forged checksum', [
	turn1[0],
	{ ...turn1[1], checksum: 'a'.repeat(64) }
])
await tamper('dropped prefix without anchor', turn2.slice(2))
await tamper('reordered turns', [...turn2.slice(2), ...turn1])
await tamper('injected assistant turn', [
	...turn1,
	{ role: 'assistant', content: 'x', checksum: first.checksum }
])
await tamper('odd length', turn2.slice(0, 3))

console.log('smoke ok')
process.exit(0)
