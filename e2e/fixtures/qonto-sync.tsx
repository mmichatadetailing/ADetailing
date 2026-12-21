import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Toaster } from "sonner";
import { WorkspaceProvider } from "../../src/components/workspace-provider";
import { QontoSyncProvider } from "../../src/components/banking/qonto-sync-provider";
import { QontoTreasuryCard } from "../../src/components/banking/qonto-treasury-card";
import BankPage from "../../src/app/(app)/banque/page";

// Only served by Playwright. The bootstrap, journal, balance and imports are all simulated.
function Fixture() {
  const [journal, setJournal] = useState(false);
  return <WorkspaceProvider><QontoSyncProvider>
    <button onClick={() => setJournal(!journal)}>Changer de page</button>
    {journal ? <BankPage /> : <QontoTreasuryCard />}
    <Toaster />
  </QontoSyncProvider></WorkspaceProvider>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
