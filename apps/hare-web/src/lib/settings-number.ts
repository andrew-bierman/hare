/** HTML number input bounds for a stored value shown divided by `scale`. */
export function scaledNumberInput(options: {
	min?: number
	max?: number
	step?: number
	scale?: number
}) {
	const scale = options.scale ?? 1
	return {
		...(options.min === undefined ? {} : { min: options.min / scale }),
		...(options.max === undefined ? {} : { max: options.max / scale }),
		...(options.step === undefined ? {} : { step: options.step / scale }),
	}
}
