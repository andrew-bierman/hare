// The persona animation, served from hare's own origin out of R2. Web and Apple both load it from here.

export const PERSONA_ASSET_PATH = '/persona/obsidian-2.0.riv'

/** Answers the one public file; 404 when the bucket or the object is missing, and clients show a dot. */
export async function servePersonaAsset(bucket: R2Bucket | undefined): Promise<Response> {
	const object = await bucket?.get(PERSONA_ASSET_PATH.slice(1))
	if (!object) return new Response('Not found', { status: 404 })
	return new Response(object.body, {
		headers: {
			'content-type': 'application/octet-stream',
			// The file name carries its version, so it never changes under one URL.
			'cache-control': 'public, max-age=31536000, immutable',
			etag: object.httpEtag,
		},
	})
}
