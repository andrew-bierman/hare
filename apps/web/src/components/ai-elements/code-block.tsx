'use client'

import { CheckIcon, CopyIcon, WrapTextIcon } from 'lucide-react'
import type { ComponentProps, HTMLAttributes } from 'react'
import {
	createContext,
	memo,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import type { BundledLanguage, ThemedToken } from 'shiki'
import { Button } from '@/components/ui/button'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import {
	createRawTokens,
	getCachedTokens,
	highlightCode,
	type TokenizedCode,
} from './code-block-highlight'

export { getCachedTokens, highlightCode, type TokenizedCode }

// Shiki uses bitflags for font styles: 1=italic, 2=bold, 4=underline
const isItalic = (fontStyle: number | undefined): boolean =>
	fontStyle !== undefined && fontStyle % 2 === 1
const isBold = (fontStyle: number | undefined): boolean =>
	fontStyle !== undefined && Math.floor(fontStyle / 2) % 2 === 1
const isUnderline = (fontStyle: number | undefined): boolean =>
	fontStyle !== undefined && Math.floor(fontStyle / 4) % 2 === 1

interface KeyedToken {
	token: ThemedToken
	key: string
}

interface KeyedLine {
	tokens: KeyedToken[]
	key: string
}

const addKeysToTokens = (lines: ThemedToken[][]): KeyedLine[] =>
	lines.map((line, lineIdx) => ({
		key: `line-${lineIdx}`,
		tokens: line.map((token, tokenIdx) => ({
			key: `line-${lineIdx}-${tokenIdx}`,
			token,
		})),
	}))

const TokenSpan = memo(function TokenSpan({ token }: { token: ThemedToken }) {
	return (
		<span
			className="dark:!bg-[var(--shiki-dark-bg)] dark:!text-[var(--shiki-dark)]"
			style={{
				backgroundColor: token.bgColor,
				color: token.color,
				fontStyle: isItalic(token.fontStyle) ? 'italic' : undefined,
				fontWeight: isBold(token.fontStyle) ? 'bold' : undefined,
				textDecoration: isUnderline(token.fontStyle) ? 'underline' : undefined,
				...token.htmlStyle,
			}}
		>
			{token.content}
		</span>
	)
})

const LINE_NUMBER_CLASSES = cn(
	'block',
	'before:content-[counter(line)]',
	'before:inline-block',
	'before:[counter-increment:line]',
	'before:w-8',
	'before:mr-4',
	'before:text-right',
	'before:text-muted-foreground/50',
	'before:font-mono',
	'before:select-none',
)

const LineSpan = memo(function LineSpan({
	keyedLine,
	showLineNumbers,
}: {
	keyedLine: KeyedLine
	showLineNumbers: boolean
}) {
	return (
		<span className={showLineNumbers ? LINE_NUMBER_CLASSES : 'block'}>
			{keyedLine.tokens.length === 0
				? '\n'
				: keyedLine.tokens.map(({ token, key }) => <TokenSpan key={key} token={token} />)}
		</span>
	)
})

type CodeBlockProps = HTMLAttributes<HTMLDivElement> & {
	code: string
	language: BundledLanguage
	showLineNumbers?: boolean
	wordWrap?: boolean
}

interface CodeBlockContextType {
	code: string
	wordWrap: boolean
	toggleWordWrap: () => void
}

const noop = () => undefined

const CodeBlockContext = createContext<CodeBlockContextType>({
	code: '',
	wordWrap: false,
	toggleWordWrap: noop,
})

const CodeBlockBody = memo(
	({
		tokenized,
		showLineNumbers,
		wordWrap,
		className,
	}: {
		tokenized: TokenizedCode
		showLineNumbers: boolean
		wordWrap: boolean
		className?: string
	}) => {
		const preStyle = useMemo(
			() => ({
				backgroundColor: tokenized.bg,
				color: tokenized.fg,
			}),
			[tokenized.bg, tokenized.fg],
		)

		const keyedLines = useMemo(() => addKeysToTokens(tokenized.tokens), [tokenized.tokens])

		return (
			<pre
				className={cn(
					'dark:!bg-[var(--shiki-dark-bg)] dark:!text-[var(--shiki-dark)] m-0 p-4 text-sm',
					wordWrap && 'whitespace-pre-wrap break-words',
					className,
				)}
				data-word-wrap={wordWrap ? 'true' : undefined}
				style={preStyle}
			>
				<code
					className={cn(
						'font-mono text-sm',
						showLineNumbers && '[counter-increment:line_0] [counter-reset:line]',
					)}
				>
					{keyedLines.map((keyedLine) => (
						<LineSpan key={keyedLine.key} keyedLine={keyedLine} showLineNumbers={showLineNumbers} />
					))}
				</code>
			</pre>
		)
	},
	(prevProps, nextProps) =>
		prevProps.tokenized === nextProps.tokenized &&
		prevProps.showLineNumbers === nextProps.showLineNumbers &&
		prevProps.wordWrap === nextProps.wordWrap &&
		prevProps.className === nextProps.className,
)

CodeBlockBody.displayName = 'CodeBlockBody'

export const CodeBlockContainer = memo(function CodeBlockContainer({
	className,
	language,
	style,
	...props
}: HTMLAttributes<HTMLDivElement> & { language: string }) {
	const mergedStyle = useMemo(
		() => ({
			containIntrinsicSize: 'auto 200px',
			contentVisibility: 'auto' as const,
			...style,
		}),
		[style],
	)

	return (
		<div
			className={cn(
				'group relative w-full overflow-hidden rounded-md border bg-background text-foreground',
				className,
			)}
			data-language={language}
			style={mergedStyle}
			{...props}
		/>
	)
})

export const CodeBlockHeader = memo(function CodeBlockHeader({
	children,
	className,
	...props
}: HTMLAttributes<HTMLDivElement>) {
	return (
		<div
			className={cn(
				'flex items-center justify-between border-b bg-muted/80 px-3 py-2 text-muted-foreground text-xs',
				className,
			)}
			{...props}
		>
			{children}
		</div>
	)
})

export const CodeBlockTitle = ({
	children,
	className,
	...props
}: HTMLAttributes<HTMLDivElement>) => (
	<div className={cn('flex items-center gap-2', className)} {...props}>
		{children}
	</div>
)

export const CodeBlockFilename = ({
	children,
	className,
	...props
}: HTMLAttributes<HTMLSpanElement>) => (
	<span className={cn('font-mono', className)} {...props}>
		{children}
	</span>
)

export const CodeBlockActions = ({
	children,
	className,
	...props
}: HTMLAttributes<HTMLDivElement>) => (
	<div className={cn('-my-1 -mr-1 flex items-center gap-1', className)} {...props}>
		{children}
	</div>
)

export const CodeBlockContent = memo(function CodeBlockContent({
	code,
	language,
	showLineNumbers = false,
	wordWrap: wordWrapProp,
}: {
	code: string
	language: BundledLanguage
	showLineNumbers?: boolean
	wordWrap?: boolean
}) {
	const { wordWrap: contextWordWrap } = useContext(CodeBlockContext)
	const wordWrap = wordWrapProp ?? contextWordWrap

	const rawTokens = useMemo(() => createRawTokens(code), [code])
	const syncTokens = useMemo(
		() => getCachedTokens(code, language) ?? rawTokens,
		[code, language, rawTokens],
	)

	const [asyncState, setAsyncState] = useState<{
		code: string
		language: BundledLanguage
		tokens: TokenizedCode
	} | null>(null)

	useEffect(() => {
		if (getCachedTokens(code, language)) return
		let cancelled = false

		highlightCode(code, language, (result) => {
			if (!cancelled) {
				setAsyncState({ code, language, tokens: result })
			}
		})

		return () => {
			cancelled = true
		}
	}, [code, language])

	const tokenized =
		asyncState && asyncState.code === code && asyncState.language === language
			? asyncState.tokens
			: syncTokens

	return (
		<div className="relative overflow-auto">
			<CodeBlockBody showLineNumbers={showLineNumbers} tokenized={tokenized} wordWrap={wordWrap} />
		</div>
	)
})

export const CodeBlock = memo(function CodeBlock({
	code,
	language,
	showLineNumbers = false,
	wordWrap: defaultWordWrap = false,
	className,
	children,
	...props
}: CodeBlockProps) {
	const [wrapOverride, setWrapOverride] = useState<boolean | null>(null)
	const wordWrap = wrapOverride ?? defaultWordWrap

	const toggleWordWrap = useCallback(() => {
		setWrapOverride((prev) => !(prev ?? defaultWordWrap))
	}, [defaultWordWrap])

	const contextValue = useMemo(
		() => ({ code, wordWrap, toggleWordWrap }),
		[code, wordWrap, toggleWordWrap],
	)

	return (
		<CodeBlockContext.Provider value={contextValue}>
			<CodeBlockContainer className={className} language={language} {...props}>
				{children}
				<CodeBlockContent
					code={code}
					language={language}
					showLineNumbers={showLineNumbers}
					wordWrap={wordWrap}
				/>
			</CodeBlockContainer>
		</CodeBlockContext.Provider>
	)
})

export type CodeBlockCopyButtonProps = ComponentProps<typeof Button> & {
	onCopy?: () => void
	onError?: (error: Error) => void
	timeout?: number
}

export const CodeBlockCopyButton = memo(function CodeBlockCopyButton({
	onCopy,
	onError,
	timeout = 2000,
	children,
	className,
	...props
}: CodeBlockCopyButtonProps) {
	const [isCopied, setIsCopied] = useState(false)
	const isCopiedRef = useRef(false)
	const timeoutRef = useRef<number>(0)
	const { code } = useContext(CodeBlockContext)

	const copyToClipboard = useCallback(async () => {
		if (typeof window === 'undefined' || !navigator?.clipboard?.writeText) {
			onError?.(new Error('Clipboard API not available'))
			return
		}
		if (isCopiedRef.current) return

		try {
			await navigator.clipboard.writeText(code)
			isCopiedRef.current = true
			setIsCopied(true)
			onCopy?.()
			timeoutRef.current = window.setTimeout(() => {
				isCopiedRef.current = false
				setIsCopied(false)
			}, timeout)
		} catch (error) {
			onError?.(error as Error)
		}
	}, [code, onCopy, onError, timeout])

	useEffect(
		() => () => {
			window.clearTimeout(timeoutRef.current)
		},
		[],
	)

	const Icon = isCopied ? CheckIcon : CopyIcon

	return (
		<Button
			aria-label={isCopied ? 'Copied code' : 'Copy code'}
			className={cn('shrink-0', className)}
			onClick={() => void copyToClipboard()}
			size="icon"
			title={isCopied ? 'Copied' : 'Copy code'}
			type="button"
			variant="ghost"
			{...props}
		>
			{children ?? <Icon aria-hidden="true" size={14} />}
		</Button>
	)
})

export type CodeBlockWrapButtonProps = ComponentProps<typeof Button>

export const CodeBlockWrapButton = memo(function CodeBlockWrapButton({
	children,
	className,
	onClick,
	...props
}: CodeBlockWrapButtonProps) {
	const { wordWrap, toggleWordWrap } = useContext(CodeBlockContext)

	const handleClick = useCallback(
		(event: React.MouseEvent<HTMLButtonElement>) => {
			toggleWordWrap()
			onClick?.(event)
		},
		[toggleWordWrap, onClick],
	)

	return (
		<Button
			aria-label={wordWrap ? 'Disable word wrap' : 'Enable word wrap'}
			aria-pressed={wordWrap}
			className={cn('shrink-0', wordWrap && 'bg-accent text-accent-foreground', className)}
			onClick={handleClick}
			size="icon"
			title={wordWrap ? 'Disable word wrap' : 'Enable word wrap'}
			type="button"
			variant="ghost"
			{...props}
		>
			{children ?? <WrapTextIcon aria-hidden="true" size={14} />}
		</Button>
	)
})

export type CodeBlockLanguageSelectorProps = ComponentProps<typeof Select>

export const CodeBlockLanguageSelector = (props: CodeBlockLanguageSelectorProps) => (
	<Select {...props} />
)

export type CodeBlockLanguageSelectorTriggerProps = ComponentProps<typeof SelectTrigger>

export const CodeBlockLanguageSelectorTrigger = ({
	className,
	...props
}: CodeBlockLanguageSelectorTriggerProps) => (
	<SelectTrigger
		className={cn('h-7 border-none bg-transparent px-2 text-xs shadow-none', className)}
		size="sm"
		{...props}
	/>
)

export type CodeBlockLanguageSelectorValueProps = ComponentProps<typeof SelectValue>

export const CodeBlockLanguageSelectorValue = (props: CodeBlockLanguageSelectorValueProps) => (
	<SelectValue {...props} />
)

export type CodeBlockLanguageSelectorContentProps = ComponentProps<typeof SelectContent>

export const CodeBlockLanguageSelectorContent = ({
	align = 'end',
	...props
}: CodeBlockLanguageSelectorContentProps) => <SelectContent align={align} {...props} />

export type CodeBlockLanguageSelectorItemProps = ComponentProps<typeof SelectItem>

export const CodeBlockLanguageSelectorItem = (props: CodeBlockLanguageSelectorItemProps) => (
	<SelectItem {...props} />
)
