import type { SupabaseClient, User } from "@supabase/supabase-js";
import { readAllPages } from "./pagination";
import { withExpenseForecastExclusions } from "@/lib/domain/expense-forecast-exclusions";
import type {
  Activity,
  AppData,
  AppSettings,
  Asset,
  Client,
  DocumentLine,
  Expense,
  Intervention,
  Invoice,
  Lead,
  MaintenanceBillingPeriod,
  MaintenanceContract,
  MemberRole,
  Message,
  MonthlyObjective,
  Payment,
  PlanningEvent,
  Quote,
  Review,
  Service,
  TeamMember,
  Vehicle,
} from "@/lib/domain/types";

type Row = Record<string, unknown>;

export interface WorkspaceIdentity {
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  locationId: string;
  locationName: string;
  locationCity: string;
  role: MemberRole;
  organizations: Array<{ id: string; name: string; role: MemberRole }>;
  canManageTeam: boolean;
  canManageBusiness: boolean;
}

export interface TeamInvitation {
  id: string;
  memberId?: string;
  firstName: string;
  lastName: string;
  email: string;
  role: Exclude<MemberRole, "admin">;
  weeklyCapacityMinutes: number;
  expiresAt: string;
  acceptedAt?: string;
  revokedAt?: string;
  createdAt: string;
}

export interface BootstrapPayload {
  workspace: WorkspaceIdentity;
  data: AppData;
  invitations: TeamInvitation[];
}

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(isRow) : [];
const one = (value: unknown): Row => isRow(value) ? value : (Array.isArray(value) && isRow(value[0]) ? value[0] : {});
const text = (row: Row, key: string, fallback = "") => typeof row[key] === "string" ? row[key] as string : fallback;
const optionalText = (row: Row, key: string) => text(row, key) || undefined;
const number = (row: Row, key: string, fallback = 0) => {
  const value = row[key];
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
};
const bool = (row: Row, key: string, fallback = false) => typeof row[key] === "boolean" ? row[key] as boolean : fallback;
const nullableNumber = (row: Row, key: string) => row[key] == null ? undefined : number(row, key);
const iso = (value: string) => value ? new Date(value).toISOString() : new Date().toISOString();

function settingNumber(settings: Map<string, unknown>, key: string, fallback: number) {
  const value = settings.get(key);
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function documentLines(value: unknown): DocumentLine[] {
  return rows(value).map((row) => ({
    id: text(row, "id"),
    designation: text(row, "designation"),
    description: optionalText(row, "description"),
    quantity: number(row, "quantity", 1),
    unitPrice: number(row, "unit_price_cents"),
    discount: number(row, "discount_cents"),
    netAmount: number(row, "net_amount_cents"),
    vatRateBasisPoints: number(row, "vat_rate_basis_points"),
    serviceId: optionalText(row, "service_id"),
    vehicleId: optionalText(row, "vehicle_id"),
  }));
}

const activityKinds = new Set<Activity["kind"]>([
  "lead_created", "quote_imported", "invoice_imported", "payment_added", "intervention_moved", "comment_added", "objective_updated",
]);

export async function loadSupabaseAppData(supabase: SupabaseClient, user: User, options: { allRows?: boolean } = {}): Promise<BootstrapPayload> {
  const profileResult = await supabase.from("profiles").select("id,first_name,last_name,email,current_organization_id").eq("id", user.id).single();
  if (profileResult.error) throw profileResult.error;
  const currentProfile = one(profileResult.data);

  const membershipResult = await supabase
    .from("organization_members")
    .select("organization_id,location_id,role,organizations(id,name,slug),locations(id,name,city)")
    .eq("profile_id", user.id)
    .eq("active", true)
    .order("created_at");
  if (membershipResult.error) throw membershipResult.error;
  const memberships = rows(membershipResult.data);
  if (memberships.length === 0) throw new Error("Aucun espace de travail n’est associé à ce compte.");

  const preferredOrganizationId = text(currentProfile, "current_organization_id");
  const membership = memberships.find((item) => text(item, "organization_id") === preferredOrganizationId) ?? memberships[0] ?? {};
  const organization = one(membership.organizations);
  const location = one(membership.locations);
  const organizationId = text(membership, "organization_id");
  const locationId = text(membership, "location_id");

  // A truncated related table can hide a customer, a maintenance payment or a planning entry.
  const paymentsQuery = supabase.from("payments").select("*,bank_link:bank_transactions!bank_transactions_payment_id_fkey(id),bank_group:bank_reconciliation_groups!bank_reconciliation_groups_payment_id_fkey(id)").eq("organization_id", organizationId).order("paid_at", { ascending: false });
  const expensesQuery = supabase.from("expenses").select("*,expense_settlements(*)").eq("organization_id", organizationId).is("archived_at", null).order("expense_date", { ascending: false });
  const clientsQuery = supabase.from("clients").select("*,lead_sources(name)").eq("organization_id", organizationId).order("created_at", { ascending: false });
  const invoicesQuery = supabase.from("invoices").select("*,invoice_items(*)").eq("organization_id", organizationId).is("archived_at", null).order("issued_at", { ascending: false });
  const jobsQuery = supabase.from("interventions").select("*,intervention_items(*),intervention_workers(*),intervention_checklist_items(*)").eq("organization_id", organizationId).is("archived_at", null).order("start_at");
  const activityQuery = supabase.from("activity_logs").select("*").eq("organization_id", organizationId).order("occurred_at", { ascending: false }).limit(options.allRows ? 1000 : 100);
  const messagesQuery = supabase.from("messages").select("*,conversations(kind,entity_type,entity_id,conversation_members(profile_id,last_read_at))").eq("organization_id", organizationId).is("deleted_at", null).order("created_at");
  const results = await Promise.all([
    supabase.from("organization_members").select("id,organization_id,profile_id,provisional_first_name,provisional_last_name,provisional_email,role,location_id,active,weekly_capacity_minutes,color,created_at,updated_at,profiles(id,first_name,last_name,email,phone,created_at,updated_at)").eq("organization_id", organizationId),
    supabase.from("lead_sources").select("id,name,display_order").eq("organization_id", organizationId).eq("active", true).order("display_order"),
    supabase.from("vehicle_formats").select("id,name,display_order").eq("organization_id", organizationId).eq("active", true).order("display_order"),
    // Les contacts archivés restent chargés uniquement pour conserver leur nom dans
    // les anciennes prestations, factures et devis. Les écrans de saisie les filtrent.
    clientsQuery,
    supabase.from("vehicles").select("*,vehicle_formats(name)").eq("organization_id", organizationId).is("archived_at", null).order("created_at", { ascending: false }),
    supabase.from("leads").select("*,lead_sources(name)").eq("organization_id", organizationId).is("archived_at", null).order("requested_at", { ascending: false }),
    supabase.from("services").select("*,service_categories(name),service_prices(amount_cents,maximum_amount_cents,pricing_label,minimum_vehicle_count,maximum_vehicle_count,vehicle_formats(name)),service_aliases(alias)").eq("organization_id", organizationId).is("archived_at", null).order("display_order"),
    supabase.from("quotes").select("*,quote_items(*)").eq("organization_id", organizationId).is("archived_at", null).order("issued_at", { ascending: false }),
    invoicesQuery,
    paymentsQuery,
    jobsQuery,
    supabase.from("planning_events").select("*").eq("organization_id", organizationId).is("archived_at", null).order("starts_at"),
    // Les contrats archivés restent chargés pour rattacher leurs encaissements
    // historiques au bon client, sans les réafficher dans la gestion courante.
    supabase.from("maintenance_contracts").select("*").eq("organization_id", organizationId).order("first_visit_on"),
    supabase.from("maintenance_billing_periods").select("*").eq("organization_id", organizationId).order("due_on"),
    expensesQuery,
    supabase.from("assets").select("*").eq("organization_id", organizationId).is("archived_at", null).order("created_at", { ascending: false }),
    supabase.from("monthly_objectives").select("*").eq("organization_id", organizationId).order("month"),
    supabase.from("reviews").select("*").eq("organization_id", organizationId).order("created_at", { ascending: false }),
    activityQuery,
    messagesQuery,
    supabase.from("app_settings").select("key,value,location_id").eq("organization_id", organizationId),
    supabase.from("organization_invitations").select("id,pending_member_id,invited_first_name,invited_last_name,email,role,weekly_capacity_minutes,expires_at,accepted_at,revoked_at,created_at").eq("organization_id", organizationId).order("created_at", { ascending: false }),
  ].map(async (query) => {
    // Seul le flux d’activité est explicitement limité aux dernières actions.
    // La boîte de réception utilise ces messages pour ses fils et ses non-lus.
    if (!options.allRows && query === activityQuery) return query;
    // Taille inférieure au plafond Supabase standard et tri stable pour ne pas
    // tronquer l’export aux 1 000 premiers clients, paiements ou prestations.
    const paginatedQuery = query.order("id");
    const allRows = await readAllPages(async (from, to) => {
      const result = await paginatedQuery.range(from, to);
      return { data: rows(result.data), error: result.error };
    });
    return { data: allRows, error: null };
  }));
  const firstError = results.find((result) => result.error)?.error;
  if (firstError) throw firstError;
  const [memberRows = [], sourceRows = [], formatRows = [], clientRows = [], vehicleRows = [], leadRows = [], serviceRows = [], quoteRows = [], invoiceRows = [], paymentRows = [], interventionRows = [], planningEventRows = [], maintenanceContractRows = [], maintenanceBillingRows = [], expenseRows = [], assetRows = [], objectiveRows = [], reviewRows = [], activityRows = [], messageRows = [], settingRows = [], invitationRows = []] = results.map((result) => rows(result.data));

  const base = (row: Row) => ({
    id: text(row, "id"),
    organizationId: text(row, "organization_id", organizationId),
    locationId: text(row, "location_id", locationId),
    createdAt: iso(text(row, "created_at")),
    updatedAt: iso(text(row, "updated_at", text(row, "created_at"))),
    legacyId: optionalText(row, "legacy_id"),
    legacyRow: nullableNumber(row, "legacy_row"),
  });

  const team: TeamMember[] = memberRows.map((row) => {
    const profile = one(row.profiles);
    const profileId = optionalText(row, "profile_id");
    const firstName = profileId ? text(profile, "first_name", text(row, "provisional_first_name", "Membre")) : text(row, "provisional_first_name", "Membre");
    const lastName = profileId ? text(profile, "last_name", text(row, "provisional_last_name")) : text(row, "provisional_last_name");
    return {
      ...base({ ...row, id: profileId || text(row, "id"), created_at: profile.created_at ?? row.created_at, updated_at: profile.updated_at ?? row.updated_at }),
      profileId,
      firstName,
      lastName,
      initials: `${firstName[0] ?? ""}${lastName[0] ?? ""}`.toUpperCase(),
      email: profileId ? text(profile, "email", text(row, "provisional_email")) : text(row, "provisional_email"),
      phone: text(profile, "phone"),
      role: text(row, "role", "employee") as MemberRole,
      color: text(row, "color", "#f9734f"),
      active: bool(row, "active", true),
      weeklyCapacityMinutes: number(row, "weekly_capacity_minutes", 2100),
    };
  });
  const clients: Client[] = clientRows.map((row) => ({
    ...base(row), kind: text(row, "kind", "individual") as Client["kind"], company: optionalText(row, "company"), firstName: text(row, "first_name"), lastName: text(row, "last_name"),
    email: text(row, "email"), phone: text(row, "phone"), address: text(row, "address"), postalCode: text(row, "postal_code"), city: text(row, "city"), siret: optionalText(row, "siret"), vatNumber: optionalText(row, "vat_number"),
    source: text(one(row.lead_sources), "name", "Non renseignée"), ownerId: text(row, "owner_id", user.id), notes: text(row, "notes"), nextAction: optionalText(row, "next_action"), archivedAt: optionalText(row, "archived_at"),
  }));
  const vehicles: Vehicle[] = vehicleRows.map((row) => ({
    ...base(row), clientId: text(row, "client_id"), make: text(row, "make"), model: text(row, "model"), registration: text(row, "registration"), format: text(one(row.vehicle_formats), "name", "Autre"),
    year: nullableNumber(row, "year"), color: optionalText(row, "color"), mileage: nullableNumber(row, "mileage"), initialCondition: optionalText(row, "initial_condition"), notes: optionalText(row, "notes"),
  }));
  const leads: Lead[] = leadRows.map((row) => ({
    ...base(row), clientId: optionalText(row, "client_id"), prospectName: text(row, "prospect_name"), company: optionalText(row, "company"), phone: text(row, "phone"), email: text(row, "email"),
    vehicleLabel: text(row, "vehicle_label"), serviceLabel: text(row, "service_label"), estimatedAmount: number(row, "estimated_amount_cents"), source: text(one(row.lead_sources), "name", "Non renseignée"),
    stage: text(row, "stage", "received") as Lead["stage"], ownerId: text(row, "owner_id", user.id), requestedAt: iso(text(row, "requested_at")), nextAction: text(row, "next_action", "Qualifier la demande"),
    nextActionAt: optionalText(row, "next_action_at"), lostReason: optionalText(row, "lost_reason"), notes: optionalText(row, "notes"),
  }));
  const services: Service[] = serviceRows.map((row) => ({
    ...base(row), kind: text(row, "kind", "formula") as Service["kind"], pricingMode: text(row, "pricing_mode", "vehicle_format") as Service["pricingMode"], category: text(one(row.service_categories), "name", "Sans catégorie"), name: text(row, "name"),
    clientDescription: text(row, "client_description"), internalDescription: text(row, "internal_description"), prices: rows(row.service_prices).map((price) => {
      const vehicleFormat = optionalText(one(price.vehicle_formats), "name");
      return {
        label: text(price, "pricing_label", vehicleFormat ?? "Tous formats"),
        vehicleFormat,
        minimumVehicleCount: nullableNumber(price, "minimum_vehicle_count") ?? undefined,
        maximumVehicleCount: nullableNumber(price, "maximum_vehicle_count") ?? undefined,
        amount: number(price, "amount_cents"),
        maximumAmount: number(price, "maximum_amount_cents", number(price, "amount_cents")),
      };
    }).sort((left, right) => (left.minimumVehicleCount ?? 0) - (right.minimumVehicleCount ?? 0)),
    targetDurationMinutes: number(row, "target_duration_minutes"), targetProductCost: number(row, "target_product_cost_cents"), targetTravelCost: number(row, "target_travel_cost_cents"), targetHourlyMargin: number(row, "target_hourly_margin_cents"),
    vatRateBasisPoints: number(row, "vat_rate_basis_points", 2000), active: bool(row, "active", true), archivedAt: optionalText(row, "archived_at"), displayOrder: number(row, "display_order"), aliases: rows(row.service_aliases).map((alias) => text(alias, "alias")), recommendedWorkers: number(row, "recommended_workers", 1), photosRequired: bool(row, "photos_required"),
  }));
  const quotes: Quote[] = quoteRows.map((row) => ({
    ...base(row), number: text(row, "number"), clientId: text(row, "client_id"), status: text(row, "status", "imported") as Quote["status"], issuedAt: text(row, "issued_at", text(row, "created_at")), validUntil: optionalText(row, "valid_until"),
    totalExcludingTax: number(row, "total_excluding_tax_cents"), totalTax: number(row, "total_tax_cents"), totalIncludingTax: number(row, "total_including_tax_cents"), lines: documentLines(row.quote_items), paymentTerms: optionalText(row, "payment_terms"), acceptedAt: optionalText(row, "accepted_at"), nextFollowUpAt: optionalText(row, "next_follow_up_at"),
  }));
  const invoices: Invoice[] = invoiceRows.map((row) => ({
    ...base(row), number: text(row, "number"), clientId: text(row, "client_id"), quoteId: optionalText(row, "quote_id"), status: text(row, "status", "imported") as Invoice["status"], paymentStatus: text(row, "payment_status", "unpaid") as Invoice["paymentStatus"],
    issuedAt: text(row, "issued_at", text(row, "created_at")), dueAt: optionalText(row, "due_at"), totalExcludingTax: number(row, "total_excluding_tax_cents"), totalTax: number(row, "total_tax_cents"), totalIncludingTax: number(row, "total_including_tax_cents"), lines: documentLines(row.invoice_items), expectedPaymentMethod: optionalText(row, "expected_payment_method"),
  }));
  const payments: Payment[] = paymentRows.map((row) => ({ ...base(row), bankLinked: Boolean(one(row.bank_link).id || one(row.bank_group).id), invoiceId: optionalText(row, "invoice_id"), interventionId: optionalText(row, "intervention_id"), maintenanceContractId: optionalText(row, "maintenance_contract_id"), maintenanceBillingPeriodId: optionalText(row, "maintenance_billing_period_id"), amount: number(row, "amount_cents"), paidAt: iso(text(row, "paid_at")), method: text(row, "method"), reference: optionalText(row, "reference"), notes: optionalText(row, "notes") }));
  const interventions: Intervention[] = interventionRows.map((row) => ({
    ...base(row), clientId: text(row, "client_id"), vehicleId: optionalText(row, "vehicle_id"), vehicleFormat: optionalText(row, "vehicle_format"), quoteId: optionalText(row, "quote_id"), invoiceId: optionalText(row, "invoice_id"), maintenanceContractId: optionalText(row, "maintenance_contract_id"), maintenancePeriod: optionalText(row, "maintenance_period"), status: text(row, "status", "to_schedule") as Intervention["status"], title: text(row, "title"), startAt: optionalText(row, "start_at"), endAt: optionalText(row, "end_at"), plannedDurationMinutes: number(row, "planned_duration_minutes"), actualDurationMinutes: nullableNumber(row, "actual_duration_minutes"), preparationMinutes: number(row, "preparation_minutes"), cleanupMinutes: number(row, "cleanup_minutes"),
    workers: rows(row.intervention_workers).map((worker) => ({ memberId: text(worker, "profile_id", text(worker, "pending_member_id")), plannedMinutes: number(worker, "planned_minutes"), actualMinutes: nullableNumber(worker, "actual_minutes") })),
    nextChecklistItem: rows(row.intervention_checklist_items)
      .filter((item) => !bool(item, "completed"))
      .sort((a, b) => number(a, "display_order") - number(b, "display_order") || text(a, "id").localeCompare(text(b, "id")))
      .map((item) => ({ id: text(item, "id"), label: text(item, "label") }))[0],
    items: rows(row.intervention_items).map((item) => ({ id: text(item, "id"), serviceId: optionalText(item, "service_id"), label: text(item, "label"), revenueAllocated: number(item, "revenue_allocated_cents"), quantity: number(item, "quantity", 1) })),
    productCost: number(row, "product_cost_cents"), travelCost: number(row, "travel_cost_cents"), otherDirectCosts: number(row, "other_direct_costs_cents"), address: text(row, "address"), checklistDone: rows(row.intervention_checklist_items).filter((item) => bool(item, "completed")).length, checklistTotal: rows(row.intervention_checklist_items).length, depositAmount: number(row, "deposit_amount_cents"), notes: optionalText(row, "notes"),
  }));
  const planningEvents: PlanningEvent[] = planningEventRows.map((row) => ({
    ...base(row),
    kind: text(row, "kind", "meeting") as PlanningEvent["kind"],
    title: text(row, "title", "Événement"),
    startAt: iso(text(row, "starts_at")),
    endAt: iso(text(row, "ends_at")),
    allDay: bool(row, "all_day"),
    memberIds: Array.isArray(row.member_ids) ? row.member_ids.filter((memberId): memberId is string => typeof memberId === "string") : [],
    location: optionalText(row, "location_label"),
    notes: optionalText(row, "notes"),
    color: optionalText(row, "color"),
  }));
  const maintenanceContracts: MaintenanceContract[] = maintenanceContractRows.map((row) => ({
    ...base(row),
    archivedAt: optionalText(row, "archived_at"),
    clientId: text(row, "client_id"),
    serviceId: optionalText(row, "service_id"),
    title: text(row, "title"),
    status: text(row, "status", "active") as MaintenanceContract["status"],
    billingFrequency: text(row, "billing_frequency", "monthly") as MaintenanceContract["billingFrequency"],
    billingAmount: number(row, "billing_amount_cents"),
    termMonths: nullableNumber(row, "term_months") as MaintenanceContract["termMonths"],
    renewalReminderDays: number(row, "renewal_reminder_days", 30),
    vehicleCount: number(row, "vehicle_count", 1),
    firstVisitOn: text(row, "first_visit_on"),
    visitDay: number(row, "visit_day", 1),
    preferredStartTime: text(row, "preferred_start_time", "09:00").slice(0, 5),
    plannedDurationMinutes: number(row, "planned_duration_minutes", 60),
    assignedMemberIds: Array.isArray(row.assigned_member_ids) ? row.assigned_member_ids.filter((id): id is string => typeof id === "string") : [],
    address: text(row, "address"),
    notes: text(row, "notes"),
    endsOn: optionalText(row, "ends_on"),
    generatedThrough: optionalText(row, "generated_through"),
  }));
  const maintenanceBillingPeriods: MaintenanceBillingPeriod[] = maintenanceBillingRows.map((row) => ({
    ...base(row),
    contractId: text(row, "contract_id"),
    periodStart: text(row, "period_start"),
    dueOn: text(row, "due_on"),
    amount: number(row, "amount_cents"),
    plannedAmount: nullableNumber(row, "qonto_planned_amount_cents"),
    status: text(row, "status", "due") as MaintenanceBillingPeriod["status"],
    paidAt: optionalText(row, "paid_at"),
    paymentMethod: optionalText(row, "payment_method"),
  }));
  const expenses = withExpenseForecastExclusions(expenseRows.map((row): Expense => ({
    qontoRecurrence: row.qonto_recurrence === "estimated" || row.qonto_recurrence === "confirmed" || row.qonto_recurrence === "expired" ? row.qonto_recurrence : undefined,
    ...base(row), settlements: rows(row.expense_settlements).map((entry) => ({ id: text(entry, "id"), month: text(entry, "period_month").slice(0, 7), amount: number(entry, "amount_cents"), paidAt: new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(new Date(text(entry, "paid_at"))), bankTransactionId: text(entry, "bank_transaction_id"), ...(number(entry, "split_leg") ? { splitLeg: number(entry, "split_leg"), cashDelta: number(entry, "cash_delta_cents") } : {}) })), date: text(row, "expense_date"), endsAt: optionalText(row, "ends_on"), seriesId: optionalText(row, "series_id"), replacesExpenseId: optionalText(row, "replaces_expense_id"), family: text(row, "family", "variable") as Expense["family"], category: text(row, "category"), supplier: text(row, "supplier"), description: text(row, "description"), amountIncludingTax: number(row, "amount_including_tax_cents"), amountExcludingTax: number(row, "amount_excluding_tax_cents"), vatAmount: number(row, "vat_amount_cents"), vatRecoverable: bool(row, "vat_recoverable"), recurrence: text(row, "recurrence", "one_off") as Expense["recurrence"], allocatedMonth: text(row, "allocated_month").slice(0, 7), paid: bool(row, "paid"), paidAt: optionalText(row, "paid_at"), paymentMethod: optionalText(row, "payment_method"),
  })), settingRows);
  const assets: Asset[] = assetRows.map((row) => ({ ...base(row), name: text(row, "name"), category: text(row, "category"), status: text(row, "status", "to_buy") as Asset["status"], priority: text(row, "priority", "medium") as Asset["priority"], priceIncludingTax: number(row, "price_including_tax_cents"), expectedTimeGainMinutes: number(row, "expected_time_gain_minutes"), expectedMonthlyRevenue: number(row, "monthly_revenue_required_cents"), supplier: optionalText(row, "supplier"), commissionedAt: optionalText(row, "commissioned_on") }));
  const objectives: MonthlyObjective[] = objectiveRows.map((row) => ({ ...base(row), month: text(row, "month").slice(0, 7), revenueTarget: number(row, "revenue_target_cents"), interventionTarget: number(row, "intervention_target"), averageBasketTarget: number(row, "average_basket_target_cents"), hourlyMarginTarget: number(row, "hourly_margin_target_cents"), reviewTarget: number(row, "review_target"), note: optionalText(row, "note") }));
  const reviews: Review[] = reviewRows.map((row) => ({ ...base(row), clientId: text(row, "client_id"), interventionId: text(row, "intervention_id"), requestedAt: optionalText(row, "requested_at"), receivedAt: optionalText(row, "received_at"), rating: nullableNumber(row, "rating"), comment: optionalText(row, "comment"), url: optionalText(row, "url"), contentAuthorized: bool(row, "content_authorized") }));
  const activities: Activity[] = activityRows.map((row) => {
    const candidate = text(row, "kind") as Activity["kind"];
    return { ...base(row), kind: activityKinds.has(candidate) ? candidate : "comment_added", title: text(row, "title"), description: text(row, "description"), actorId: text(row, "actor_id", user.id), occurredAt: iso(text(row, "occurred_at")), entityType: optionalText(row, "entity_type"), entityId: optionalText(row, "entity_id") };
  });
  const messages: Message[] = messageRows.map((row) => {
    const conversation = one(row.conversations);
    const createdAt = iso(text(row, "created_at"));
    const readBy = rows(conversation.conversation_members)
      .filter((member) => text(member, "last_read_at") && new Date(text(member, "last_read_at")) >= new Date(createdAt))
      .map((member) => text(member, "profile_id"));
    return { ...base(row), channel: text(conversation, "kind", "general") as Message["channel"], entityType: optionalText(conversation, "entity_type") as Message["entityType"], entityId: optionalText(conversation, "entity_id"), authorId: text(row, "author_id"), body: text(row, "body"), sentAt: createdAt, editedAt: optionalText(row, "edited_at"), deletedAt: optionalText(row, "deleted_at"), readBy };
  });

  const settingsMap = new Map(settingRows.map((row) => [text(row, "key"), row.value]));
  const settings: AppSettings = {
    organizationName: text(organization, "name", "Mon entreprise"), locationName: text(location, "name", "Établissement principal"), locationCity: text(location, "city"),
    pilotYear: settingNumber(settingsMap, "pilot_year", new Date().getFullYear()), initialCash: settingNumber(settingsMap, "initial_cash_cents", 0), standardVatBasisPoints: settingNumber(settingsMap, "standard_vat_basis_points", 2000),
    dailyAvailableMinutes: settingNumber(settingsMap, "daily_available_minutes", 420), hourlyMarginTarget: settingNumber(settingsMap, "hourly_margin_target_cents", 6000), averageBasketTarget: settingNumber(settingsMap, "average_basket_target_cents", 30000),
    monthlyReviewTarget: settingNumber(settingsMap, "monthly_review_target", 8), googleRatingTarget: settingNumber(settingsMap, "google_rating_target", 4.8), reviewRateTargetBasisPoints: settingNumber(settingsMap, "review_rate_target_basis_points", 5000), cashSafetyBuffer: settingNumber(settingsMap, "cash_safety_buffer_cents", 300000),
    leadSources: sourceRows.map((row) => text(row, "name")), vehicleFormats: formatRows.map((row) => text(row, "name")),
  };
  const workspace: WorkspaceIdentity = {
    userId: user.id, email: user.email ?? text(currentProfile, "email"), firstName: text(currentProfile, "first_name", "Utilisateur"), lastName: text(currentProfile, "last_name"),
    organizationId, organizationName: text(organization, "name", "Mon entreprise"), organizationSlug: text(organization, "slug"), locationId, locationName: text(location, "name", "Établissement principal"), locationCity: text(location, "city"), role: text(membership, "role", "employee") as MemberRole,
    organizations: memberships.map((item) => ({ id: text(item, "organization_id"), name: text(one(item.organizations), "name", "Entreprise"), role: text(item, "role", "employee") as MemberRole })),
    canManageTeam: ["admin", "partner"].includes(text(membership, "role")),
    canManageBusiness: ["admin", "partner"].includes(text(membership, "role")),
  };
  const invitations: TeamInvitation[] = invitationRows.map((row) => ({
    id: text(row, "id"),
    memberId: optionalText(row, "pending_member_id"),
    firstName: text(row, "invited_first_name"),
    lastName: text(row, "invited_last_name"),
    email: text(row, "email"),
    role: text(row, "role", "employee") as TeamInvitation["role"],
    weeklyCapacityMinutes: number(row, "weekly_capacity_minutes", 2100),
    expiresAt: iso(text(row, "expires_at")),
    acceptedAt: optionalText(row, "accepted_at"),
    revokedAt: optionalText(row, "revoked_at"),
    createdAt: iso(text(row, "created_at")),
  }));
  return { workspace, invitations, data: { team, clients, vehicles, leads, services, quotes, invoices, payments, interventions, planningEvents, maintenanceContracts, maintenanceBillingPeriods, expenses, assets, objectives, reviews, activities, messages, settings } };
}
