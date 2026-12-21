import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canManageBusiness, requireAuthenticatedWorkspace } from "@/lib/supabase/workspace";
import { normalizePhone, normalizeText } from "@/lib/utils";

const interventionStatuses = ["to_schedule", "scheduled", "confirmed", "in_progress", "completed", "cancelled"] as const;
const serviceKinds = ["formula", "option", "subscription", "pack"] as const;
const servicePricingModes = ["vehicle_format", "vehicle_count", "custom"] as const;
const serviceMutationFields = {
  name: z.string().trim().min(2),
  kind: z.enum(serviceKinds),
  category: z.string().trim().min(2),
  pricingMode: z.enum(servicePricingModes),
  prices: z.array(z.object({
    label: z.string().trim().min(1).max(100),
    vehicleFormat: z.string().trim().min(1).max(80).optional(),
    minimumVehicleCount: z.number().int().min(1).optional(),
    maximumVehicleCount: z.number().int().min(1).optional(),
    amount: z.number().int().min(0),
    maximumAmount: z.number().int().min(0),
  }).refine((price) => price.maximumAmount >= price.amount, "La borne haute doit être supérieure ou égale à la borne basse.")
    .refine((price) => price.maximumVehicleCount === undefined || (price.minimumVehicleCount !== undefined && price.maximumVehicleCount >= price.minimumVehicleCount), "La tranche de véhicules est invalide."))
    .min(1).max(30)
    .refine((prices) => new Set(prices.map((price) => normalizeText(price.label))).size === prices.length, "Chaque règle tarifaire doit avoir un libellé unique."),
  targetDurationMinutes: z.number().int().positive(),
  targetProductCost: z.number().int().min(0),
};
const expenseMutationFields = {
  expenseId: z.uuid(),
  date: z.iso.date(),
  recurrence: z.enum(["one_off", "monthly", "annual"]),
  family: z.enum(["fixed", "variable", "investment", "personal"]),
  category: z.string().trim().min(2).max(120),
  supplier: z.string().trim().max(160),
  description: z.string().trim().min(2).max(500),
  amountIncludingTax: z.number().int().positive(),
  vatRateBasisPoints: z.number().int().min(0).max(10_000),
  paid: z.boolean(),
  paymentMethod: z.string().trim().min(1).max(80).nullish(),
  paidOn: z.iso.date().optional(),
};
const clientMutationFields = {
  clientId: z.uuid(),
  kind: z.enum(["individual", "business"]),
  company: z.string().trim().max(160).optional(),
  firstName: z.string().trim().max(120),
  lastName: z.string().trim().max(120),
  email: z.email().or(z.literal("")),
  phone: z.string().trim().max(40),
  address: z.string().trim().max(300),
  postalCode: z.string().trim().max(20),
  city: z.string().trim().max(120),
  source: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(3000),
  vehicles: z.array(z.object({
    id: z.uuid().optional(),
    make: z.string().trim().min(1).max(100),
    model: z.string().trim().max(100),
    registration: z.string().trim().max(30),
    format: z.string().trim().min(1).max(80),
  })).max(20),
};
const planningEventMutationFields = {
  kind: z.enum(["meeting", "unavailability", "absence", "personal"]),
  title: z.string().trim().min(2).max(160),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  allDay: z.boolean(),
  memberIds: z.array(z.uuid()).min(1).max(12).refine((memberIds) => new Set(memberIds).size === memberIds.length),
  location: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(3000).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
};

const henrriLineSchema = z.object({
  designation: z.string(),
  description: z.string().optional(),
  quantity: z.number(),
  unitPrice: z.number(),
  discount: z.number(),
  netAmount: z.number(),
  vatRateBasisPoints: z.number(),
}).passthrough();

const mutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("removeClient"), clientId: z.uuid() }),
  z.object({ action: z.literal("updateClient"), ...clientMutationFields }),
  z.object({ action: z.literal("updateExpense"), ...expenseMutationFields }),
  z.object({ action: z.literal("reviseExpense"), ...expenseMutationFields }),
  z.object({ action: z.literal("removeExpense"), expenseId: z.uuid() }),
  z.object({ action: z.literal("rescheduleIntervention"), interventionId: z.uuid(), startAt: z.iso.datetime(), endAt: z.iso.datetime() }),
  z.object({ action: z.literal("addPlanningEvent"), eventId: z.uuid(), ...planningEventMutationFields }),
  z.object({ action: z.literal("updatePlanningEvent"), eventId: z.uuid(), ...planningEventMutationFields }),
  z.object({ action: z.literal("removePlanningEvent"), eventId: z.uuid() }),
  z.object({ action: z.literal("removeIntervention"), interventionId: z.uuid() }),
  z.object({ action: z.literal("setInterventionStatus"), interventionId: z.uuid(), status: z.enum(interventionStatuses), expectedStatus: z.enum(interventionStatuses).optional() }),
  z.object({
    action: z.literal("updateIntervention"), interventionId: z.uuid(), clientId: z.uuid(), vehicleId: z.uuid().optional(), vehicleFormat: z.enum(["Citadine", "Berline", "SUV", "Monospace", "4x4", "Fourgon", "Autre"]).optional(), title: z.string().trim().min(2).max(160), status: z.enum(interventionStatuses), startAt: z.iso.datetime().nullable().optional(), plannedDurationMinutes: z.number().int().min(15).max(1440), address: z.string().trim().max(300), notes: z.string().trim().max(3000).nullable().optional(),
    workers: z.array(z.object({ memberId: z.uuid(), plannedMinutes: z.number().int().min(0).max(1440) })).min(1).max(12).refine((workers) => new Set(workers.map((worker) => worker.memberId)).size === workers.length),
    items: z.array(z.object({ id: z.uuid().optional(), serviceId: z.uuid().nullable().optional(), label: z.string().trim().min(2).max(200), quantity: z.number().positive().max(100), revenueAllocated: z.number().int().min(0) })).min(1).max(30),
  }),
  z.object({ action: z.literal("completeIntervention"), interventionId: z.uuid(), expectedStatus: z.literal("in_progress").optional(), actualDurationMinutes: z.number().int().min(0), productCost: z.number().int().min(0), travelCost: z.number().int().min(0), otherDirectCosts: z.number().int().min(0), workerMinutes: z.record(z.string(), z.number().int().min(0)) }),
  z.object({ action: z.literal("incrementChecklist"), interventionId: z.uuid(), expectedItemId: z.uuid().optional() }),
  z.object({ action: z.literal("addService"), serviceId: z.uuid().optional(), ...serviceMutationFields }),
  z.object({ action: z.literal("updateService"), serviceId: z.uuid(), ...serviceMutationFields }),
  z.object({ action: z.literal("duplicateService"), serviceId: z.uuid(), copyId: z.uuid().optional() }),
  z.object({ action: z.literal("archiveService"), serviceId: z.uuid() }),
  z.object({ action: z.literal("reorderService"), serviceId: z.uuid(), direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.object({ action: z.literal("updateObjective"), month: z.string().regex(/^\d{4}-\d{2}$/), revenueTarget: z.number().int().min(0) }),
  z.object({ action: z.literal("updateAnnualObjectives"), year: z.number().int().min(2000).max(2100), revenueTargets: z.array(z.number().int().min(0).max(100_000_000_000)).length(12) }),
  z.object({ action: z.literal("mergeClients"), primaryId: z.uuid(), duplicateId: z.uuid() }),
  z.object({ action: z.literal("addPayment"), paymentId: z.uuid().optional(), invoiceId: z.uuid(), amount: z.number().int().positive(), method: z.string().trim().min(2).max(80), paidAt: z.iso.datetime() }),
  z.object({ action: z.literal("addInterventionPayment"), paymentId: z.uuid().optional(), interventionId: z.uuid(), amount: z.number().int().positive(), method: z.string().trim().min(2).max(80), paidAt: z.iso.datetime() }),
  z.object({ action: z.literal("updatePayment"), paymentId: z.uuid(), amount: z.number().int().positive(), method: z.string().trim().min(2).max(80), paidAt: z.iso.datetime() }),
  z.object({ action: z.literal("removePayment"), paymentId: z.uuid() }),
  z.object({ action: z.literal("linkInvoiceToIntervention"), interventionId: z.uuid(), invoiceId: z.uuid().nullable() }),
  z.object({ action: z.literal("linkInvoiceToQuote"), invoiceId: z.uuid(), quoteId: z.uuid() }),
  z.object({ action: z.literal("importHenrriDocument"), fileName: z.string().trim().min(1).max(255), document: z.object({
    documentType: z.enum(["quote", "invoice"]),
    number: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional(),
    company: z.string().nullable().optional(),
    clientName: z.string().nullable().optional(),
    professional: z.boolean(),
    totalExcludingTax: z.number().nullable().optional(),
    totalTax: z.number().nullable().optional(),
    totalIncludingTax: z.number().nullable().optional(),
    paymentTerms: z.string().nullable().optional(),
    paymentMethod: z.string().nullable().optional(),
    lines: z.array(henrriLineSchema),
  }).passthrough() }),
]);

function ensureNoError(error: { message?: string } | null) {
  if (error) throw new Error(error.message || "Écriture Supabase impossible.");
}

type ResolvedTeamMember = { id: string; profile_id: string | null; appId: string };

async function resolveTeamMembers(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  organizationId: string,
  memberIds: string[],
) {
  const { data, error } = await supabase.from("organization_members").select("id,profile_id").eq("organization_id", organizationId).eq("active", true);
  ensureNoError(error);
  const members = (data ?? []).map((member) => ({ ...member, appId: member.profile_id ?? member.id })) as ResolvedTeamMember[];
  const byAppId = new Map(members.map((member) => [member.appId, member]));
  if (new Set(memberIds).size !== memberIds.length || memberIds.some((memberId) => !byAppId.has(memberId))) {
    throw new Error("Un collaborateur sélectionné n’est plus actif dans cette équipe.");
  }
  return byAppId;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { expectedOrganizationId } = z.object({ expectedOrganizationId: z.uuid().optional() }).parse(body);
    const input = mutationSchema.parse(body);
    const supabase = await createSupabaseServerClient();
    const workspace = await requireAuthenticatedWorkspace(supabase);
    const organizationId = workspace.organizationId;
    const locationId = workspace.locationId;
    const userId = workspace.user.id;
    if (expectedOrganizationId && expectedOrganizationId !== organizationId) {
      return NextResponse.json({ error: "L’entreprise active a changé. Rechargez la page avant de réessayer cette modification." }, { status: 409 });
    }

    const managerOnlyActions = new Set([
      "removeClient", "updateClient", "updateExpense", "reviseExpense", "removeExpense", "removeIntervention", "updateIntervention",
      "addService", "updateService", "duplicateService", "archiveService", "reorderService", "updateObjective", "updateAnnualObjectives",
      "mergeClients", "addPayment", "addInterventionPayment", "updatePayment", "removePayment", "linkInvoiceToIntervention",
      "linkInvoiceToQuote", "importHenrriDocument",
    ]);
    if (managerOnlyActions.has(input.action) && !canManageBusiness(workspace.role)) {
      return NextResponse.json({ error: "Cette action est réservée aux administrateurs et associés." }, { status: 403 });
    }

    const employeeOperationalActions = new Set(["rescheduleIntervention", "setInterventionStatus", "completeIntervention", "incrementChecklist"]);
    if (workspace.role === "employee" && employeeOperationalActions.has(input.action) && "interventionId" in input) {
      const { data: assignment, error: assignmentError } = await supabase.from("intervention_workers").select("id").eq("organization_id", organizationId).eq("intervention_id", input.interventionId).eq("profile_id", userId).limit(1).maybeSingle();
      ensureNoError(assignmentError);
      if (!assignment) return NextResponse.json({ error: "Vous ne pouvez modifier que les prestations qui vous sont affectées." }, { status: 403 });
    }

    if (input.action === "removeClient") {
      const archivedAt = new Date().toISOString();
      const { data: client, error } = await supabase
        .from("clients")
        .update({ archived_at: archivedAt })
        .eq("organization_id", organizationId)
        .eq("id", input.clientId)
        .is("archived_at", null)
        .select("id,company,first_name,last_name")
        .single();
      ensureNoError(error);
      if (!client) throw new Error("Contact introuvable.");
      const clientName = client.company || [client.first_name, client.last_name].filter(Boolean).join(" ") || "Contact";
      const { error: activityError } = await supabase.from("activity_logs").insert({ organization_id: organizationId, actor_id: userId, kind: "comment_added", title: "Contact supprimé", description: clientName, entity_type: "client", entity_id: client.id });
      ensureNoError(activityError);
      return NextResponse.json({ ok: true, id: client.id });
    }

    if (input.action === "updateClient") {
      if (input.kind === "business" && !input.company) throw new Error("Le nom de l’entreprise est requis.");
      if (input.kind === "individual" && (!input.firstName || !input.lastName)) throw new Error("Le prénom et le nom sont requis.");
      const { data: source, error: sourceError } = await supabase.from("lead_sources").select("id").eq("organization_id", organizationId).eq("name", input.source).maybeSingle();
      ensureNoError(sourceError);
      const { data: client, error } = await supabase.from("clients").update({
        kind: input.kind,
        company: input.kind === "business" ? input.company || null : null,
        first_name: input.firstName,
        last_name: input.lastName,
        email: input.email.toLowerCase() || null,
        phone: input.phone || null,
        normalized_phone: input.phone ? normalizePhone(input.phone) : null,
        address: input.address || null,
        postal_code: input.postalCode || null,
        city: input.city || null,
        lead_source_id: source?.id ?? null,
        notes: input.notes || null,
      }).eq("organization_id", organizationId).eq("id", input.clientId).is("archived_at", null).select("id").single();
      ensureNoError(error);
      if (!client) throw new Error("Contact introuvable.");

      const { data: existingVehicles, error: existingVehiclesError } = await supabase.from("vehicles").select("id").eq("organization_id", organizationId).eq("client_id", input.clientId).is("archived_at", null);
      ensureNoError(existingVehiclesError);
      const allowedVehicleIds = new Set((existingVehicles ?? []).map((vehicle) => vehicle.id));
      for (const vehicle of input.vehicles) {
        const { data: format, error: formatError } = await supabase.from("vehicle_formats").select("id").eq("organization_id", organizationId).eq("name", vehicle.format).maybeSingle();
        ensureNoError(formatError);
        const vehicleRow = { format_id: format?.id ?? null, make: vehicle.make, model: vehicle.model, registration: vehicle.registration.toUpperCase() || null };
        if (vehicle.id) {
          if (!allowedVehicleIds.has(vehicle.id)) throw new Error("Un véhicule ne correspond pas à ce contact.");
          const { error: vehicleError } = await supabase.from("vehicles").update(vehicleRow).eq("organization_id", organizationId).eq("client_id", input.clientId).eq("id", vehicle.id);
          ensureNoError(vehicleError);
        } else {
          const { error: vehicleError } = await supabase.from("vehicles").insert({ ...vehicleRow, organization_id: organizationId, location_id: locationId, client_id: input.clientId, created_by: userId });
          ensureNoError(vehicleError);
        }
      }
      return NextResponse.json({ ok: true, id: client.id });
    }

    if (input.action === "reviseExpense") {
      const { data: expenseId, error } = await supabase.rpc("revise_recurring_expense", {
        target_expense: input.expenseId,
        effective_on: input.date,
        revision: {
          recurrence: input.recurrence,
          family: input.family,
          category: input.category,
          supplier: input.supplier,
          description: input.description,
          amountIncludingTax: input.amountIncludingTax,
          vatRateBasisPoints: input.vatRateBasisPoints,
          paid: input.paid,
          paymentMethod: input.paymentMethod ?? null,
          paidOn: input.paidOn,
        },
      });
      ensureNoError(error);
      return NextResponse.json({ ok: true, id: expenseId });
    }

    if (input.action === "updateExpense") {
      const amountExcludingTax = Math.round(input.amountIncludingTax / (1 + input.vatRateBasisPoints / 10_000));
      const { data: expense, error } = await supabase.from("expenses").update({
        expense_date: input.date,
        family: input.family,
        category: input.category,
        supplier: input.supplier || null,
        description: input.description,
        amount_including_tax_cents: input.amountIncludingTax,
        amount_excluding_tax_cents: amountExcludingTax,
        vat_rate_basis_points: input.vatRateBasisPoints,
        vat_amount_cents: input.amountIncludingTax - amountExcludingTax,
        vat_recoverable: input.family !== "personal",
        recurrence: input.recurrence,
        allocated_month: `${input.date.slice(0, 7)}-01`,
        paid: input.paid,
        paid_at: input.paid ? `${(input.recurrence === "one_off" ? input.paidOn : null) ?? input.date}T12:00:00.000Z` : null,
        // Older clients omit the field: don't erase an existing payment method.
        ...(!input.paid || input.recurrence !== "one_off" ? { payment_method: null } : input.paymentMethod !== undefined ? { payment_method: input.paymentMethod } : {}),
      }).eq("organization_id", organizationId).eq("id", input.expenseId).eq("recurrence", "one_off").is("archived_at", null).select("id").maybeSingle();
      ensureNoError(error);
      if (!expense) throw new Error("Cette charge récurrente doit être modifiée à partir d’une nouvelle date.");
    }

    if (input.action === "removeExpense") {
      const { data: expense, error } = await supabase.from("expenses").update({ archived_at: new Date().toISOString() }).eq("organization_id", organizationId).eq("id", input.expenseId).is("archived_at", null).select("id").single();
      ensureNoError(error);
      if (!expense) throw new Error("Charge introuvable.");
    }

    if (input.action === "removeIntervention") {
      const archivedAt = new Date().toISOString();
      const { data: intervention, error } = await supabase
        .from("interventions")
        .update({ archived_at: archivedAt })
        .eq("organization_id", organizationId)
        .eq("id", input.interventionId)
        .is("archived_at", null)
        .select("id,title")
        .single();
      ensureNoError(error);
      if (!intervention) throw new Error("Prestation introuvable.");

      const { error: paymentError } = await supabase.from("payments").delete().eq("organization_id", organizationId).eq("intervention_id", intervention.id);
      ensureNoError(paymentError);
      const { error: activityError } = await supabase.from("activity_logs").insert({ organization_id: organizationId, actor_id: userId, kind: "comment_added", title: "Prestation supprimée", description: intervention.title, entity_type: "intervention", entity_id: intervention.id });
      ensureNoError(activityError);
      return NextResponse.json({ ok: true, id: intervention.id });
    }

    if (input.action === "rescheduleIntervention") {
      const { data: intervention, error: readError } = await supabase.from("interventions").select("status").eq("organization_id", organizationId).eq("id", input.interventionId).single();
      ensureNoError(readError);
      if (!intervention) throw new Error("Intervention introuvable.");
      const { error } = await supabase.from("interventions").update({ start_at: input.startAt, end_at: input.endAt, status: intervention.status === "to_schedule" ? "scheduled" : intervention.status }).eq("organization_id", organizationId).eq("id", input.interventionId);
      ensureNoError(error);
    }

    if (input.action === "addPlanningEvent") {
      if (new Date(input.endAt) <= new Date(input.startAt)) throw new Error("La fin de l’événement doit être après son début.");
      await resolveTeamMembers(supabase, organizationId, input.memberIds);
      if (workspace.role === "employee" && (input.memberIds.length !== 1 || input.memberIds[0] !== userId)) {
        throw new Error("Un employé peut créer un événement uniquement sur son propre planning.");
      }
      const { error } = await supabase.from("planning_events").insert({
        id: input.eventId,
        organization_id: organizationId,
        location_id: locationId,
        kind: input.kind,
        title: input.title,
        starts_at: input.startAt,
        ends_at: input.endAt,
        all_day: input.allDay,
        member_ids: input.memberIds,
        location_label: input.location || null,
        notes: input.notes || null,
        color: input.color || null,
        created_by: userId,
      });
      ensureNoError(error);
    }

    if (input.action === "updatePlanningEvent") {
      if (new Date(input.endAt) <= new Date(input.startAt)) throw new Error("La fin de l’événement doit être après son début.");
      await resolveTeamMembers(supabase, organizationId, input.memberIds);
      const { data: existing, error: readError } = await supabase.from("planning_events").select("id,member_ids").eq("organization_id", organizationId).eq("id", input.eventId).is("archived_at", null).single();
      ensureNoError(readError);
      if (!existing) throw new Error("Événement introuvable.");
      if (workspace.role === "employee" && (!Array.isArray(existing.member_ids) || !existing.member_ids.includes(userId) || input.memberIds.length !== 1 || input.memberIds[0] !== userId)) {
        throw new Error("Vous ne pouvez modifier que vos propres événements.");
      }
      const { error } = await supabase.from("planning_events").update({
        kind: input.kind,
        title: input.title,
        starts_at: input.startAt,
        ends_at: input.endAt,
        all_day: input.allDay,
        member_ids: input.memberIds,
        location_label: input.location || null,
        notes: input.notes || null,
        color: input.color || null,
      }).eq("organization_id", organizationId).eq("id", input.eventId).is("archived_at", null);
      ensureNoError(error);
    }

    if (input.action === "removePlanningEvent") {
      const { data: existing, error: readError } = await supabase.from("planning_events").select("id,member_ids").eq("organization_id", organizationId).eq("id", input.eventId).is("archived_at", null).single();
      ensureNoError(readError);
      if (!existing) throw new Error("Événement introuvable.");
      if (workspace.role === "employee" && (!Array.isArray(existing.member_ids) || existing.member_ids.length !== 1 || existing.member_ids[0] !== userId)) {
        throw new Error("Vous ne pouvez supprimer que vos propres événements.");
      }
      const { error } = await supabase.from("planning_events").update({ archived_at: new Date().toISOString() }).eq("organization_id", organizationId).eq("id", input.eventId);
      ensureNoError(error);
    }

    if (input.action === "setInterventionStatus") {
      const update = supabase.from("interventions").update({ status: input.status }).eq("organization_id", organizationId).eq("id", input.interventionId);
      if (input.expectedStatus) update.eq("status", input.expectedStatus).is("archived_at", null);
      const { error, data } = await update.select("id").maybeSingle();
      ensureNoError(error);
      if (!data) return NextResponse.json({ error: "La prestation a changé. Vérifiez son statut avant de continuer." }, { status: 409 });
    }

    if (input.action === "updateIntervention") {
      const { data: existingIntervention, error: existingError } = await supabase.from("interventions").select("client_id,quote_id,invoice_id").eq("organization_id", organizationId).eq("id", input.interventionId).single();
      ensureNoError(existingError);
      if (!existingIntervention) throw new Error("Prestation introuvable.");
      const { data: selectedClient, error: selectedClientError } = await supabase.from("clients").select("id").eq("organization_id", organizationId).eq("id", input.clientId).is("archived_at", null).maybeSingle();
      ensureNoError(selectedClientError);
      if (!selectedClient && input.clientId !== existingIntervention.client_id) throw new Error("Ce contact a été supprimé. Sélectionnez un autre client.");
      if (input.vehicleId) {
        const { data: vehicle, error: vehicleError } = await supabase.from("vehicles").select("id,client_id").eq("organization_id", organizationId).eq("id", input.vehicleId).single();
        ensureNoError(vehicleError);
        if (!vehicle || vehicle.client_id !== input.clientId) throw new Error("Le véhicule ne correspond pas au client sélectionné.");
      }
      const members = await resolveTeamMembers(supabase, organizationId, input.workers.map((worker) => worker.memberId));

      const startAt = input.startAt ?? null;
      const endAt = startAt ? new Date(new Date(startAt).getTime() + input.plannedDurationMinutes * 60_000).toISOString() : null;
      const status = !startAt && ["scheduled", "confirmed"].includes(input.status) ? "to_schedule" : startAt && input.status === "to_schedule" ? "scheduled" : input.status;
      const clientChanged = existingIntervention.client_id !== input.clientId;
      const { error } = await supabase.from("interventions").update({ client_id: input.clientId, vehicle_id: input.vehicleId ?? null, vehicle_format: input.vehicleFormat ?? null, quote_id: clientChanged ? null : existingIntervention.quote_id, invoice_id: clientChanged ? null : existingIntervention.invoice_id, title: input.title, status, start_at: startAt, end_at: endAt, planned_duration_minutes: input.plannedDurationMinutes, address: input.address, notes: input.notes || null }).eq("organization_id", organizationId).eq("id", input.interventionId);
      ensureNoError(error);

      const { data: existingWorkers, error: existingWorkersError } = await supabase.from("intervention_workers").select("profile_id,pending_member_id,actual_minutes").eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
      ensureNoError(existingWorkersError);
      const workersDelete = await supabase.from("intervention_workers").delete().eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
      ensureNoError(workersDelete.error);
      const workersInsert = await supabase.from("intervention_workers").insert(input.workers.map((worker) => {
        const member = members.get(worker.memberId)!;
        return {
          organization_id: organizationId,
          intervention_id: input.interventionId,
          profile_id: member.profile_id,
          pending_member_id: member.profile_id ? null : member.id,
          planned_minutes: worker.plannedMinutes,
          actual_minutes: existingWorkers?.find((existing) => (existing.profile_id ?? existing.pending_member_id) === worker.memberId)?.actual_minutes ?? null,
        };
      }));
      ensureNoError(workersInsert.error);

      const itemsDelete = await supabase.from("intervention_items").delete().eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
      ensureNoError(itemsDelete.error);
      const itemsInsert = await supabase.from("intervention_items").insert(input.items.map((item) => ({ organization_id: organizationId, intervention_id: input.interventionId, service_id: item.serviceId || null, label: item.label, quantity: item.quantity, revenue_allocated_cents: item.revenueAllocated })));
      ensureNoError(itemsInsert.error);
    }

    if (input.action === "completeIntervention") {
      // On the road we only record time: never overwrite costs edited at the office.
      const costs = input.expectedStatus ? {} : { product_cost_cents: input.productCost, travel_cost_cents: input.travelCost, other_direct_costs_cents: input.otherDirectCosts };
      const update = supabase.from("interventions").update({ status: "completed", actual_duration_minutes: input.actualDurationMinutes, ...costs }).eq("organization_id", organizationId).eq("id", input.interventionId);
      if (input.expectedStatus) update.eq("status", input.expectedStatus).is("archived_at", null);
      const { error, data } = await update.select("id").maybeSingle();
      ensureNoError(error);
      if (!data) return NextResponse.json({ error: "Cette prestation n’est plus en cours. Vérifiez sa fiche." }, { status: 409 });
      const members = await resolveTeamMembers(supabase, organizationId, Object.keys(input.workerMinutes));
      for (const [memberId, actualMinutes] of Object.entries(input.workerMinutes)) {
        const member = members.get(memberId)!;
        const workerQuery = supabase.from("intervention_workers").update({ actual_minutes: actualMinutes }).eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
        const { error: workerError } = member.profile_id ? await workerQuery.eq("profile_id", member.profile_id) : await workerQuery.eq("pending_member_id", member.id);
        ensureNoError(workerError);
      }
      const { error: checklistError } = await supabase.from("intervention_checklist_items").update({ completed: true, completed_at: new Date().toISOString(), completed_by: userId }).eq("organization_id", organizationId).eq("intervention_id", input.interventionId).eq("completed", false);
      ensureNoError(checklistError);
    }

    if (input.action === "incrementChecklist") {
      const { data: item, error: readError } = await supabase.from("intervention_checklist_items").select("id").eq("organization_id", organizationId).eq("intervention_id", input.interventionId).eq("completed", false).order("display_order").order("id").limit(1).maybeSingle();
      ensureNoError(readError);
      if (input.expectedItemId && input.expectedItemId !== item?.id) return NextResponse.json({ error: "La liste des tâches a changé. Vérifiez la tâche suivante." }, { status: 409 });
      if (item) {
        const { error } = await supabase.from("intervention_checklist_items").update({ completed: true, completed_at: new Date().toISOString(), completed_by: userId }).eq("id", item.id).eq("completed", false);
        ensureNoError(error);
      }
    }

    if (input.action === "updateService") {
      if (input.kind !== "subscription" && input.pricingMode !== "vehicle_format") {
        throw new Error("Les paliers et règles libres sont réservés aux abonnements.");
      }
      if (input.pricingMode === "vehicle_format" && input.prices.some((price) => !price.vehicleFormat)) {
        throw new Error("Chaque tarif doit être associé à un type de véhicule.");
      }
      if (input.pricingMode === "vehicle_format" && new Set(input.prices.map((price) => price.vehicleFormat)).size !== input.prices.length) {
        throw new Error("Chaque type de véhicule ne peut apparaître qu’une seule fois.");
      }
      if (input.pricingMode === "vehicle_count" && input.prices.some((tier) => tier.minimumVehicleCount === undefined)) {
        throw new Error("Chaque palier doit indiquer un nombre minimum de véhicules.");
      }

      const categoryResult = await supabase.from("service_categories").select("id").eq("organization_id", organizationId).eq("name", input.category).limit(1).maybeSingle();
      ensureNoError(categoryResult.error);
      let category = categoryResult.data;
      if (!category) {
        const result = await supabase.from("service_categories").insert({ organization_id: organizationId, name: input.category }).select("id").single();
        ensureNoError(result.error);
        category = result.data;
      }
      if (!category) throw new Error("Catégorie introuvable.");

      const formatNames = input.prices.map((price) => price.vehicleFormat).filter((format): format is string => Boolean(format && format !== "Tous formats"));
      const { data: formats, error: formatsError } = formatNames.length
        ? await supabase.from("vehicle_formats").select("id,name").eq("organization_id", organizationId).in("name", formatNames)
        : { data: [], error: null };
      ensureNoError(formatsError);
      if ((formats?.length ?? 0) !== formatNames.length) throw new Error("Un format de véhicule n’existe plus dans le catalogue.");
      const formatIds = new Map((formats ?? []).map((format) => [format.name, format.id]));

      const { data: service, error } = await supabase.from("services").update({
        kind: input.kind,
        pricing_mode: input.pricingMode,
        category_id: category.id,
        name: input.name,
        target_duration_minutes: input.targetDurationMinutes,
        target_product_cost_cents: input.targetProductCost,
      }).eq("organization_id", organizationId).eq("id", input.serviceId).is("archived_at", null).select("id").single();
      ensureNoError(error);
      if (!service) throw new Error("Offre introuvable.");

      const deleteResult = await supabase.from("service_prices").delete().eq("organization_id", organizationId).eq("service_id", input.serviceId);
      ensureNoError(deleteResult.error);
      const { error: priceError } = await supabase.from("service_prices").insert(input.prices.map((price) => ({ organization_id: organizationId, service_id: input.serviceId, vehicle_format_id: price.vehicleFormat ? formatIds.get(price.vehicleFormat) ?? null : null, pricing_label: price.label, minimum_vehicle_count: price.minimumVehicleCount ?? null, maximum_vehicle_count: price.maximumVehicleCount ?? null, amount_cents: price.amount, maximum_amount_cents: price.maximumAmount, created_by: userId })));
      ensureNoError(priceError);
      return NextResponse.json({ ok: true, id: input.serviceId });
    }

    if (input.action === "addService") {
      if (input.kind !== "subscription" && input.pricingMode !== "vehicle_format") {
        throw new Error("Les paliers et règles libres sont réservés aux abonnements.");
      }
      if (input.pricingMode === "vehicle_format" && input.prices.some((price) => !price.vehicleFormat)) {
        throw new Error("Chaque tarif doit être associé à un type de véhicule.");
      }
      if (input.pricingMode === "vehicle_format" && new Set(input.prices.map((price) => price.vehicleFormat)).size !== input.prices.length) {
        throw new Error("Chaque type de véhicule ne peut apparaître qu’une seule fois.");
      }
      if (input.pricingMode === "vehicle_count") {
        if (input.prices.some((tier) => tier.minimumVehicleCount === undefined)) throw new Error("Chaque palier doit indiquer un nombre minimum de véhicules.");
      }
      const categoryResult = await supabase.from("service_categories").select("id").eq("organization_id", organizationId).eq("name", input.category).limit(1).maybeSingle();
      ensureNoError(categoryResult.error);
      let category = categoryResult.data;
      if (!category) {
        const result = await supabase.from("service_categories").insert({ organization_id: organizationId, name: input.category }).select("id").single();
        ensureNoError(result.error);
        category = result.data;
      }
      if (!category) throw new Error("Catégorie introuvable.");
      const formatNames = input.prices.map((price) => price.vehicleFormat).filter((format): format is string => Boolean(format && format !== "Tous formats"));
      const { data: formats, error: formatsError } = formatNames.length
        ? await supabase.from("vehicle_formats").select("id,name").eq("organization_id", organizationId).in("name", formatNames)
        : { data: [], error: null };
      ensureNoError(formatsError);
      if ((formats?.length ?? 0) !== formatNames.length) throw new Error("Un format de véhicule n’existe plus dans le catalogue.");
      const formatIds = new Map((formats ?? []).map((format) => [format.name, format.id]));
      const { data: lastServices, error: orderError } = await supabase.from("services").select("display_order").eq("organization_id", organizationId).order("display_order", { ascending: false }).limit(1);
      ensureNoError(orderError);
      const { data: service, error } = await supabase.from("services").insert({ id: input.serviceId, organization_id: organizationId, kind: input.kind, pricing_mode: input.pricingMode, category_id: category.id, name: input.name, client_description: "Description à compléter", internal_description: "", target_duration_minutes: input.targetDurationMinutes, target_product_cost_cents: input.targetProductCost, target_hourly_margin_cents: 0, display_order: (lastServices?.[0]?.display_order ?? 0) + 1, created_by: userId }).select("id").single();
      ensureNoError(error);
      if (!service) throw new Error("Offre introuvable après création.");
      const { error: priceError } = await supabase.from("service_prices").insert(input.prices.map((price) => ({ organization_id: organizationId, service_id: service.id, vehicle_format_id: price.vehicleFormat ? formatIds.get(price.vehicleFormat) ?? null : null, pricing_label: price.label, minimum_vehicle_count: price.minimumVehicleCount ?? null, maximum_vehicle_count: price.maximumVehicleCount ?? null, amount_cents: price.amount, maximum_amount_cents: price.maximumAmount, created_by: userId })));
      ensureNoError(priceError);
      return NextResponse.json({ ok: true, id: service.id });
    }

    if (input.action === "duplicateService") {
      const { data: source, error: sourceError } = await supabase.from("services").select("*,service_prices(*),service_aliases(*)").eq("organization_id", organizationId).eq("id", input.serviceId).single();
      ensureNoError(sourceError);
      if (!source) throw new Error("Offre introuvable.");
      const { data: service, error } = await supabase.from("services").insert({ id: input.copyId, organization_id: organizationId, kind: source.kind, pricing_mode: source.pricing_mode ?? "vehicle_format", category_id: source.category_id, name: `${source.name} — copie ${Date.now().toString().slice(-4)}`, client_description: source.client_description, internal_description: source.internal_description, target_duration_minutes: source.target_duration_minutes, target_product_cost_cents: source.target_product_cost_cents, target_travel_cost_cents: source.target_travel_cost_cents, target_hourly_margin_cents: source.target_hourly_margin_cents, vat_rate_basis_points: source.vat_rate_basis_points, checklist_template_id: source.checklist_template_id, recommended_workers: source.recommended_workers, photos_required: source.photos_required, active: false, display_order: source.display_order + 1, created_by: userId }).select("id").single();
      ensureNoError(error);
      if (!service) throw new Error("Copie introuvable après création.");
      if (source.service_prices?.length) {
        const { error: pricesError } = await supabase.from("service_prices").insert(source.service_prices.map((price: Record<string, unknown>) => ({ organization_id: organizationId, service_id: service.id, vehicle_format_id: price.vehicle_format_id, pricing_label: price.pricing_label ?? "Tarif standard", minimum_vehicle_count: price.minimum_vehicle_count, maximum_vehicle_count: price.maximum_vehicle_count, amount_cents: price.amount_cents, maximum_amount_cents: price.maximum_amount_cents ?? price.amount_cents, valid_from: price.valid_from, valid_until: price.valid_until, created_by: userId })));
        ensureNoError(pricesError);
      }
      return NextResponse.json({ ok: true, id: service.id });
    }

    if (input.action === "archiveService") {
      const { error } = await supabase.from("services").update({ active: false, archived_at: new Date().toISOString() }).eq("organization_id", organizationId).eq("id", input.serviceId);
      ensureNoError(error);
    }

    if (input.action === "reorderService") {
      const { data: services, error: readError } = await supabase.from("services").select("id,display_order").eq("organization_id", organizationId).is("archived_at", null).order("display_order");
      ensureNoError(readError);
      const index = services?.findIndex((service) => service.id === input.serviceId) ?? -1;
      const targetIndex = index + input.direction;
      if (index >= 0 && services && targetIndex >= 0 && targetIndex < services.length) {
        const current = services[index];
        const target = services[targetIndex];
        if (!current || !target) throw new Error("Ordre de catalogue invalide.");
        const first = await supabase.from("services").update({ display_order: target.display_order }).eq("organization_id", organizationId).eq("id", current.id);
        ensureNoError(first.error);
        const second = await supabase.from("services").update({ display_order: current.display_order }).eq("organization_id", organizationId).eq("id", target.id);
        ensureNoError(second.error);
      }
    }

    if (input.action === "updateObjective") {
      const month = `${input.month}-01`;
      const { error } = await supabase.from("monthly_objectives").upsert({ organization_id: organizationId, location_id: locationId, month, revenue_target_cents: input.revenueTarget, created_by: userId }, { onConflict: "organization_id,location_id,month" });
      ensureNoError(error);
    }

    if (input.action === "updateAnnualObjectives") {
      const rows = input.revenueTargets.map((revenueTarget, index) => ({
        organization_id: organizationId,
        location_id: locationId,
        month: `${input.year}-${String(index + 1).padStart(2, "0")}-01`,
        revenue_target_cents: revenueTarget,
        created_by: userId,
      }));
      const { error } = await supabase.from("monthly_objectives").upsert(rows, { onConflict: "organization_id,location_id,month" });
      ensureNoError(error);
    }

    if (input.action === "mergeClients") {
      if (input.primaryId === input.duplicateId) throw new Error("Les deux clients sont identiques.");
      const { data: clientRows, error: clientsError } = await supabase.from("clients").select("*").eq("organization_id", organizationId).in("id", [input.primaryId, input.duplicateId]);
      ensureNoError(clientsError);
      const primary = clientRows?.find((client) => client.id === input.primaryId);
      const duplicate = clientRows?.find((client) => client.id === input.duplicateId);
      if (!primary || !duplicate) throw new Error("Client introuvable.");
      const references = ["vehicles", "leads", "quotes", "invoices", "interventions", "maintenance_contracts", "reviews"] as const;
      for (const table of references) {
        const { error } = await supabase.from(table).update({ client_id: input.primaryId }).eq("organization_id", organizationId).eq("client_id", input.duplicateId);
        ensureNoError(error);
      }
      const { error: primaryError } = await supabase.from("clients").update({ company: primary.company || duplicate.company, email: primary.email || duplicate.email, phone: primary.phone || duplicate.phone, address: primary.address || duplicate.address, postal_code: primary.postal_code || duplicate.postal_code, city: primary.city || duplicate.city, siret: primary.siret || duplicate.siret, vat_number: primary.vat_number || duplicate.vat_number, notes: [primary.notes, duplicate.notes].filter(Boolean).join("\n") }).eq("id", input.primaryId);
      ensureNoError(primaryError);
      const { error: archiveError } = await supabase.from("clients").update({ archived_at: new Date().toISOString() }).eq("id", input.duplicateId);
      ensureNoError(archiveError);
    }

    if (input.action === "addPayment") {
      if (new Date(input.paidAt).getTime() > Date.now()) throw new Error("La date du paiement ne peut pas être dans le futur.");
      const { data: invoice, error: invoiceError } = await supabase.from("invoices").select("total_including_tax_cents").eq("organization_id", organizationId).eq("id", input.invoiceId).single();
      ensureNoError(invoiceError);
      if (!invoice) throw new Error("Facture introuvable.");
      const { data: payments, error: paymentsError } = await supabase.from("payments").select("amount_cents").eq("organization_id", organizationId).eq("invoice_id", input.invoiceId);
      ensureNoError(paymentsError);
      const alreadyPaid = payments?.reduce((sum, payment) => sum + Number(payment.amount_cents), 0) ?? 0;
      if (alreadyPaid + input.amount > Number(invoice.total_including_tax_cents)) throw new Error("Le paiement dépasse le solde restant.");
      const { data, error } = await supabase.from("payments").insert({ id: input.paymentId, organization_id: organizationId, location_id: locationId, invoice_id: input.invoiceId, amount_cents: input.amount, paid_at: input.paidAt, method: input.method, created_by: userId }).select("id").single();
      ensureNoError(error);
      if (!data) throw new Error("Paiement introuvable après création.");
      return NextResponse.json({ ok: true, id: data.id });
    }

    if (input.action === "addInterventionPayment") {
      if (new Date(input.paidAt).getTime() > Date.now()) throw new Error("La date du paiement ne peut pas être dans le futur.");
      const { data: intervention, error: interventionError } = await supabase.from("interventions").select("id,status,invoice_id,maintenance_contract_id").eq("organization_id", organizationId).eq("id", input.interventionId).single();
      ensureNoError(interventionError);
      if (!intervention) throw new Error("Prestation introuvable.");
      if (intervention.maintenance_contract_id) throw new Error("Cette visite est incluse dans un entretien mensuel. Son paiement doit être enregistré une seule fois depuis le contrat.");
      if (intervention.status !== "completed") throw new Error("La prestation doit être terminée avant d’enregistrer son paiement.");
      if (intervention.invoice_id) throw new Error("Cette prestation possède déjà une facture : enregistrez le paiement sur la facture.");
      const { data: items, error: itemsError } = await supabase.from("intervention_items").select("revenue_allocated_cents").eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
      ensureNoError(itemsError);
      const total = items?.reduce((sum, item) => sum + Number(item.revenue_allocated_cents), 0) ?? 0;
      if (total <= 0) throw new Error("Renseignez le montant de la prestation avant de valider son paiement.");
      const { data: payments, error: paymentsError } = await supabase.from("payments").select("amount_cents").eq("organization_id", organizationId).eq("intervention_id", input.interventionId);
      ensureNoError(paymentsError);
      const alreadyPaid = payments?.reduce((sum, payment) => sum + Number(payment.amount_cents), 0) ?? 0;
      if (alreadyPaid + input.amount > total) throw new Error("Le paiement dépasse le solde restant de la prestation.");
      const { data, error } = await supabase.from("payments").insert({ id: input.paymentId, organization_id: organizationId, location_id: locationId, invoice_id: null, intervention_id: input.interventionId, amount_cents: input.amount, paid_at: input.paidAt, method: input.method, created_by: userId }).select("id").single();
      ensureNoError(error);
      if (!data) throw new Error("Paiement introuvable après création.");
      return NextResponse.json({ ok: true, id: data.id });
    }

    if (input.action === "updatePayment") {
      if (new Date(input.paidAt).getTime() > Date.now()) throw new Error("La date du paiement ne peut pas être dans le futur.");
      const { data: payment, error: paymentError } = await supabase.from("payments").select("id,intervention_id,invoice_id").eq("organization_id", organizationId).eq("id", input.paymentId).single();
      ensureNoError(paymentError);
      if (!payment) throw new Error("Paiement introuvable.");
      let total = 0;
      let otherPaymentsQuery = supabase.from("payments").select("amount_cents").eq("organization_id", organizationId).neq("id", input.paymentId);
      if (payment.invoice_id) {
        const { data: invoice, error: invoiceError } = await supabase.from("invoices").select("total_including_tax_cents").eq("organization_id", organizationId).eq("id", payment.invoice_id).single();
        ensureNoError(invoiceError);
        total = Number(invoice?.total_including_tax_cents ?? 0);
        otherPaymentsQuery = otherPaymentsQuery.eq("invoice_id", payment.invoice_id);
      } else if (payment.intervention_id) {
        const { data: items, error: itemsError } = await supabase.from("intervention_items").select("revenue_allocated_cents").eq("organization_id", organizationId).eq("intervention_id", payment.intervention_id);
        ensureNoError(itemsError);
        total = items?.reduce((sum, item) => sum + Number(item.revenue_allocated_cents), 0) ?? 0;
        otherPaymentsQuery = otherPaymentsQuery.eq("intervention_id", payment.intervention_id);
      } else throw new Error("Ce paiement n’est rattaché à aucun dossier.");
      const { data: otherPayments, error: otherPaymentsError } = await otherPaymentsQuery;
      ensureNoError(otherPaymentsError);
      const paidExcludingCurrent = otherPayments?.reduce((sum, item) => sum + Number(item.amount_cents), 0) ?? 0;
      if (paidExcludingCurrent + input.amount > total) throw new Error("Le paiement dépasse le montant total du dossier.");
      const { error } = await supabase.from("payments").update({ amount_cents: input.amount, method: input.method, paid_at: input.paidAt }).eq("organization_id", organizationId).eq("id", input.paymentId);
      ensureNoError(error);
      return NextResponse.json({ ok: true, id: input.paymentId });
    }

    if (input.action === "removePayment") {
      const { data: payment, error: paymentError } = await supabase.from("payments").select("id").eq("organization_id", organizationId).eq("id", input.paymentId).single();
      ensureNoError(paymentError);
      if (!payment) throw new Error("Paiement introuvable.");
      const { error } = await supabase.from("payments").delete().eq("organization_id", organizationId).eq("id", input.paymentId);
      ensureNoError(error);
      return NextResponse.json({ ok: true, id: input.paymentId });
    }

    if (input.action === "linkInvoiceToIntervention") {
      const { data: intervention, error: interventionError } = await supabase.from("interventions").select("id,client_id,maintenance_contract_id").eq("organization_id", organizationId).eq("id", input.interventionId).single();
      ensureNoError(interventionError);
      if (!intervention) throw new Error("Prestation introuvable.");
      if (input.invoiceId && intervention.maintenance_contract_id) throw new Error("Cette visite est déjà incluse dans un contrat d’entretien. Gérez son paiement unique depuis la page Entretiens.");
      if (input.invoiceId) {
        const { data: invoice, error: invoiceError } = await supabase.from("invoices").select("id,client_id").eq("organization_id", organizationId).eq("id", input.invoiceId).single();
        ensureNoError(invoiceError);
        if (!invoice || invoice.client_id !== intervention.client_id) throw new Error("Cette facture ne correspond pas au client de la prestation.");
        const { data: existingLink, error: existingLinkError } = await supabase.from("interventions").select("id").eq("organization_id", organizationId).eq("invoice_id", input.invoiceId).neq("id", input.interventionId).limit(1).maybeSingle();
        ensureNoError(existingLinkError);
        if (existingLink) throw new Error("Cette facture est déjà associée à une autre prestation.");
      }
      const { error } = await supabase.from("interventions").update({ invoice_id: input.invoiceId }).eq("organization_id", organizationId).eq("id", input.interventionId);
      ensureNoError(error);
    }

    if (input.action === "linkInvoiceToQuote") {
      const { data: quote, error: quoteError } = await supabase.from("quotes").select("id").eq("organization_id", organizationId).eq("id", input.quoteId).single();
      ensureNoError(quoteError);
      if (!quote) throw new Error("Devis introuvable.");
      const { error } = await supabase.from("invoices").update({ quote_id: input.quoteId }).eq("organization_id", organizationId).eq("id", input.invoiceId);
      ensureNoError(error);
    }

    if (input.action === "importHenrriDocument") {
      const document = input.document;
      const displayName = document.company || document.clientName || "Client à vérifier";
      const { data: clients, error: clientsError } = await supabase.from("clients").select("id,company,first_name,last_name").eq("organization_id", organizationId).is("archived_at", null);
      ensureNoError(clientsError);
      let clientId = clients?.find((client) => normalizeText(client.company || `${client.first_name} ${client.last_name}`) === normalizeText(displayName))?.id;
      if (!clientId) {
        const parts = displayName.trim().split(/\s+/);
        const { data: client, error } = await supabase.from("clients").insert({ organization_id: organizationId, location_id: locationId, kind: document.professional ? "business" : "individual", company: document.professional ? displayName : null, first_name: document.professional ? "Contact" : (parts.shift() || "À"), last_name: document.professional ? displayName : (parts.join(" ") || "vérifier"), owner_id: userId, notes: "Créé depuis un document Henrri importé, coordonnées à vérifier.", created_by: userId }).select("id").single();
        ensureNoError(error);
        if (!client) throw new Error("Client introuvable après création.");
        clientId = client.id;
      }
      const number = document.number || `A-VERIFIER-${Date.now()}`;
      const table = document.documentType === "quote" ? "quotes" : "invoices";
      const common = { organization_id: organizationId, location_id: locationId, client_id: clientId, number, issued_at: document.date || new Date().toISOString().slice(0, 10), total_excluding_tax_cents: document.totalExcludingTax ?? document.totalIncludingTax ?? 0, total_tax_cents: document.totalTax ?? 0, total_including_tax_cents: document.totalIncludingTax ?? 0, source_file_path: input.fileName, created_by: userId };
      const documentRow = document.documentType === "quote" ? { ...common, status: "imported", payment_terms: document.paymentTerms ?? null } : { ...common, status: "issued", payment_status: "unpaid", due_at: document.dueDate ?? null, expected_payment_method: document.paymentMethod ?? null };
      const { data: savedDocument, error } = await supabase.from(table).upsert(documentRow as never, { onConflict: "organization_id,number" }).select("id").single();
      ensureNoError(error);
      if (!savedDocument) throw new Error("Document introuvable après import.");
      const itemTable = document.documentType === "quote" ? "quote_items" : "invoice_items";
      const parentKey = document.documentType === "quote" ? "quote_id" : "invoice_id";
      const { count, error: countError } = await supabase.from(itemTable).select("id", { count: "exact", head: true }).eq(parentKey, savedDocument.id);
      ensureNoError(countError);
      if ((count ?? 0) === 0 && document.lines.length > 0) {
        const { error: itemsError } = await supabase.from(itemTable).insert(document.lines.map((line) => ({ organization_id: organizationId, [parentKey]: savedDocument.id, designation: line.designation, description: line.description ?? null, quantity: line.quantity, unit_price_cents: line.unitPrice, discount_cents: line.discount, net_amount_cents: line.netAmount, vat_rate_basis_points: line.vatRateBasisPoints })));
        ensureNoError(itemsError);
      }
      return NextResponse.json({ ok: true, id: savedDocument.id });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: "La modification demandée est invalide.", details: error.flatten() }, { status: 400 });
    console.error("Workspace mutation failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Modification impossible." }, { status: 500 });
  }
}
