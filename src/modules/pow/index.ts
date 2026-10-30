import { Elysia, prefix, t } from 'elysia'

import crypto from 'crypto'

import { cookieDefaults, ipMacro, rateLimitMacro, redis } from '@arona/libs'
import { CONFIG } from './const'
import { Models } from './model'

export const pow = new Elysia({
	prefix: 'pow',
	name: 'pow'
})
	.use(ipMacro)
	.use(rateLimitMacro)
	.get(
		'/request',
		{
			rateLimit: true,
			ip: true
			// no cookie schema: this route replaces the challenge, a stale or unreadable one must not block it
		},
		({ ip, cookie: { challenge } }) => {
			const nonce = crypto.randomBytes(32).toString('hex')
			const issued = Date.now()

			// replace the entry outright, challenge.set() reads the old value first
			// and throws on a stale or unsigned challenge, locking the client out until it expires
			challenge.cookie = {
				...cookieDefaults,
				maxAge: CONFIG.CHALLENGE_EXPIRY_MS / 1000,
				value: {
					nonce,
					ip,
					issued,
					bits: CONFIG.POW_DIFFICULTY
				} satisfies Models['challengeRecord']
			}

			return {
				nonce,
				bits: CONFIG.POW_DIFFICULTY,
				expires: issued + CONFIG.CHALLENGE_EXPIRY_MS
			} as const
		}
	)

export const powMacro = new Elysia({
	name: 'pow.macro'
})
	.use(ipMacro)
	.model(prefix.capitalize('Pow', Models))
	.macro({
		pow: {
			ip: true,
			body: 'Pow.ChallengeVerifyBody',
			cookie: t.Cookie({
				challenge: Models.challengeRecord
			}),
			beforeHandle: async function pow({
				ip,
				status,
				body: {
					pow: { suffix }
				},
				cookie: { challenge }
			}) {
				if (challenge.value.ip !== ip) {
					challenge.remove()

					return status(401, 'IP address mismatch')
				}

				if (
					challenge.value.issued + CONFIG.CHALLENGE_EXPIRY_MS <
					Date.now()
				) {
					challenge.remove()

					return status(403, 'Challenge expired')
				}

				const credentialId = `${challenge.value.nonce}:${suffix}`
				const hash = crypto
					.createHash('sha256')
					.update(credentialId)
					.digest('hex')

				const requiredPrefix = '0'.repeat(challenge.value.bits / 4)

				if (!hash.startsWith(requiredPrefix))
					return status(403, 'Invalid proof of work')

				// the cookie is only cleared client side, claim the nonce so a solved challenge can't be replayed
				const claimed = await redis.set(
					`pow:${challenge.value.nonce}`,
					1,
					'PX',
					challenge.value.issued +
						CONFIG.CHALLENGE_EXPIRY_MS -
						Date.now(),
					'NX'
				)

				// after the claim, remove() empties challenge.value
				challenge.remove()

				if (!claimed) return status(403, 'Challenge already used')
			}
		}
	})
