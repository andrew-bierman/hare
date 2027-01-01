// The half of Moodbots the Apple apps run in JavaScriptCore for the web-only finishes: the library's own
// animator, frames and baked volume. Swift draws what this returns, the body with the Metal translation of
// the same shader. It mirrors `mountAvatar` and the canvas painter; `gen-mascots.ts` bundles it.
import { createAnimator, examples, type AvatarState, type Animator } from 'moodbots'
import { avatarColors, gallery } from 'moodbots/gallery'
import { bakeVolume3D } from '../node_modules/moodbots/packages/core/src/dom/sdf/renderer.ts'
import {
	exposedHeight,
	SOCKET_PAD,
	socketKey,
	socketRegion,
} from '../node_modules/moodbots/packages/core/src/dom/materials/socket.ts'
import {
	flattenPath,
	parsePath,
	type Point,
} from '../node_modules/moodbots/packages/core/src/path.ts'
import {
	type EyeMark,
	liveFrame,
	preparedVolume,
	ribbonPointsOf,
} from '../node_modules/moodbots/packages/core/src/render.ts'
import { dyeRamp } from '../node_modules/moodbots/packages/core/src/dom/fluffy/dye.ts'
import {
	buildMesh,
	rootsIn,
	type FluffyShape,
} from '../node_modules/moodbots/packages/core/src/dom/fluffy/mesh.ts'
import { fluffyDetail } from '../node_modules/moodbots/packages/core/src/dom/fluffy/renderer.ts'

const SHAPES = new Map([...examples, ...gallery].map((shape) => [shape.id, shape]))
// As the web's SDF renderer has them.
const SOCKET_RISE = 0.8
const SDF_REACH = 4

interface Options {
	shape: string
	color: string
	eyeColor: string
	state: AvatarState
	mood: 'neutral' | 'happy'
	depth: number
	still: boolean
}

interface Avatar {
	animator: Animator
	options: Options
	tiles: [string, string]
}

const avatars = new Map<number, Avatar>()
let nextId = 1

const definitionOf = (options: Options) => SHAPES.get(options.shape) ?? SHAPES.get('robot')!

function configure(id: number, json: string): number {
	const options = JSON.parse(json) as Options
	if (options.color === 'own') options.color = avatarColors[options.shape]!
	if (options.eyeColor === 'default') options.eyeColor = '#151515'
	const known = avatars.get(id)
	if (known) {
		if (known.options.shape !== options.shape) known.tiles = ['', '']
		known.options = options
		return id
	}
	avatars.set(nextId, { animator: createAnimator(), options, tiles: ['', ''] })
	return nextId++
}

/** The body as a 3D distance field: half floats, and where it sits. */
function volume(id: number) {
	const { options } = avatars.get(id)!
	const { vol } = preparedVolume(definitionOf(options), options.depth)
	const baked = bakeVolume3D(vol, 104, 36)
	const b = vol.bounds
	const rx = (b.maxX - b.minX) / 2
	const ry = (b.maxY - b.minY) / 2
	return {
		data: baked.data,
		size: [104, 104, 36],
		boxMin: baked.boxMin,
		boxSpan: baked.boxSpan,
		voxelStep: baked.voxelStep,
		centre: [b.minX + rx, b.minY + ry],
		radius: Math.ceil(Math.hypot(rx, ry, baked.halfDepth) + SDF_REACH),
		halfDepth: baked.halfDepth,
		bottomY: baked.bottomY,
	}
}

// As the web's fluffy renderer has it.
const PILE_REACH = 4

/** A shape's coat at `scale` device pixels per viewBox unit: its mesh, its strands and how much to draw. */
function coat(shape: FluffyShape, halfDepth: number, scale: number) {
	const detail = fluffyDetail(scale)
	const mesh = buildMesh(shape, { cell: detail.cell, sockets: detail.fineSockets })
	const b = shape.bounds
	const rx = (b.maxX - b.minX) / 2
	const ry = (b.maxY - b.minY) / 2
	const body = detail.fineSockets ? mesh.fine : mesh.coarse
	return {
		vertices: mesh.vertices,
		indices: mesh.indices,
		roots: mesh.roots,
		body: [body.start, body.count],
		shell: [mesh.coarse.start, mesh.coarse.count],
		shells: detail.shells,
		drawnShells: detail.drawnShells,
		strands: rootsIn(mesh.roots.length / 8, detail.strandPasses),
		strandWidth: 8 / detail.strandPasses,
		centre: [b.minX + rx, b.minY + ry],
		extent: [rx, ry, halfDepth],
		radius: Math.ceil(Math.hypot(rx, ry, halfDepth) + PILE_REACH),
	}
}

function fur(id: number, scale: number) {
	const { options } = avatars.get(id)!
	const { vol } = preparedVolume(definitionOf(options), options.depth)
	return coat(vol, Math.max(0.5, ...vol.parts.map((part) => part.depth / 2)), scale)
}

/** A ball or bar of a state's mark, `aspect` times as tall as it is wide. */
function capsuleFur(aspect: number, scale: number) {
	const radius = 12
	const half = radius * aspect
	return coat(
		{ radius, bounds: { minX: -radius, maxX: radius, minY: -half, maxY: half } },
		radius,
		scale,
	)
}

function dye(color: string) {
	const value = Number.parseInt(color.slice(1), 16)
	return [...dyeRamp([value >> 16, (value >> 8) & 255, value & 255])]
}

function polygons(d: string): Point[][] {
	return flattenPath(parsePath(d, false))
}

/** An eye's contour, for Swift to rasterise into the socket tile as the web does on a canvas. */
function socketMark(mark: EyeMark) {
	const region = socketRegion(mark)
	const base = { ...region, exposure: exposedHeight(region.w, region.h), pad: SOCKET_PAD }
	if (mark.shape === 'pill')
		return {
			...base,
			pill: [mark.x, mark.y, mark.width, mark.height, mark.radius],
			polys: null,
			stroke: null,
		}
	return {
		...base,
		pill: null,
		polys: polygons(mark.d),
		stroke: mark.shape === 'arc' ? mark.strokeWidth : null,
	}
}

/** One frame: the view for the shader, the eyes' sockets and everything drawn around the body, back to front. */
function frame(id: number, now: number) {
	const avatar = avatars.get(id)!
	const { options } = avatar
	const definition = definitionOf(options)
	const step = avatar.animator.step({
		now,
		state: options.state,
		mood: options.mood,
		target: null,
		reducedMotion: options.still,
	})
	const drawn = liveFrame(definition, {
		color: options.color,
		eyeColor: options.eyeColor,
		depth: options.depth,
		state: options.state,
		mood: options.mood,
		stateAge: step.stateAge,
		motionBlend: step.motionBlend,
		time: now / 1000,
		// The shaded body replaces every slice, so ask for as few as the library will cut.
		size: 8,
		gaze: step.gaze,
		reducedMotion: options.still,
	})
	const { view, scale, eyes } = drawn.surface
	const { vol } = preparedVolume(definition, options.depth)
	const regions = [0, 0, 0, 0, 0, 0, 0, 0]
	const sizes = [0, 0, 0, 0]
	const tiles: (object | null)[] = [null, null]
	eyes.forEach(({ mark, dx, dy }, slot) => {
		const region = socketRegion(mark)
		regions.splice(
			4 * slot,
			4,
			region.cx + dx,
			region.cy + dy,
			region.span,
			(vol.eyeZ[slot] ?? 0) + SOCKET_RISE,
		)
		sizes.splice(2 * slot, 2, region.w, region.h * exposedHeight(region.w, region.h))
		const key = socketKey(mark)
		if (avatar.tiles[slot] !== key) {
			avatar.tiles[slot] = key
			tiles[slot] = socketMark(mark)
		}
	})

	const paths = new Map(drawn.paths.map((path) => [path.id, path]))
	const items: object[] = []
	let body = false
	for (const shape of drawn.shapes) {
		if (shape.kind === 'eye') continue
		if (shape.kind === 'slice') {
			const path = paths.get(shape.path)!
			if (shape.key.startsWith('mark-')) {
				items.push({
					kind: 'fill',
					polys: polygons(path.d),
					matrix: shape.matrix,
					color: drawn.color,
					evenOdd: path.evenOdd,
					round: path.round ? path.box : null,
				})
			} else if (!body && scale > 0.001) {
				// The body's slices follow one another: the shaded body takes the place of the first.
				body = true
				items.push({ kind: 'body', matrix: drawn.root, scale })
			}
		} else if (shape.kind === 'emote') {
			if (shape.body) continue
			items.push({
				kind: 'fill',
				polys: polygons(shape.d),
				matrix: shape.matrix,
				color: shape.ink ? drawn.ink : shape.fill,
				evenOdd: false,
				round: null,
			})
		} else {
			const points = ribbonPointsOf(shape)
			items.push({
				kind: 'ribbon',
				polys: points?.length ? [points] : polygons(shape.d),
				matrix: shape.matrix,
				gradient: shape.gradient,
			})
		}
	}
	return JSON.stringify({
		color: drawn.color,
		ink: drawn.ink,
		view: [
			view.cY,
			view.sY * view.sP,
			-view.sY * view.cP,
			0,
			view.cP,
			view.sP,
			view.sY,
			-view.cY * view.sP,
			view.facing,
		],
		regions,
		sizes,
		tiles,
		items,
	})
}

Object.assign(globalThis, {
	HareMascot: {
		configure,
		volume,
		fur,
		capsuleFur,
		dye,
		frame,
		destroy: (id: number) => avatars.delete(id),
	},
})
