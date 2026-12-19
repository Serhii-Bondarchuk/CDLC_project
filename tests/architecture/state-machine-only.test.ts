import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Transition rules live only in `src/server/state-machine/` (TASK § 6.2 State machine 9, rule 11).
 *
 * The whole folder is the allow-listed "state machine module": its pure core is held to purity by
 * `src/server/state-machine/purity.test.ts`, and `transition.ts` imports Mongoose on purpose, so this
 * test neither demands purity nor forbids those imports. It checks four things in `src/`:
 *
 *  (i)   nothing outside the folder imports `EDGES`;
 *  (ii)  no appointment-status string literal in the UI folders and the payment / line-item services;
 *  (iii) status writes (a `status` key in a create, insert, update or `$set` payload) only in the folder,
 *        the seed, and the creation of a new appointment in `appointment-service.ts`;
 *  (iv)  only the transitions route imports `state-machine/transition` (keeps the pure core cycle-free).
 *
 * Test files are skipped everywhere. Failures list the offending files.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = path.join(ROOT, "src");

const STATUS_VALUES = ["Appointment", "CheckIn", "InProgress", "OnHold", "Ready", "Paid", "Closed", "Cancelled"] as const;

// ---------------------------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------------------------

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

/** Forward-slash path relative to the repository root, the form the allow-lists use. */
const rel = (file: string) => path.relative(ROOT, file).replaceAll("\\", "/");

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

const SOURCES: { file: string; path: string; text: string }[] = walk(SRC)
  .filter((file) => /\.tsx?$/.test(file) && !isTest(file))
  .map((file) => ({ file, path: rel(file), text: readFileSync(file, "utf8") }));

const inFolder = (p: string, folder: string) => p.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

// ---------------------------------------------------------------------------------------------
// Scanners (exported behaviour is pinned by the fixture tests below)
// ---------------------------------------------------------------------------------------------

/** Blanks comments, keeps everything else (including line breaks) so offsets stay valid. */
export function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote || (ch === "\n" && quote !== "`")) quote = null;
      i += 1;
    } else if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
    } else if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else {
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      out += ch;
      i += 1;
    }
  }
  return out;
}

interface Literal {
  value: string;
  /** The code in front of the literal on the same line, to recognise `entityType: "Appointment"`. */
  before: string;
}

/** String literals of comment-free source: quote kinds `"`, `'` and `` ` `` (without `${}` expressions). */
export function literalsOf(source: string): Literal[] {
  const code = stripComments(source);
  const found: Literal[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < code.length && code[j] !== ch && (ch === "`" || code[j] !== "\n")) j += code[j] === "\\" ? 2 : 1;
      if (code[j] === ch) {
        const lineStart = code.lastIndexOf("\n", i) + 1;
        found.push({ value: code.slice(i + 1, j), before: code.slice(lineStart, i) });
      }
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return found;
}

/** Positions where the literal is a model or entity name, not a status: `entityType: "Appointment"`, `model("Appointment")`. */
const ENTITY_POSITION = /(?:\b(?:entityType|model|ref)\s*:\s*|\bmodels?(?:\.\w+)*\(\s*|\bmodels\[\s*)$/;

/** Appointment-status literals in a source text; `"Appointment"` in an entity or model position is not one. */
export function statusLiterals(source: string): string[] {
  return literalsOf(source)
    .filter(({ value, before }) => (STATUS_VALUES as readonly string[]).includes(value) && !ENTITY_POSITION.test(before))
    .map(({ value }) => value);
}

/** Import specifiers of a source text, `import x from "m"`, `import "m"`, `export ... from "m"`; type-only imports are skipped. */
export function importsOf(source: string): { specifier: string; names: string }[] {
  const code = stripComments(source);
  const found: { specifier: string; names: string }[] = [];
  for (const match of code.matchAll(/^\s*(?:import|export)\s+(?!type\b)([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
    found.push({ specifier: match[2], names: match[1] });
  }
  for (const match of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.push({ specifier: match[1], names: "" });
  return found;
}

/** `EDGES` is imported from the edge table (by name, or the whole module namespace). */
export function importsEdges(source: string): boolean {
  return importsOf(source).some(
    ({ specifier, names }) => /(?:^|\/)state-machine\/edges$|^\.\/edges$/.test(specifier) && (/\bEDGES\b/.test(names) || /\*/.test(names)),
  );
}

export function importsTransition(source: string): boolean {
  return importsOf(source).some(({ specifier }) => /(?:^|\/)state-machine\/transition$|^\.\/transition$/.test(specifier));
}

/** The text from the opening bracket at `open` to its match, or to the end when unbalanced. */
function balanced(text: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      depth += 1;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return text.slice(open);
}

/** Top-level comma separated arguments of a call text `( a, b, c )`. */
function argumentsOf(call: string): string[] {
  const inner = call.slice(1, call.endsWith(")") ? -1 : undefined);
  const args: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      depth += 1;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      args.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  args.push(inner.slice(start));
  return args.map((arg) => arg.trim()).filter(Boolean);
}

/**
 * Keeps the characters that sit directly inside the objects at nesting `base` (every bracket kind
 * counts), blanks deeper content, and turns the brackets of those objects into plain `{` and `}`.
 * String bodies are kept only at that level (with `,`, `{` and `}` neutralised), so a key written as
 * `"status"` still matches.
 */
function projectAtDepth(payload: string, base: number): string {
  let out = "";
  let level = 0;
  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < payload.length && payload[j] !== ch) j += payload[j] === "\\" ? 2 : 1;
      const literal = payload.slice(i, j + 1);
      out += level === base ? literal.replace(/[,{}]/g, "_") : " ".repeat(literal.length);
      i = j;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      out += level === base - 1 ? "{" : " ";
      level += 1;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      level -= 1;
      out += level === base - 1 ? "}" : " ";
    } else {
      out += level === base ? ch : " ";
    }
  }
  return out;
}

/** The value text of every `status` key (or shorthand) of the objects at nesting `base` of a payload. */
function statusKeys(payload: string, base: number): string[] {
  const projection = projectAtDepth(payload, base);
  return [...projection.matchAll(/(?:^|[{,])\s*["']?status["']?\s*(?::\s*([^,}]*)|(?=[,}]))/g)].map((match) => (match[1] ?? "status").trim());
}

export interface StatusWrite {
  /** Where it was found: `create`, `$set`, `update`... */
  via: string;
  /** The value expression, e.g. `STATUS.APPOINTMENT`. */
  value: string;
}

const CREATE_CALLS = ["create", "insertOne", "insertMany"];
const UPDATE_CALLS = ["updateOne", "updateMany", "findOneAndUpdate", "findByIdAndUpdate", "replaceOne", "findOneAndReplace"];

/**
 * Status writes to appointment documents in a source text: a `status` key in the document of
 * `create`/`insertOne`/`insertMany`, in the update (second argument) of `updateOne`/`updateMany`/
 * `findOneAndUpdate`/..., in any `$set: { ... }` and in an `update: { ... }` property (`commitAudited`).
 * Filters (the first argument of an update, `filter: { ... }`, `Model.find({ status })`) are not writes.
 */
export function statusWrites(source: string): StatusWrite[] {
  const code = stripComments(source);
  const writes: StatusWrite[] = [];
  const add = (via: string, payload: string, base: number) => {
    for (const value of statusKeys(payload, base)) writes.push({ via, value });
  };

  for (const match of code.matchAll(/\$set\s*:\s*(?=\{)/g)) {
    add("$set", balanced(code, match.index + match[0].length), 1);
  }
  for (const match of code.matchAll(/\bupdate\s*:\s*(?=\{)/g)) {
    add("update", balanced(code, match.index + match[0].length), 1);
  }
  for (const name of CREATE_CALLS) {
    for (const match of code.matchAll(new RegExp(`\\b${name}\\s*\\(`, "g"))) {
      const args = argumentsOf(balanced(code, match.index + match[0].length - 1));
      if (args[0]) add(name, args[0], args[0].startsWith("[") ? 2 : 1);
    }
  }
  for (const name of UPDATE_CALLS) {
    for (const match of code.matchAll(new RegExp(`\\b${name}\\s*\\(`, "g"))) {
      const args = argumentsOf(balanced(code, match.index + match[0].length - 1));
      if (args[1]) add(name, args[1], 1);
    }
  }
  return writes;
}

// ---------------------------------------------------------------------------------------------
// The criterion, applied to the code base
// ---------------------------------------------------------------------------------------------

const STATE_MACHINE = "src/server/state-machine";
const STATUS_LITERAL_SCOPE = (p: string) =>
  inFolder(p, "src/app") ||
  inFolder(p, "src/components") ||
  inFolder(p, "src/lib") ||
  p === "src/server/services/payment-service.ts" ||
  p === "src/server/services/line-item-service.ts";
const STATUS_LITERAL_ALLOWED = new Set(["src/shared/appointment-status.ts", "src/lib/status-labels.ts"]);
const STATUS_WRITE_ALLOWED = (p: string) => inFolder(p, STATE_MACHINE) || inFolder(p, "src/server/seed");
const TRANSITION_IMPORTERS_ALLOWED = new Set(["src/app/api/appointments/[id]/transitions/route.ts"]);

describe("transition rules live only in the state machine module", () => {
  it("scans the code base (guards against an empty or misplaced scan)", () => {
    const paths = SOURCES.map((source) => source.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "src/server/state-machine/edges.ts",
        "src/server/state-machine/transition.ts",
        "src/server/services/appointment-service.ts",
        "src/server/services/line-item-service.ts",
        "src/shared/appointment-status.ts",
      ]),
    );
  });

  it("(i) nothing outside src/server/state-machine/ imports EDGES", () => {
    const offenders = SOURCES.filter((source) => !inFolder(source.path, STATE_MACHINE) && importsEdges(source.text)).map((s) => s.path);
    expect(offenders).toEqual([]);
  });

  it("(ii) no appointment-status string literal in the UI folders and the payment / line-item services", () => {
    const offenders = SOURCES.filter((source) => STATUS_LITERAL_SCOPE(source.path) && !STATUS_LITERAL_ALLOWED.has(source.path))
      .map((source) => ({ path: source.path, literals: statusLiterals(source.text) }))
      .filter((entry) => entry.literals.length > 0)
      .map((entry) => `${entry.path}: ${[...new Set(entry.literals)].join(", ")}`);
    expect(offenders).toEqual([]);
  });

  it("(iii) status writes happen only in the state machine folder, the seed and appointment creation", () => {
    const offenders = SOURCES.filter((source) => !STATUS_WRITE_ALLOWED(source.path))
      .flatMap((source) =>
        statusWrites(source.text)
          // A new appointment starts as `STATUS.APPOINTMENT` (`appointment-service.ts`, booking).
          .filter((write) => !(source.path === "src/server/services/appointment-service.ts" && write.via === "create" && write.value === "STATUS.APPOINTMENT"))
          .map((write) => `${source.path}: status written via ${write.via} (${write.value})`),
      );
    expect(offenders).toEqual([]);
  });

  it("(iv) only the transitions route imports state-machine/transition", () => {
    const offenders = SOURCES.filter(
      (source) =>
        (inFolder(source.path, "src/server/services") || inFolder(source.path, "src/app")) &&
        !TRANSITION_IMPORTERS_ALLOWED.has(source.path) &&
        importsTransition(source.text),
    ).map((s) => s.path);
    expect(offenders).toEqual([]);
    const route = SOURCES.find((source) => source.path === "src/app/api/appointments/[id]/transitions/route.ts");
    expect(route && importsTransition(route.text), "the allow-listed route really imports transition.ts").toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The scanners themselves (the mutation check, kept as a test): each violation is caught, each
// legitimate form is not.
// ---------------------------------------------------------------------------------------------

describe("scanner fixtures", () => {
  it("statusLiterals finds a status literal but not comments, entity types or model names", () => {
    expect(statusLiterals(`const s = "Ready";`)).toEqual(["Ready"]);
    expect(statusLiterals(`if (x === 'CheckIn' || y === \`Paid\`) {}`)).toEqual(["CheckIn", "Paid"]);
    expect(statusLiterals(`// "Ready" is the payable status\n/* "Paid" */ const ok = 1;`)).toEqual([]);
    expect(statusLiterals(`newAuditEntry({ entityType: "Appointment", entityId })`)).toEqual([]);
    expect(statusLiterals(`{ model: "Appointment", ref: 'Appointment' }`)).toEqual([]);
    expect(statusLiterals(`mongoose.models.Appointment ?? model("Appointment", schema); models["Appointment"]`)).toEqual([]);
    expect(statusLiterals(`const status = "Appointment";`)).toEqual(["Appointment"]);
    expect(statusLiterals(`label = "Ready for payment"`)).toEqual([]);
  });

  it("importsEdges finds EDGES imports (named, multi-line, namespace) and ignores other imports", () => {
    expect(importsEdges(`import { EDGES } from "@/server/state-machine/edges";`)).toBe(true);
    expect(importsEdges(`import {\n  edgesFrom,\n  EDGES,\n} from "@/server/state-machine/edges";`)).toBe(true);
    expect(importsEdges(`import * as edges from "./edges";`)).toBe(true);
    expect(importsEdges(`import { findEdge } from "@/server/state-machine/edges";`)).toBe(false);
    expect(importsEdges(`import type { EDGES } from "@/server/state-machine/edges";`)).toBe(false);
    expect(importsEdges(`// import { EDGES } from "@/server/state-machine/edges";`)).toBe(false);
  });

  it("importsTransition finds value imports of transition.ts only", () => {
    expect(importsTransition(`import { transitionAppointment } from "@/server/state-machine/transition";`)).toBe(true);
    expect(importsTransition(`import type { X } from "@/server/state-machine/transition";`)).toBe(false);
    expect(importsTransition(`import { snapshotOf } from "@/server/state-machine/snapshot";`)).toBe(false);
  });

  it("statusWrites finds status keys in creates, inserts, updates and $set", () => {
    const via = (source: string) => statusWrites(source).map((write) => `${write.via}:${write.value}`);
    expect(via(`await Appointment.create({ petId, status: STATUS.APPOINTMENT });`)).toEqual(["create:STATUS.APPOINTMENT"]);
    expect(via(`await Appointment.create({ petId, status });`)).toEqual(["create:status"]);
    expect(via(`await Appointment.insertMany([{ petId, status: "Ready" }, { petId }]);`)).toEqual(["insertMany:\"Ready\""]);
    expect(via(`await Appointment.collection.insertOne({ "status": 'Paid' })`)).toEqual([`insertOne:'Paid'`]);
    expect(via(`Appointment.updateOne({ _id }, { $set: { status: to } })`)).toEqual(["$set:to"]);
    expect(via(`Appointment.updateOne({ _id }, { status: to })`)).toEqual(["updateOne:to"]);
    expect(via(`Appointment.findOneAndUpdate({ _id }, { $set: { status: to }, $inc: { version: 1 } })`)).toContain("$set:to");
    expect(via(`commitAudited({ filter: { _id }, update: { status: next, $inc: { version: 1 } } })`)).toEqual(["update:next"]);
    expect(via(`doc.set({ $set: { "status": "Closed" } })`)).toEqual([`$set:"Closed"`]);
  });

  it("statusWrites does not flag filters, reads or schema definitions", () => {
    const writes = (source: string) => statusWrites(source);
    expect(writes(`Appointment.findOne({ _id, status: { $in: [...LINE_ITEM_EDITABLE] } })`)).toEqual([]);
    expect(writes(`Appointment.findOneAndUpdate({ _id, status: PAYABLE }, { $inc: { version: 1 } })`)).toEqual([]);
    expect(writes(`Appointment.findOneAndUpdate({ $and: [a, { status: { $in: [...X] } }] }, { ...change, $inc: { version: 1 } })`)).toEqual([]);
    expect(writes(`commitAudited({ model, filter: { _id: id, version, status: { $nin: [...TERMINAL] } }, update: { $inc: { version: 1 } } })`)).toEqual([]);
    expect(writes(`and.push({ status: query.status }); Appointment.exists({ ownerId, status: { $nin: [...TERMINAL] } })`)).toEqual([]);
    expect(writes(`status: { type: String, enum: STATUSES, default: STATUS.APPOINTMENT }`)).toEqual([]);
    expect(writes(`const view = { status: record.status as AppointmentStatus };`)).toEqual([]);
    expect(writes(`Pet.create({ name, species, notes: { status: "x" } })`)).toEqual([]);
    expect(writes(`// await Appointment.create({ status: "Ready" })`)).toEqual([]);
  });
});
