// The part of Moodbots' API that hare uses. See build.sh.
export interface AvatarDefinition {
	version: number
	id: string
	name: string
}

export type AvatarState =
	| 'idle'
	| 'listening'
	| 'thinking'
	| 'working'
	| 'waiting'
	| 'speaking'
	| 'blocked'
	| 'done'
	| 'sleeping'

export interface AvatarOptions {
	definition: AvatarDefinition
	color?: string
	eyeColor?: string
	state?: AvatarState
	/** 0 is flat; 6 is the natural depth. */
	depth?: number
	followPointer?: boolean
	reducedMotion?: boolean | 'system'
	/** One fixed pose, never animated. */
	still?: boolean
	/** `""` marks the avatar decorative. */
	label?: string
}

export interface MountedAvatar {
	update(options: Partial<AvatarOptions>): void
	destroy(): void
}

export function mountAvatar(element: HTMLElement, options: AvatarOptions): MountedAvatar

export const avatars: Record<
	'robot' | 'cat' | 'fox' | 'owl' | 'ghost' | 'bunny' | 'octopus' | 'frog',
	AvatarDefinition
>
