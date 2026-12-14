import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

const option = {id:"credit",settled_at:"2026-09-15T12:00:00Z",version:"2026-09-16T12:00:00Z",
  counterparty:"Payeur exemple",label:"Entretien",reference:"ABC",source_job:"old-job",source_title:"Prestation ponctuelle",source_client:"Client initial"};
let bundle: string;
test.beforeAll(async () => {
  const { build } = await import("vite");
  const out = await build({configFile:false,publicDir:false,logLevel:"error",resolve:{alias:{"@":resolve("src")}},
    define:{"process.env.NODE_ENV":JSON.stringify("production"),"process.env":"{}"},
    build:{write:false,lib:{entry:resolve("e2e/fixtures/maintenance-picker.tsx"),name:"MaintenancePickerCheck",formats:["iife"]}}});
  const output = (Array.isArray(out) ? out[0] : out);
  if (!output || !("output" in output)) throw new Error("Échec du montage du composant de test.");
  bundle = output.output[0].code;
});
test.beforeEach(async ({page}) => {
  await page.route("**/__maintenance-ui.js",route=>route.fulfill({contentType:"text/javascript; charset=utf-8",body:bundle}));
  await page.route("**/__maintenance-ui",route=>route.fulfill({contentType:"text/html; charset=utf-8",body:'<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/__maintenance-ui.js"></script></body></html>'}));
});

test("réaffecter un crédit impose une sélection et une confirmation explicites, puis actualise l’échéancier", async ({page}) => {
  const posts: unknown[]=[];
  await page.route("**/api/integrations/qonto*",route=>{
    if(route.request().method()==="POST"){posts.push(route.request().postDataJSON());return route.fulfill({json:{state:"linked"}});}
    return route.fulfill({json:{state:"ready",amount:60000,receipt:null,options:[option],hasMore:false}});
  });
  await page.goto("/__maintenance-ui");
  const dialog=page.getByRole("dialog",{name:"Rattacher un paiement Qonto"});
  await expect(dialog).toContainText("Client exemple · Forfait 6 mois");
  await expect(dialog.getByRole("button",{name:"Rattacher le paiement"})).toBeDisabled();
  await dialog.getByRole("radio",{name:/Payeur exemple/}).check();
  await expect(dialog.getByRole("status")).toContainText("La prestation automatique sera marquée annulée");
  expect(posts).toHaveLength(0);
  await dialog.getByRole("button",{name:"Réaffecter ce paiement"}).click();
  await expect(page.getByText("Échéancier actualisé")).toBeVisible();
  expect(posts).toEqual([{action:"link_maintenance",periodId:"period",transactionId:"credit",expectedAmount:60000,
    expectedSettledAt:option.settled_at,expectedVersion:option.version,sourceJobId:"old-job",receiptId:null}]);
});

test("une écriture devenue indisponible ne peut pas être soumise deux fois", async ({page}) => {
  let posts=0;
  await page.route("**/api/integrations/qonto*",route=>{
    if(route.request().method()==="POST"){posts++;return route.fulfill({status:409,json:{error:"Le mouvement bancaire a changé."}});}
    return route.fulfill({json:{state:"ready",amount:60000,receipt:"already-paid",options:posts?[]:[{...option,source_job:null}],hasMore:false}});
  });
  await page.goto("/__maintenance-ui");
  const dialog=page.getByRole("dialog");
  await expect(dialog).toContainText("Aucun second paiement");
  await dialog.getByRole("radio").check();
  await dialog.getByRole("button",{name:"Rattacher le paiement"}).click();
  await expect(dialog.getByRole("alert")).toContainText("a changé");
  await dialog.getByRole("button",{name:"Actualiser la liste"}).click();
  await expect(dialog).toContainText("Aucun crédit disponible");
  await expect(dialog.getByRole("button",{name:"Rattacher le paiement"})).toBeDisabled();
  expect(posts).toBe(1);
});
