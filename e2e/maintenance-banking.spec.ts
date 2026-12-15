import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

const option = {id:"credit",amount_cents:60000,settled_at:"2026-09-15T12:00:00Z",version:"2026-09-16T12:00:00Z",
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
  await page.route(/\/__maintenance-ui(?:\?.*)?$/,route=>route.fulfill({contentType:"text/html; charset=utf-8",body:'<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/__maintenance-ui.js"></script></body></html>'}));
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
  expect(posts).toEqual([{action:"settle_maintenance",periodId:"period",transactionId:"credit",planned:60000,amount:60000,
    settledAt:option.settled_at,version:option.version,sourceJob:"old-job",receipt:null,acceptDifference:false}]);
});
test("depuis le journal : choisir une échéance puis confirmer l’écart de 4 € sur la seule transaction sélectionnée", async ({page}) => {
  const posts:unknown[]=[];
  await page.route("**/api/integrations/qonto*",route=>{
    if(route.request().method()==="POST"){posts.push(route.request().postDataJSON());return route.fulfill({json:{state:"linked"}});}
    const params=new URL(route.request().url()).searchParams;
    expect(params.get("transaction")).toBe("chosen"); expect(params.get("maintenancePeriod")).toBe("october");
    return route.fulfill({json:{state:"ready",amount:9900,receipt:null,hasMore:false,options:[{...option,id:"chosen",amount_cents:9500,source_job:null}]}});
  });
  await page.goto("/__maintenance-ui?journal");
  const dlg=page.getByRole("dialog");
  await expect(dlg.getByRole("button",{name:"Vérifier le rattachement"})).toBeDisabled();
  await dlg.getByRole("searchbox").fill("martin"); await dlg.getByRole("radio",{name:/Client Martin/}).check();
  await dlg.getByRole("button",{name:"Vérifier le rattachement"}).click();
  await expect(dlg).toContainText(/Écart : −4\s*€/);
  const confirm=dlg.getByRole("button",{name:"Rattacher le paiement"});
  await expect(confirm).toBeDisabled(); expect(posts).toEqual([]);
  await dlg.getByRole("checkbox").check(); await confirm.click();
  await expect(page.getByText("Échéancier actualisé")).toBeVisible();
  expect(posts).toEqual([{action:"settle_maintenance",periodId:"october",transactionId:"chosen",planned:9900,amount:9500,
    settledAt:option.settled_at,version:option.version,sourceJob:null,receipt:null,acceptDifference:true}]);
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

test("depuis l’échéance : une recherche dans le journal peut solder un trop-perçu, sans reconduire la sélection précédente", async ({page}) => {
  const posts:unknown[]=[];
  await page.route("**/api/integrations/qonto*",route=>{
    if(route.request().method()==="POST"){posts.push(route.request().postDataJSON());return route.fulfill({json:{state:"linked"}});}
    const query=new URL(route.request().url()).searchParams.get("q");
    const options=query==="REF-620" ? [{...option,id:"over",source_job:null,amount_cents:62000,reference:"REF-620"}] : [option];
    return route.fulfill({json:{state:"ready",amount:60000,receipt:null,options,hasMore:false}});
  });
  await page.goto("/__maintenance-ui");
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("radio").check();
  await dialog.getByRole("searchbox").fill("REF-620");
  await expect(dialog.getByRole("radio",{name:/REF-620/})).not.toBeChecked();
  await dialog.getByRole("radio",{name:/REF-620/}).check();
  const confirm=dialog.getByRole("button",{name:"Rattacher le paiement"});
  await expect(confirm).toBeDisabled(); await expect(dialog).toContainText(/Écart : \+20\s*€/);
  await dialog.getByRole("checkbox").check(); await confirm.click();
  await expect(page.getByText("Échéancier actualisé")).toBeVisible();
  expect(posts).toEqual([{action:"settle_maintenance",periodId:"period",transactionId:"over",planned:60000,amount:62000,
    settledAt:option.settled_at,version:option.version,sourceJob:null,receipt:null,acceptDifference:true}]);
});
