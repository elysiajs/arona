import { SQL } from 'bun'

const url = process.env.DATABASE_URL
if(!url) throw new Error('DATABASE_URL is not set')

// Each cluster worker gets its own pool, so total connections = workers × max.
// Bun defaults to max 10 with idle connections never closed, which exhausts
// Postgres max_connections (default 100) once enough workers have warmed up
export const sql = new SQL(url!, {
	max: Number(process.env.DATABASE_POOL_SIZE) || 3,
	idleTimeout: 30
})
