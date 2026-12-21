import { AppShell } from "@/components/app-shell";
import { QontoSyncProvider } from "@/components/banking/qonto-sync-provider";
import { WorkspaceProvider } from "@/components/workspace-provider";

export default function ProductLayout({ children }: { children: React.ReactNode }) {
  return <WorkspaceProvider><QontoSyncProvider><AppShell>{children}</AppShell></QontoSyncProvider></WorkspaceProvider>;
}
