/** Public projection for the maintenance picker; no credentials or other accounts' data. */
export interface MaintenanceCredit {
  id: string;
  settled_at: string;
  version: string;
  counterparty: string;
  label: string;
  reference: string;
  source_job: string | null;
  source_title: string | null;
  source_client: string | null;
}

export type MaintenanceCredits =
  | { state: "offline" }
  | { state: "ready"; options: MaintenanceCredit[]; receipt: string | null; amount: number; hasMore: boolean };

export const maintenanceCreditPageSize = 25;
