import { Elysia, file } from 'elysia'
// import { openapi, fromTypes } from '@elysia/openapi'
import { cors } from '@elysia/cors'

// import { opentelemetry } from '@elysia/opentelemetry'
// import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-node'
// import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto'

import { ai, pow } from './modules'
import { cookieDefaults, isDev, isProduction } from './libs'

export const app = new Elysia({
	cookie: {
		...cookieDefaults,
		secrets: process.env.CHALLENGE_SECRET,
		sign: isProduction ? 'challenge' : undefined
	}
})
	// .use(
	// 	openapi({
	// 		enabled: isDev
	// 		// references: fromTypes('src/server.ts')
	// 	})
	// )
	// .use(
	// 	opentelemetry({
	// 		spanProcessors: [
	// 			new BatchSpanProcessor(
	// 				new OTLPTraceExporter({
	// 					url: 'https://api.axiom.co/v1/traces',
	// 					headers: {
	// 						Authorization: `Bearer ${process.env.AXIOM_TOKEN}`,
	// 						'X-Axiom-Dataset': process.env.AXIOM_DATASET!
	// 					}
	// 				})
	// 			)
	// 		]
	// 	})
	// )
	.use(
		cors({
			origin: [
				'https://next.elysiajs.com',
				'https://elysiajs.com',
				'http://localhost:5173',
				'http://localhost:4321',
			],
			// explicit, the default echoes Access-Control-Request-Headers and sends 'undefined' without it
			allowedHeaders: ['content-type', 'x-turnstile-token', 'x-api-key']
		})
	)
	.get('/', file('public/arona.webp'))
	.get('/heath', 'ok')
	.use(ai)
	.use(pow)
