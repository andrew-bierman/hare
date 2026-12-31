import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * The just-created agent's configure and chat panes: side by side when the content area (not the
 * viewport, which also holds the sidebar) is at least 720px wide, tabs when narrower. Only CSS
 * changes at the threshold, so neither pane remounts and unsaved edits survive.
 */
export function AgentSetupLayout({
	tab,
	onTabChange,
	configurePane,
	chatPane,
}: {
	tab: "chat" | "configure";
	onTabChange: (tab: "chat" | "configure") => void;
	configurePane: ReactNode;
	chatPane: ReactNode;
}) {
	return (
		<Tabs
			value={tab}
			onValueChange={(value) => onTabChange(value as "chat" | "configure")}
			className="@container flex min-h-0 flex-1 flex-col gap-0"
		>
			<div className="shrink-0 border-b px-4 py-2 @[720px]:hidden">
				<TabsList className="w-full">
					<TabsTrigger value="chat">Chat</TabsTrigger>
					<TabsTrigger value="configure">Configure</TabsTrigger>
				</TabsList>
			</div>
			<div className="flex min-h-0 flex-1">
				<TabsContent
					value="configure"
					forceMount
					className="min-h-0 min-w-0 flex-1 overflow-hidden @max-[720px]:data-[state=inactive]:hidden @[720px]:max-w-2/5 @[720px]:border-r"
				>
					{configurePane}
				</TabsContent>
				<TabsContent
					value="chat"
					forceMount
					className="min-h-0 min-w-0 flex-1 @max-[720px]:data-[state=inactive]:hidden"
				>
					{chatPane}
				</TabsContent>
			</div>
		</Tabs>
	);
}
