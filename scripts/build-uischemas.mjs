// Build dist/schema/{Advanced,Simple}/uischema-XX.YY.json from a firmware-shipped uischema.
// Usage: node scripts/build-uischemas.mjs <fw uischema-XX.YY.json (CANedge2 variant)> [--text-datetime]
// Advanced = FW uischema as-is. Simple = Advanced + scripts/uischema-simple-overlay.json (deep merge).
// --text-datetime swaps rtc.manual_date_time to a plain text input (fallback if alt-datetime misbehaves).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith("--"));
if (!src) {
  console.error("Usage: node scripts/build-uischemas.mjs <uischema-XX.YY.json> [--text-datetime]");
  process.exit(1);
}
const match = path.basename(src).match(/^uischema-(\d{2}\.\d{2})\.json$/);
if (!match) {
  console.error("Input must be named uischema-XX.YY.json");
  process.exit(1);
}
const rev = match[1];

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

const deepMerge = (base, overlay) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
};

const fw = readJson(src);

// The CANedge3 variant locks connect.protocol; the shared Advanced/Simple files must not
if (fw.connect && fw.connect.protocol && fw.connect.protocol["ui:disabled"]) {
  console.error("Use the CANedge1/CANedge2 variant of the FW uischema (this one disables connect.protocol)");
  process.exit(1);
}

let advanced = fw;
if (args.includes("--text-datetime")) {
  advanced = deepMerge(advanced, {
    rtc: {
      manual_date_time: {
        "ui:widget": "text",
        "ui:placeholder": "YYYY-MM-DDTHH:MM:SS.sssZ (e.g. 2026-12-11T14:02:21.000Z)"
      }
    }
  });
  delete advanced.rtc.manual_date_time["ui:options"];
}

const simple = deepMerge(advanced, readJson(path.join(here, "uischema-simple-overlay.json")));

const write = (folder, content) => {
  const out = path.join(root, "dist", "schema", folder, `uischema-${rev}.json`);
  fs.writeFileSync(out, JSON.stringify(content, null, 2) + "\n");
  console.log("Wrote", path.relative(root, out));
};
write("Advanced", advanced);
write("Simple", simple);
