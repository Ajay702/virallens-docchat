// Generates small sample PDFs (with a table and two versions) for trying the app.
// Run from the repo root: npx tsx scripts/make-samples.ts
import fs from "node:fs";
import { makePdf } from "../apps/api/test/helpers.js";

type Item = [number, number, string];

function contract(version: 1 | 2): Buffer {
  const fee = version === 1 ? "18,000" : "21,600";
  const notice = version === 1 ? "60" : "90";
  const header = (p: number): Item[] => [[50, 760, "Northwind Logistics - Master Services Agreement"], [480, 760, `Page ${p} of 3`]];
  const p1: Item[] = [
    ...header(1),
    [50, 700, "1. Parties. This Agreement is between Northwind Logistics Ltd (the Supplier) and Contoso Retail plc (the Customer)."],
    [50, 680, `2. Term. The Agreement starts on 1 March 2025 and runs for an initial term of 24 months.`],
    [50, 660, `3. Termination. Either party may terminate for convenience with ${notice} days written notice.`],
    [50, 640, "4. Liability. Each party's total liability is capped at the fees paid in the preceding 12 months."],
  ];
  const p2: Item[] = [
    ...header(2),
    [50, 700, "Schedule A - Service levels and fees"],
    [50, 670, "Service"], [230, 670, "Monthly fee (EUR)"], [380, 670, "On-time target"], [480, 670, "Service credit"],
    [50, 652, "Warehousing"], [230, 652, version === 1 ? "8,000" : "9,200"], [380, 652, "99.5%"], [480, 652, "5%"],
    [50, 634, "Last-mile delivery"], [230, 634, "6,500"], [380, 634, "97.0%"], [480, 634, "10%"],
    [50, 616, "Returns handling"], [230, 616, "3,500"], [380, 616, "95.0%"], [480, 616, "5%"],
    [50, 580, `Total annual platform fee: EUR ${fee}, invoiced quarterly in advance.`],
  ];
  const p3: Item[] = [
    ...header(3),
    [50, 700, "5. Data protection. The Supplier processes customer data only on documented instructions."],
    [50, 680, "6. Governing law. This Agreement is governed by the laws of Ireland."],
  ];
  return makePdf([p1, p2, p3]);
}

fs.mkdirSync("samples", { recursive: true });
fs.writeFileSync("samples/northwind-msa.pdf", contract(1));
fs.mkdirSync("samples/v2", { recursive: true });
fs.writeFileSync("samples/v2/northwind-msa.pdf", contract(2));
console.log("wrote samples/northwind-msa.pdf and samples/v2/northwind-msa.pdf");
