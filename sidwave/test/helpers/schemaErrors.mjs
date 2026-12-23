// A validator for the draft 2020-12 keywords that sidwave.schema.json uses. The repository has no JSON Schema
// validator dependency; an unknown keyword throws instead of being ignored, so the schema cannot grow a keyword that
// this validator silently skips.

const ANNOTATIONS = new Set(["$schema", "$id", "$comment", "$defs", "title", "description", "default"]);

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Returns `errors(value)`: the errors of `value` against `start` (default `root`) as "<path>: <keyword>" strings, empty
 * when valid. `$ref` pointers resolve in `root`.
 */
export function schemaValidator(root, start = root) {
  const resolvePointer = (ref) => {
    if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
    return ref.slice(2).split("/").reduce((node, key) => {
      const next = node[key.replace(/~1/g, "/").replace(/~0/g, "~")];
      if (next === undefined) throw new Error(`unresolved ${ref}`);
      return next;
    }, root);
  };
  function schemaErrors(schema, value, path = "$") {
    if (schema === true) return [];
    if (schema === false) return [`${path}: false`];
    const errors = [];
    const fail = (keyword) => errors.push(`${path}: ${keyword}`);
    const isObject = typeOf(value) === "object";
    const sub = (s, v = value, p = path) => schemaErrors(s, v, p);
    for (const [keyword, arg] of Object.entries(schema)) {
      if (ANNOTATIONS.has(keyword)) continue;
      switch (keyword) {
        case "$ref": errors.push(...sub(resolvePointer(arg))); break;
        case "type": { const t = typeOf(value); if (![arg].flat().some((x) => x === t || (x === "number" && t === "integer"))) fail("type"); break; }
        case "enum": if (!arg.some((x) => equal(x, value))) fail("enum"); break;
        case "const": if (!equal(arg, value)) fail("const"); break;
        case "minimum": if (typeof value === "number" && value < arg) fail(keyword); break;
        case "maximum": if (typeof value === "number" && value > arg) fail(keyword); break;
        case "exclusiveMinimum": if (typeof value === "number" && value <= arg) fail(keyword); break;
        case "exclusiveMaximum": if (typeof value === "number" && value >= arg) fail(keyword); break;
        case "minLength": if (typeof value === "string" && [...value].length < arg) fail(keyword); break;
        case "maxLength": if (typeof value === "string" && [...value].length > arg) fail(keyword); break;
        case "pattern": if (typeof value === "string" && !new RegExp(arg, "u").test(value)) fail(keyword); break;
        case "minItems": if (Array.isArray(value) && value.length < arg) fail(keyword); break;
        case "maxItems": if (Array.isArray(value) && value.length > arg) fail(keyword); break;
        case "uniqueItems": if (arg && Array.isArray(value) && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) fail(keyword); break;
        case "items": if (Array.isArray(value)) value.forEach((item, i) => errors.push(...sub(arg, item, `${path}[${i}]`))); break;
        case "required": if (isObject) for (const key of arg) if (!(key in value)) fail(`required ${key}`); break;
        case "minProperties": if (isObject && Object.keys(value).length < arg) fail(keyword); break;
        case "maxProperties": if (isObject && Object.keys(value).length > arg) fail(keyword); break;
        case "properties": if (isObject) for (const [key, s] of Object.entries(arg)) if (key in value) errors.push(...sub(s, value[key], `${path}.${key}`)); break;
        case "additionalProperties":
          if (isObject) for (const key of Object.keys(value)) if (!(schema.properties && key in schema.properties)) errors.push(...sub(arg, value[key], `${path}.${key}`));
          break;
        case "multipleOf": if (typeof value === "number" && !Number.isInteger(value / arg)) fail(`multipleOf ${arg}`); break;
        case "propertyNames": if (isObject) for (const key of Object.keys(value)) errors.push(...sub(arg, key, `${path}.${key}`)); break;
        case "dependentRequired": if (isObject) for (const [key, needs] of Object.entries(arg)) if (key in value) for (const need of needs) if (!(need in value)) fail(`dependentRequired ${need}`); break;
        case "dependentSchemas": if (isObject) for (const [key, s] of Object.entries(arg)) if (key in value) errors.push(...sub(s)); break;
        case "allOf": for (const s of arg) errors.push(...sub(s)); break;
        case "anyOf": if (!arg.some((s) => sub(s).length === 0)) fail("anyOf"); break;
        case "oneOf": { const n = arg.filter((s) => sub(s).length === 0).length; if (n !== 1) fail(`oneOf (${n} match)`); break; }
        case "not": if (sub(arg).length === 0) fail("not"); break;
        case "if": {
          const branch = sub(arg).length === 0 ? schema.then : schema.else;
          if (branch !== undefined) errors.push(...sub(branch));
          break;
        }
        case "then": case "else": break;
        default: throw new Error(`schemaErrors does not implement ${keyword}`);
      }
    }
    return errors;
  }
  return (value) => schemaErrors(start, value);
}
