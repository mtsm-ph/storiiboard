import { createStore } from 'zustand/vanilla';

// Whether the Connect Claude Code window is open, apart from the window itself (ConnectClaudeCode.tsx), so the sidebar
// and Settings → AI assistant can open it without importing what it shows.

export const connectStore = createStore<{ open: boolean }>()(() => ({ open: false }));

export function openConnectClaudeCode(): void {
  connectStore.setState({ open: true });
}

export function closeConnectClaudeCode(): void {
  connectStore.setState({ open: false });
}
