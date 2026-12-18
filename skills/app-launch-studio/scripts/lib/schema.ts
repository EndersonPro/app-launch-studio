/**
 * A small schema language: one definition gives both runtime validation (with defaults)
 * and the published JSON Schema. It covers only what our config files need.
 */

export type Spec =
  | { kind: "string"; description?: string; enum?: readonly string[]; pattern?: string; minLength?: number; default?: string }
  | { kind: "number"; description?: string; min?: number; max?: number; integer?: boolean; default?: number }
  | { kind: "boolean"; description?: string; const?: boolean; default?: boolean }
  /** Seconds (a number in [min, max]) or a named moment (a string matching `pattern`). */
  | { kind: "moment"; description?: string; min: number; max: number; pattern: string }
  | { kind: "array"; description?: string; items: Spec; minItems?: number; maxItems?: number; uniqueBy?: string; default?: readonly unknown[] }
  | { kind: "record"; description?: string; values: Spec; keyPattern?: string }
  | {
      kind: "object";
      description?: string;
      properties: Record<string, Spec>;
      required?: readonly string[];
      /** Extra JSON Schema keywords (for rules the validator enforces in code, such as if/then). */
      jsonSchemaExtra?: Record<string, unknown>;
    };

/** Keys that could reach Object.prototype if copied into a plain object. */
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface Issue {
  path: string;
  message: string;
}

/**
 * Validates `value` and returns a copy with defaults filled in. Unknown object keys are
 * issues: a typo in a config file should not be silently ignored. A key that is present
 * with a null value is an error, as in the JSON Schema; only absent keys get defaults.
 */
export function validate(spec: Spec, value: unknown, path = "$"): { value: unknown; issues: Issue[] } {
  const issues: Issue[] = [];
  const out = walk(spec, value, path, issues);
  return { value: out, issues };
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function walk(spec: Spec, value: unknown, path: string, issues: Issue[]): unknown {
  const fail = (message: string) => {
    issues.push({ path, message });
    return value;
  };
  switch (spec.kind) {
    case "string": {
      if (typeof value !== "string") return fail(`expected a string, got ${typeName(value)}`);
      if (spec.enum && !spec.enum.includes(value)) return fail(`must be one of: ${spec.enum.join(", ")}`);
      if (spec.minLength !== undefined && value.length < spec.minLength) return fail(`must have at least ${spec.minLength} characters`);
      if (spec.pattern && !new RegExp(spec.pattern).test(value)) return fail(`does not match ${spec.pattern}`);
      return value;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return fail(`expected a number, got ${typeName(value)}`);
      if (spec.integer && !Number.isInteger(value)) return fail("must be an integer");
      if (spec.min !== undefined && value < spec.min) return fail(`must be >= ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) return fail(`must be <= ${spec.max}`);
      return value;
    }
    case "moment": {
      if (typeof value === "number" && Number.isFinite(value)) {
        if (value < spec.min) return fail(`must be >= ${spec.min}`);
        if (value > spec.max) return fail(`must be <= ${spec.max}`);
        return value;
      }
      if (typeof value === "string") {
        if (!new RegExp(spec.pattern).test(value)) return fail(`expected seconds or a mark (name, name+seconds, name-seconds), got "${value}"`);
        return value;
      }
      return fail(`expected seconds or a mark name, got ${typeName(value)}`);
    }
    case "boolean": {
      if (typeof value !== "boolean") return fail(`expected true or false, got ${typeName(value)}`);
      if (spec.const !== undefined && value !== spec.const) return fail(`must be ${spec.const}`);
      return value;
    }
    case "array": {
      if (!Array.isArray(value)) return fail(`expected a list, got ${typeName(value)}`);
      if (spec.minItems !== undefined && value.length < spec.minItems) return fail(`needs at least ${spec.minItems} item(s)`);
      if (spec.maxItems !== undefined && value.length > spec.maxItems) return fail(`takes at most ${spec.maxItems} item(s)`);
      const items = value.map((item, i) => walk(spec.items, item, `${path}[${i}]`, issues));
      if (spec.uniqueBy) {
        const key = spec.uniqueBy;
        const seen = new Set<unknown>();
        items.forEach((item, i) => {
          const v = (item as Record<string, unknown> | null)?.[key];
          if (v === undefined) return;
          if (seen.has(v)) issues.push({ path: `${path}[${i}].${key}`, message: `duplicate ${key} "${String(v)}"` });
          seen.add(v);
        });
      }
      return items;
    }
    case "record": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(`expected a mapping, got ${typeName(value)}`);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (RESERVED_KEYS.has(k)) {
          issues.push({ path: `${path}.${k}`, message: "reserved key" });
          continue;
        }
        if (spec.keyPattern && !new RegExp(spec.keyPattern).test(k)) issues.push({ path: `${path}.${k}`, message: `key does not match ${spec.keyPattern}` });
        out[k] = walk(spec.values, v, `${path}.${k}`, issues);
      }
      return out;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(`expected a mapping, got ${typeName(value)}`);
      const input = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input)) {
        if (!Object.hasOwn(spec.properties, key)) issues.push({ path: `${path}.${key}`, message: "unknown key" });
      }
      for (const [key, child] of Object.entries(spec.properties)) {
        const childPath = `${path}.${key}`;
        if (!Object.hasOwn(input, key) || input[key] === undefined) {
          if (spec.required?.includes(key)) issues.push({ path: childPath, message: "is required" });
          else if ("default" in child && child.default !== undefined) out[key] = Array.isArray(child.default) ? [...child.default] : child.default;
          else if (child.kind === "object" && !child.required?.length) out[key] = walk(child, {}, childPath, issues);
          continue;
        }
        out[key] = walk(child, input[key], childPath, issues);
      }
      return out;
    }
  }
}

/** JSON Schema (draft 2020-12) for a spec. */
export function toJsonSchema(spec: Spec): Record<string, unknown> {
  const base: Record<string, unknown> = spec.description ? { description: spec.description } : {};
  switch (spec.kind) {
    case "string":
      return {
        ...base,
        type: "string",
        ...(spec.enum ? { enum: [...spec.enum] } : {}),
        ...(spec.pattern ? { pattern: spec.pattern } : {}),
        ...(spec.minLength !== undefined ? { minLength: spec.minLength } : {}),
        ...(spec.default !== undefined ? { default: spec.default } : {}),
      };
    case "number":
      return {
        ...base,
        type: spec.integer ? "integer" : "number",
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
        ...(spec.default !== undefined ? { default: spec.default } : {}),
      };
    case "moment":
      return { ...base, oneOf: [{ type: "number", minimum: spec.min, maximum: spec.max }, { type: "string", pattern: spec.pattern }] };
    case "boolean":
      return {
        ...base,
        type: "boolean",
        ...(spec.const !== undefined ? { const: spec.const } : {}),
        ...(spec.default !== undefined ? { default: spec.default } : {}),
      };
    case "array":
      return {
        ...base,
        type: "array",
        items: toJsonSchema(spec.items),
        ...(spec.minItems !== undefined ? { minItems: spec.minItems } : {}),
        ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
        ...(spec.default !== undefined ? { default: [...spec.default] } : {}),
      };
    case "record":
      return {
        ...base,
        type: "object",
        ...(spec.keyPattern ? { propertyNames: { pattern: spec.keyPattern } } : {}),
        additionalProperties: toJsonSchema(spec.values),
      };
    case "object":
      return {
        ...base,
        type: "object",
        properties: Object.fromEntries(Object.entries(spec.properties).map(([k, v]) => [k, toJsonSchema(v)])),
        ...(spec.required?.length ? { required: [...spec.required] } : {}),
        additionalProperties: false,
        ...spec.jsonSchemaExtra,
      };
  }
}
