import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ workspace: vi.fn(), admin: vi.fn(), context: vi.fn(), rpc: vi.fn(), sync: vi.fn(), declare: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.admin }));
vi.mock("@/lib/supabase/workspace", () => ({ requireAuthenticatedWorkspace: mocks.workspace, canManageBusiness: (role: string) => ["partner", "admin"].includes(role) }));
vi.mock("@/lib/integrations/token-crypto", () => ({ tokenEncryptionKeyStatus: () => "valid", encryptToken: () => "encrypted" }));
vi.mock("@/lib/integrations/qonto-journal", () => ({ readQontoJournal: mocks.context }));
vi.mock("@/lib/integrations/qonto-sync", () => ({ syncQonto: mocks.sync }));
vi.mock("@/lib/integrations/qonto-automation", () => ({ declareQontoService: mocks.declare }));
import { GET, POST } from "./route";

const request = (input: object) => new Request("https://app.test/api/integrations/qonto", { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
beforeEach(() => { vi.clearAllMocks(); });
it("interdit la banque aux employés avant tout accès privilégié", async () => {
  mocks.workspace.mockResolvedValue({ role: "employee" });
  expect((await GET(new Request("https://app.test/api/integrations/qonto"))).status).toBe(403);
  expect((await GET(new Request("https://app.test/api/integrations/qonto?maintenancePeriod=10000000-0000-4000-8000-000000000001"))).status).toBe(403);
  for (const action of ["sync", "sync_status", "connect", "disconnect", "settings", "reconcile", "reconcile_group", "declare_service","link_maintenance","settle_maintenance"]) expect((await POST(request({ action }))).status).toBe(403);
  expect(mocks.admin).not.toHaveBeenCalled();
  expect(mocks.context).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
const installment = "10000000-0000-4000-8000-000000000001";
const company = "10000000-0000-4000-8000-000000000002";
const syncRequest = (action = "sync") => request({ action, expectedOrganizationId: company });
function connected(data: Record<string, unknown> | null) {
  mocks.workspace.mockResolvedValue({ role: "partner", organizationId: company });
  const query = { select: () => query, eq: vi.fn(() => query), neq: vi.fn(() => query), maybeSingle: async () => ({ data, error: null }) };
  mocks.admin.mockReturnValue({ from: () => query });
  return query;
}
it("synchronise uniquement l’entreprise active, même après un changement dans un autre onglet", async () => {
  const query = connected({ enabled: true });
  for (const action of ["sync", "sync_status"]) {
    expect((await POST(request({ action, expectedOrganizationId: installment }))).status).toBe(409);
    expect((await POST(request({ action, organizationId: installment }))).status).toBe(400);
  }
  expect(mocks.admin).not.toHaveBeenCalled();
  mocks.sync.mockResolvedValue({ busy: false, pending: false });
  expect(await (await POST(syncRequest())).json()).toEqual({ busy: false, pending: false });
  expect(query.eq).toHaveBeenCalledWith("organization_id", company);
  expect(query.neq).toHaveBeenCalledWith("credentials_encrypted", "");
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.anything(), company);
});
it.each([[null, "not_connected"], [{ enabled: false }, "paused"]] as const)("n’importe rien si le compte est inactif : %s", async (connection, inactive) => {
  connected(connection);
  expect(await (await POST(syncRequest())).json()).toEqual({ inactive });
  expect(mocks.sync).not.toHaveBeenCalled();
});
it("suit le verrou d’un autre import sans redémarrer celui-ci ni annoncer un succès en cas d’erreur", async () => {
  connected({ enabled: true, lease_until: new Date(Date.now() + 60_000).toISOString() });
  expect(await (await POST(syncRequest())).json()).toEqual({ busy: true, pending: false });
  connected({ enabled: true, posting_pending: true });
  expect(await (await POST(syncRequest("sync_status"))).json()).toEqual({ busy: false, pending: true });
  connected({ enabled: true, last_synced_at: new Date().toISOString() });
  expect(await (await POST(syncRequest("sync_status"))).json()).toEqual({ busy: false, pending: false });
  connected({ enabled: true, last_error: "interrompu" });
  expect((await POST(syncRequest("sync_status"))).ok).toBe(false);
  expect(mocks.sync).not.toHaveBeenCalled();
});
it("recherche sur tout le journal admissible et ne renvoie que le montant réel et les champs publics", async () => {
  mocks.workspace.mockResolvedValue({role:"partner",organizationId:"org"});
  mocks.rpc.mockResolvedValue({data:{state:"ready",amount:9900,receipt:null,options:[{id:installment,amount_cents:9500,secret:"privé"}]},error:null});
  const res=await GET(new Request("https://app.test/api/integrations/qonto?manual=1&maintenancePeriod="+installment+"&transaction="+installment+"&q=Dupont"));
  expect(await res.json()).toMatchObject({amount:9900,options:[{id:installment,amount_cents:9500}]});
  expect(mocks.rpc).toHaveBeenCalledWith("manual_qonto_maintenance_settlement",{target_org:"org",target_period:installment,transaction_filter:installment,search_query:"Dupont",page_offset:0});
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("exige un accord sur l’écart et confirme exclusivement la transaction, l’échéance et les montants sélectionnés", async () => {
  mocks.workspace.mockResolvedValue({role:"partner",organizationId:"org"});
  const confirmation={planned:9900,amount:9500,settledAt:"2026-09-15T12:00:00Z",version:"2026-09-15T12:00:00Z",receipt:null,sourceJob:null,acceptDifference:true};
  const input={action:"settle_maintenance",periodId:installment,transactionId:installment,...confirmation};
  for (const patch of [{acceptDifference:false},{target_org:"other"},{amount:0}]) expect((await POST(request({...input,...patch}))).status).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({data:{state:"linked"},error:null});
  expect(await (await POST(request(input))).json()).toEqual({state:"linked"});
  expect(mocks.rpc).toHaveBeenCalledWith("manual_qonto_maintenance_settlement",{target_org:"org",target_period:installment,transaction_filter:installment,confirmation});
  mocks.rpc.mockResolvedValueOnce({error:{code:"PGRST202"}});
  expect((await POST(request(input))).status).toBe(503);
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("liste les crédits éligibles par pages avec la session de l’associé, sans divulguer de métadonnées", async () => {
  mocks.workspace.mockResolvedValue({role:"partner",organizationId:"org",user:{id:"member"}});
  mocks.rpc.mockResolvedValue({data:{state:"ready",amount:9900,receipt:null,options:Array.from({length:26},(_,i)=>({id:String(i),sensitive:"private"}))},error:null});
  const res=await GET(new Request("https://app.test/api/integrations/qonto?maintenancePeriod="+installment+"&page=1"));
  const out=await res.json(); expect(out.options).toHaveLength(25); expect(out.hasMore).toBe(true);
  expect(JSON.stringify(out)).not.toContain("private"); expect(res.headers.get("Cache-Control")).toContain("no-store");
  expect(mocks.rpc).toHaveBeenCalledWith("link_qonto_maintenance_payment",{target_org:"org",target_period:installment,page_offset:25});
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("n’accepte pas d’acteur ni d’entreprise imposés, transmet l’instantané, et ne masque pas un conflit", async () => {
  mocks.workspace.mockResolvedValue({role:"partner",organizationId:"org",user:{id:"member"}});
  const input={action:"link_maintenance",periodId:installment,transactionId:installment,expectedAmount:9900,
    expectedSettledAt:"2026-09-20T12:00:00+00:00",expectedVersion:"2026-09-21T12:00:00Z",sourceJobId:null,receiptId:null};
  for (const extra of [{actor_id:"another"},{target_org:"other"},{expectedAmount:9900.1}]) expect((await POST(request({...input,...extra}))).status).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({data:null,error:{code:"P0001",message:"Le mouvement bancaire a changé."}});
  expect((await POST(request(input))).status).toBe(409);
  mocks.rpc.mockResolvedValueOnce({data:{state:"linked"},error:null});
  expect(await (await POST(request(input))).json()).toEqual({state:"linked"});
  expect(mocks.rpc).toHaveBeenCalledWith("link_qonto_maintenance_payment",{target_org:"org",target_period:installment,target_transaction:installment,
    expected_amount:9900,expected_settled_at:input.expectedSettledAt,expected_version:input.expectedVersion,expected_source_job:null,expected_receipt:null});
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("ne laisse le navigateur choisir ni l’entreprise ni la décision bancaire", async () => {
  const input={action:"declare_service",transactionId:"10000000-0000-4000-8000-000000000001",title:"Nettoyage",expectedAmount:9900,
    expectedSettledAt:"2026-09-20T12:00:00+00:00",expectedVersion:"2026-09-21T12:00:00Z"};
  mocks.workspace.mockResolvedValue({role:"partner",organizationId:"org",user:{id:"member"}});
  mocks.admin.mockReturnValue({rpc:mocks.rpc});
  mocks.declare.mockResolvedValue({kind:"service",interventionId:"job"});
  expect((await POST(request({...input,organizationId:"other",decision:{action:"expense"}}))).status).toBe(400);
  expect(mocks.declare).not.toHaveBeenCalled();
  expect(await (await POST(request(input))).json()).toEqual({kind:"service",interventionId:"job"});
  expect(mocks.declare).toHaveBeenCalledWith({rpc:mocks.rpc},"org","member",input);
});
it("exige une session valide", async () => {
  mocks.workspace.mockRejectedValue(new Error("Authentification requise."));
  expect((await POST(request({ action: "sync" }))).status).toBe(401);
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("ne renvoie ni secret chiffré ni IBAN complet dans la réponse", async () => {
  mocks.workspace.mockResolvedValue({ role: "partner", organizationId: "org" });
  const query = { select: () => query, eq: vi.fn(() => query), maybeSingle: async () => ({ data: { credentials_encrypted: "NEVER-EXPOSE", accounts: [{ name: "Principal", iban: "FR001234567890" }], enabled: true }, error: null }) };
  mocks.admin.mockReturnValue({ from: () => query });
  mocks.context.mockResolvedValue([]);
  const response = await GET(new Request("https://app.test/api/integrations/qonto"));
  expect(response.status).toBe(200);
  expect(query.eq).toHaveBeenCalledWith("organization_id", "org");
  const content = await response.text();
  expect(content).not.toContain("NEVER-EXPOSE");
  expect(content).not.toContain("FR001234567890");
  expect(content).toContain('"last4":"7890"');
  expect(response.headers.get("Cache-Control")).toContain("no-store");
});
it.each(["reconcile","reconcile_group","settings"])("refuse la commande manuelle obsolète %s avant toute écriture", async (action) => {
  mocks.workspace.mockResolvedValue({ role: "partner", organizationId: "org" });
  expect((await POST(request({ action, enabled: true, autoIntake: false }))).status).toBe(400);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.admin).not.toHaveBeenCalled();
});
it("sépare le résultat d’une période des lignes du journal", async () => {
  mocks.workspace.mockResolvedValue({ role: "partner", organizationId: "org" });
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { enabled: true }, error: null }) };
  mocks.admin.mockReturnValue({ from: () => query });
  mocks.context.mockResolvedValue([]);
  for (const period of ["2026", "2026-09"]) {
    const res = await GET(new Request("https://app.test/api/integrations/qonto?period=" + period));
    expect(await res.json()).toMatchObject({ summary: { result: 0 } });
    expect(mocks.context).toHaveBeenCalledWith(expect.anything(), "org", period);
  }
  expect((await GET(new Request("https://app.test/api/integrations/qonto?period=2026-13"))).status).toBe(400);
});
