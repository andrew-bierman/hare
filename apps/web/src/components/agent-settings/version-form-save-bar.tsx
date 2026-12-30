// Sticky save bar for the agent settings form, extracted from agent-settings.tsx.
import { TriangleAlertIcon } from 'lucide-react'
import { memo } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
import { problemNames } from '@/lib/settings-groups'
import type { SettingsForm } from './settings-form'

export const VersionFormSaveBar = memo(function VersionFormSaveBar({
	form,
	canEdit,
	versionNumber,
	newerVersion,
	saveError,
	onDiscard,
}: {
	form: SettingsForm
	canEdit: boolean
	versionNumber: number | null
	newerVersion: number | null
	saveError: Error | null
	onDiscard: () => void
}) {
	return (
		<div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t bg-background px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] in-data-[slot=sheet-content]:bg-popover">
			{newerVersion !== null && (
				<Alert>
					<TriangleAlertIcon />
					<AlertDescription>
						Version {newerVersion} was saved while you were editing. Save replaces it with your
						copy; Discard drops your edits and loads it.
					</AlertDescription>
				</Alert>
			)}
			{saveError && (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertDescription className="max-h-24 overflow-y-auto">
						{saveError.message}
					</AlertDescription>
				</Alert>
			)}
			<form.Subscribe
				selector={(s) =>
					[problemNames(s.fieldMeta).length, s.isDefaultValue, s.isSubmitting] as const
				}
			>
				{([problems, unchanged, submitting]) => (
					<Field orientation="horizontal" className="flex-wrap">
						<Button
							type="submit"
							disabled={!canEdit || unchanged || submitting}
							aria-keyshortcuts="Meta+S Control+S"
						>
							{submitting && <Spinner />}
							Save
							<Kbd
								aria-hidden="true"
								className="ml-1 hidden bg-primary-foreground/15 text-current sm:inline-flex"
							>
								⌘S
							</Kbd>
						</Button>
						<Button
							type="button"
							variant="outline"
							disabled={unchanged || submitting}
							onClick={onDiscard}
						>
							Discard
						</Button>
						{problems > 0 ? (
							<span className="text-destructive text-sm">
								{problems === 1 ? '1 setting needs' : `${problems} settings need`} fixing
							</span>
						) : (
							versionNumber !== null && <Badge variant="secondary">Version {versionNumber}</Badge>
						)}
					</Field>
				)}
			</form.Subscribe>
		</div>
	)
})
