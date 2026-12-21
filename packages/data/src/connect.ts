// The connect token: a short-lived JWT that hare-web signs through the Better Auth jwt plugin and
// hare-agents verifies against the plugin's `jwks` table in the shared D1 (no HTTP hop).
import { jwks } from './auth-schema'
import type { Db } from './index'

/** The `aud` of every connect token, so no other Better Auth JWT opens an agent socket. */
export const CONNECT_AUDIENCE = 'hare-agents'

/** Query parameter that carries the token (browsers cannot set headers on a WebSocket). */
export const CONNECT_TOKEN_PARAM = 'hare_token'

/** Connect lifetime; the client fetches a fresh token on every reconnect. */
export const CONNECT_TOKEN_TTL = '5m'

/** Token `cls` → the Durable Object binding it may reach. */
export const CONNECT_CLASSES = { 'hare-chat': 'HareChat' } as const

export type ConnectClass = keyof typeof CONNECT_CLASSES

export interface ConnectClaims {
	/** User id. */
	sub: string
	/** Organization id (the org that pays). */
	oid: string
	/** Agent id. */
	aid: string
	cls: ConnectClass
	/** Durable Object instance name: one thread per member per agent. */
	do: string
}

/** The instance name for a member's thread with an agent. */
export const connectInstanceName = (agentId: string, userId: string) => `${agentId}.${userId}`

/**
 * The jwt plugin's public keys as a JWKS. Adapted from openmemory `apps/api/src/mcp.ts` readJwks;
 * the plugin's default key pair is Ed25519, so `alg` is EdDSA.
 */
export async function readJwks(db: Db) {
	const rows = await db.select({ id: jwks.id, publicKey: jwks.publicKey }).from(jwks)
	return {
		keys: rows.map((row) => ({ ...JSON.parse(row.publicKey), alg: 'EdDSA', kid: row.id })),
	}
}
