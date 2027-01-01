// The one place that talks to Moodbots, shared by the web component and the page the Apple apps run. A finish
// is its own chunk, fetched the first time somebody's agent wears it.
import { examples } from 'moodbots'
import { type AvatarMaterial, type AvatarOptions, mountAvatar } from 'moodbots/dom'
import { avatarColors, gallery } from 'moodbots/gallery'

const FINISHES: Record<string, () => Promise<AvatarMaterial>> = {
	fluffy: async () => (await import('moodbots/materials/fluffy')).fluffy,
	glass: async () => (await import('moodbots/materials/glass')).glass,
	pixel: async () => (await import('moodbots/materials/pixel')).pixel,
	clay: async () => (await import('moodbots/materials/clay')).clay,
	chrome: async () => (await import('moodbots/materials/chrome')).chrome,
	hologram: async () => (await import('moodbots/materials/hologram')).hologram,
}

const SHAPES = new Map([...examples, ...gallery].map((shape) => [shape.id, shape]))

export interface MascotOptions {
	shape: string
	finish: string
	/** A hex colour, or `own` for the shape's own. */
	color: string
	/** A hex colour, or `default` for the library's near-black. */
	eyeColor: string
	state: NonNullable<AvatarOptions['state']>
	mood: 'neutral' | 'happy'
	depth: number
	followPointer: boolean
	still: boolean
	view?: { yaw: number; pitch: number }
}

export interface MountedMascot {
	update(options: MascotOptions): void
	destroy(): void
}

function avatarOptions({ shape, finish, color, eyeColor, ...rest }: MascotOptions) {
	const definition = SHAPES.get(shape) ?? SHAPES.get('robot')!
	return {
		...rest,
		definition,
		color: color === 'own' ? avatarColors[definition.id] : color,
		eyeColor: eyeColor === 'default' ? undefined : eyeColor,
		// `still` already answers Reduce Motion, the same way the orb does.
		reducedMotion: false,
		// The wrapper names the persona.
		label: '',
	}
}

export function mountMascot(host: HTMLElement, options: MascotOptions): MountedMascot {
	const avatar = mountAvatar(host, avatarOptions(options))
	let finish = 'flat'
	let destroyed = false
	const wear = (next: string) => {
		if (next === finish) return
		finish = next
		const load = FINISHES[next]
		if (!load) return avatar.update({ material: 'flat' })
		// A finish that fails to load leaves the avatar flat.
		load().then(
			(material) => {
				if (!destroyed && finish === next) avatar.update({ material })
			},
			() => {},
		)
	}
	wear(options.finish)
	return {
		update(next) {
			avatar.update(avatarOptions(next))
			wear(next.finish)
		},
		destroy() {
			destroyed = true
			avatar.destroy()
		},
	}
}
