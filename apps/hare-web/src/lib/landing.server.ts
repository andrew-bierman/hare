// Landing page data loader delegating to @hare/core's `loadLandingData`.
import {
	applyMarkup,
	type LandingData,
	loadLandingData as loadCoreLandingData,
	type PricedChatModel,
	type PricedVoiceModel,
} from '@hare/core'
import type { Db } from '@hare/data'
import { type AuthEnv, isLaunched } from './auth'

export { applyMarkup, type LandingData, type PricedChatModel, type PricedVoiceModel }

export async function loadLandingData(options: {
	env: Pick<AuthEnv, 'HARE_LAUNCHED'>
	db: Db
}): Promise<LandingData> {
	return loadCoreLandingData({ launched: isLaunched(options.env), db: options.db })
}
