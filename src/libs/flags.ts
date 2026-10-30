export const isDev =
	!process.env.NODE_ENV || process.env.NODE_ENV === 'development'
export const isProduction = process.env.NODE_ENV === 'production'

export const API_KEY = process.env['API_KEY'] ?? 'Blue Archive'

export const cookieDefaults = {
	path: '/',
	httpOnly: true,
	sameSite: 'strict',
	secure: isProduction
} as const

// Elysia 2 documentation, built from branch next
export const DOCS_URL = 'https://next.elysiajs.com'
