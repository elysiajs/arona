FROM oven/bun:canary AS build

WORKDIR /app

RUN apt update
RUN apt install -y git

# Cache packages installation
COPY package.json package.json
COPY bun.lock bun.lock

RUN bun install

COPY src src
COPY tsconfig.json tsconfig.json
COPY scripts/build.ts scripts/build.ts

ENV NODE_ENV=production

# AOT evaluates src/server.ts at build time, which requires runtime env
ARG DATABASE_URL REDIS_URL OPENAI_API_KEY OPENROUTER_API_KEY OPENROUTER_MODEL \
	OPENROUTER_MAIN_PROVIDERS ANTHROPIC_API_KEY ANTHROPIC_MODEL ANTHROPIC_SMALL_MODEL \
	GROQ_API_KEY CEREBRAS_API_KEY TURNSTILE_SECRET AXIOM_DATASET AXIOM_TOKEN \
	CHALLENGE_SECRET AI_CHECKSUM_SECRET REINDEX_SECRET REINDEX_ENDPOINT

RUN bun run build

FROM gcr.io/distroless/base

WORKDIR /app

COPY --from=build /app/dist/src server
COPY public public

ENV NODE_ENV=production

CMD ["./server"]

EXPOSE 3000
