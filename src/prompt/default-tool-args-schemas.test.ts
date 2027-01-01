import { describe, it, expect } from "vitest";

import { DOCUMENT_FORMATS } from "../tools/os/read-document/extractors/extractor-types.js";
import { DEFAULT_TOOL_DESCRIPTORS } from "./tool-descriptors.js";
import {
  attachDefaultArgsJsonSchema,
  getDefaultArgsJsonSchema,
} from "./default-tool-args-schemas.js";

/**
 * Pin tests for the default JSON Schemas wired into the cloud
 * `native_tools` transport. The shape of these schemas is part of the
 * cloud contract — changing a `required` array or relaxing a `type`
 * silently is exactly the kind of regression that re-introduces the
 * `os.shell.run` silent-arg-drop bug.
 */

describe("default tool argsJsonSchema map", () => {
  it("attaches a schema to every default descriptor that has one registered", () => {
    const missing: string[] = [];
    for (const d of DEFAULT_TOOL_DESCRIPTORS) {
      if (!d.argsJsonSchema) missing.push(d.name);
    }
    // Every default tool ships a schema. `reply` / `finish` are added by
    // the OpenAI adapter separately and are NOT in DEFAULT_TOOL_DESCRIPTORS,
    // so this assertion stays exhaustive.
    expect(missing).toEqual([]);
  });

  it("pins os.shell.run schema shape (four forms, nothing required, args is string[])", () => {
    // `{cmd, args}` runs a command; `{wait}`, `{kill}`, `{jobs}` act on a
    // job the default timeout detached (F47). Nothing can be required at
    // the schema level because each form requires a different key; the
    // tool refuses a call that mixes them or names none.
    const schema = getDefaultArgsJsonSchema("os.shell.run");
    expect(schema).toMatchObject({
      type: "object",
      required: [],
      additionalProperties: false,
    });
    const properties = (schema as { properties: Record<string, unknown> })
      .properties;
    expect(properties.cmd).toEqual({ type: "string" });
    expect(properties.args).toEqual({
      type: "array",
      items: { type: "string" },
    });
    expect(properties.wait).toEqual({ type: "integer" });
    expect(properties.kill).toEqual({ type: "integer" });
    expect(properties.jobs).toEqual({ type: "boolean" });
    expect(properties.keep).toEqual({ type: "boolean" });
  });

  it("pins memory.profile.set schema (key + value required, keywords is string[])", () => {
    const schema = getDefaultArgsJsonSchema("memory.profile.set");
    expect(schema).toMatchObject({
      type: "object",
      required: ["key", "value"],
      additionalProperties: false,
    });
    const properties = (schema as { properties: Record<string, unknown> })
      .properties;
    expect(properties.keywords).toEqual({
      type: "array",
      items: { type: "string" },
    });
  });

  it("pins memory.notes.recall schema (everything optional, scope enum)", () => {
    const schema = getDefaultArgsJsonSchema("memory.notes.recall");
    expect(schema).toMatchObject({
      type: "object",
      required: [],
      additionalProperties: false,
    });
    const properties = (schema as { properties: Record<string, unknown> })
      .properties;
    expect(properties.scope).toEqual({
      type: "string",
      enum: ["project", "all"],
    });
  });

  // ATO-1493: the task schema is closed (`additionalProperties: false`),
  // so a task field `parseDelegateArgs` reads but the schema omits can
  // never be sent under strict schemas or grammar-constrained decoding.
  // `etaSeconds` was such a field.
  it("pins fusion.delegate task schema to every field parseDelegateArgs reads", () => {
    const schema = getDefaultArgsJsonSchema("fusion.delegate") as {
      properties: {
        tasks: {
          items: {
            properties: Record<string, unknown>;
            additionalProperties: boolean;
          };
        };
      };
    };
    const task = schema.properties.tasks.items;
    expect(task.additionalProperties).toBe(false);
    expect(Object.keys(task.properties).sort()).toEqual(
      [
        "id",
        "title",
        "instructions",
        "deliverable",
        "files",
        "requiredOutputs",
        "requiredReads",
        "listingPrerequisites",
        "evidenceInputs",
        "reportFiles",
        "etaSeconds",
        "maxSteps",
        "timeoutMs",
        "role",
        "model",
        "outputTokens",
        "outputLines",
        "profile",
      ].sort(),
    );
    expect(task.properties.etaSeconds).toEqual({
      type: "integer",
      minimum: 1,
    });
  });

  // Issue #185: `paths` was a bare string[] with no upper bound, so
  // neither cloud schema validation nor grammar-constrained decoding
  // could hint the 4-image cap and the model learned it by failing.
  it("pins vision.describe schema (paths capped at maxItems 4)", () => {
    const schema = getDefaultArgsJsonSchema("vision.describe");
    expect(schema).toMatchObject({
      type: "object",
      required: ["prompt"],
      additionalProperties: false,
    });
    const properties = (schema as { properties: Record<string, unknown> })
      .properties;
    expect(properties.paths).toEqual({
      type: "array",
      items: { type: "string" },
      maxItems: 4,
    });
  });

  // Issue #113: `format` was an open string in both the JSON Schema and the
  // stable-prefix argsSchema, so nothing stopped a model emitting the
  // invented `format: "text"` that the issue is about. Both surfaces now
  // carry the closed set, derived from the runtime declaration.
  it("pins os.fs.read_document format as the closed DOCUMENT_FORMATS enum", () => {
    const properties = (
      getDefaultArgsJsonSchema("os.fs.read_document") as {
        properties: Record<string, unknown>;
      }
    ).properties;
    expect(properties.format).toEqual({
      type: "string",
      enum: [
        "pdf",
        "docx",
        "doc",
        "xlsx",
        "rtf",
        "odt",
        "pptx",
        "ods",
        "odp",
        "epub",
        "html",
        "eml",
        "mbox",
        "msg",
        "plain",
      ],
    });
    // Verbatim against the runtime validator, not a second hand-written
    // copy of it — that is the drift this module's header promises to avoid.
    expect((properties.format as { enum: string[] }).enum).toEqual([
      ...DOCUMENT_FORMATS,
    ]);
  });

  it("spells the same closed format set into the read_document argsSchema", () => {
    const descriptor = DEFAULT_TOOL_DESCRIPTORS.find(
      (d) => d.name === "os.fs.read_document",
    );
    expect(descriptor).toBeDefined();
    expect(descriptor!.argsSchema).toContain(
      "format?: 'pdf' | 'docx' | 'doc' | 'xlsx' | 'rtf' | 'odt' | 'pptx' | 'ods' | 'odp' | 'epub' | 'html' | 'eml' | 'mbox' | 'msg' | 'plain'",
    );
    expect(descriptor!.argsSchema).not.toContain("format?: string");
  });

  it("does not leak vision.describe's maxItems onto other string[] schemas", () => {
    const properties = (
      getDefaultArgsJsonSchema("os.shell.run") as {
        properties: Record<string, unknown>;
      }
    ).properties;
    expect(properties.args).not.toHaveProperty("maxItems");
  });

  it("documents the vision.describe image cap in the stable-prefix descriptor", () => {
    const descriptor = DEFAULT_TOOL_DESCRIPTORS.find(
      (d) => d.name === "vision.describe",
    );
    expect(descriptor).toBeDefined();
    // The descriptor array is static and cannot read config, so it
    // documents the DEFAULT with wording that stays true if someone
    // raises `vision.maxImagesPerCall`.
    expect(descriptor!.summary).toContain(
      "at most 4 images per call by default",
    );
    expect(descriptor!.argsSchema).toContain("at most 4 by default");
  });

  it("attachDefaultArgsJsonSchema preserves an explicit override (MCP inputSchema path)", () => {
    const override = {
      type: "object" as const,
      properties: { custom: { type: "string" as const } },
      required: ["custom"],
      additionalProperties: false,
    };
    const result = attachDefaultArgsJsonSchema({
      name: "os.shell.run",
      summary: "shell",
      argsSchema: "{ cmd, args }",
      argsJsonSchema: override as Record<string, unknown>,
    });
    expect(result.argsJsonSchema).toBe(override);
  });

  it("attachDefaultArgsJsonSchema is a no-op for unknown tools", () => {
    const result = attachDefaultArgsJsonSchema({
      name: "this.tool.does.not.exist",
      summary: "x",
      argsSchema: "{}",
    });
    expect(result.argsJsonSchema).toBeUndefined();
  });
});
