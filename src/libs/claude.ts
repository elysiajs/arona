import { createHash } from 'crypto'

import Anthropic from '@anthropic-ai/sdk'

import type {
	CompletionOptions,
	StreamPart,
	StreamTextOptions,
	StreamUsage
} from './ai'

// reads ANTHROPIC_API_KEY
const client = new Anthropic()

const effort = {
	minimal: 'low',
	low: 'low',
	medium: 'medium',
	high: 'high'
} as const

/**
 * Opus 5.5 / Opus 5 / Fable 5.1 / Sonnet 5.5 classifiers can decline a request,
 * 'default' re-runs it server-side on Anthropic's recommended model for that refusal category.
 * Haiku has no fallback.
 */
const fallback = (model: string) =>
	/^claude-(fable-5-1|opus-5-5|opus-5|sonnet-5-5)$/.test(model)
		? {
				betas: [
					'server-side-fallback-2026-07-01'
				] as Anthropic.Beta.AnthropicBeta[],
				fallbacks: 'default' as const
			}
		: {}

// temperature, top_p, seed and presence penalty are rejected by the current API, so they are not forwarded
const params = ({
	model,
	maxOutputTokens,
	reasoningEffort,
	user
}: CompletionOptions) => ({
	model: model.model,
	// thinking shares max_tokens with the answer, keep enough room that it can't starve the reply
	max_tokens: Math.max(maxOutputTokens ?? 0, 16_000),
	thinking: { type: 'adaptive', display: 'summarized' } as const,
	output_config: { effort: effort[reasoningEffort ?? 'medium'] },
	// opaque id for abuse detection, never the raw IP
	metadata: user
		? { user_id: createHash('sha256').update(user).digest('hex') }
		: undefined,
	...fallback(model.model)
})

export async function generateText(
	options: CompletionOptions & { prompt: string }
): Promise<string> {
	const message = await client.beta.messages.create(
		{
			...params(options),
			system: options.system,
			messages: [{ role: 'user', content: options.prompt }]
		},
		{ signal: options.abortSignal }
	)

	if (message.stop_reason === 'refusal') return ''

	return message.content
		.flatMap((block) => (block.type === 'text' ? block.text : []))
		.join('')
}

/**
 * After a mid-output fallback, blocks before the last fallback marker belong to the
 * declined attempt: its thinking and tool calls must not be run or sent back
 */
const servedContent = (content: Anthropic.Beta.BetaContentBlock[]) => {
	const boundary = content.findLastIndex((block) => block.type === 'fallback')

	return content.filter(
		(block, index) =>
			index > boundary ||
			(block.type !== 'thinking' &&
				block.type !== 'redacted_thinking' &&
				block.type !== 'tool_use')
	)
}

export async function* streamText(
	options: StreamTextOptions
): AsyncGenerator<StreamPart> {
	const messages: Anthropic.Beta.BetaMessageParam[] = options.messages.map(
		({ role, content }) => ({
			role: role === 'assistant' ? 'assistant' : 'user',
			content
		})
	)

	const tools = Object.entries(options.tools).map(
		([name, tool]): Anthropic.Beta.BetaTool => ({
			name,
			description: tool.description,
			input_schema: tool.parameters as Anthropic.Beta.BetaTool.InputSchema
		})
	)

	let text = ''
	const reasoning: string[] = []
	const usage: StreamUsage = {
		inputTokens: 0,
		cachedInputTokens: 0,
		outputTokens: 0,
		reasoningTokens: 0,
		totalTokens: 0
	}

	try {
		for (let step = 0; step < options.maxSteps; step++) {
			const withTools =
				step < options.maxSteps - 1 && !options.stopWhen?.()

			const stream = client.beta.messages.stream(
				{
					...params(options),
					system: options.system,
					messages,
					// tools stay declared on the last round since history holds tool_use blocks, 'none' forces an answer
					tools,
					tool_choice: { type: withTools ? 'auto' : 'none' },
					// each round resends the previous one as prefix
					cache_control: { type: 'ephemeral' }
				},
				{ signal: options.abortSignal }
			)

			let stepReasoning = ''

			for await (const event of stream) {
				if (event.type !== 'content_block_delta') continue

				if (event.delta.type === 'text_delta') {
					text += event.delta.text
					yield { type: 'text', text: event.delta.text }
				} else if (event.delta.type === 'thinking_delta') {
					stepReasoning += event.delta.thinking
					yield { type: 'reasoning', text: event.delta.thinking }
				}
			}

			const message = await stream.finalMessage()

			if (stepReasoning) reasoning.push(stepReasoning)

			const cacheRead = message.usage.cache_read_input_tokens ?? 0
			const input =
				message.usage.input_tokens +
				cacheRead +
				(message.usage.cache_creation_input_tokens ?? 0)

			usage.inputTokens += input
			usage.cachedInputTokens += cacheRead
			usage.outputTokens += message.usage.output_tokens
			usage.totalTokens += input + message.usage.output_tokens

			// a refusal or max_tokens can cut a tool call off mid-input, never run those
			if (message.stop_reason !== 'tool_use') break

			const content = servedContent(message.content)
			const calls = content.filter(
				(block): block is Anthropic.Beta.BetaToolUseBlock =>
					block.type === 'tool_use'
			)
			if (!calls.length) break

			messages.push({ role: 'assistant', content })

			const results: Anthropic.Beta.BetaToolResultBlockParam[] = []

			for (const call of calls) {
				yield { type: 'tool', name: call.name, input: call.input }

				let result: unknown
				try {
					result = await options.tools[call.name]?.execute(call.input)
				} catch (error) {
					result = { error: String(error) }
				}

				results.push({
					type: 'tool_result',
					tool_use_id: call.id,
					content: JSON.stringify(result ?? null)
				})
			}

			// every result in one message keeps parallel tool calls working
			messages.push({ role: 'user', content: results })
		}
	} catch (error) {
		if (options.abortSignal?.aborted) return

		throw error
	}

	options.onFinish?.({ text, reasoning, usage })
}
