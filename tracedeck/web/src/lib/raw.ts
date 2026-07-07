/** Narrow helpers for reading fields out of DashEvent.raw (z.unknown()).
 *  Never assume shape beyond what adapter-schema.md documents; every reader
 *  returns null rather than throwing on an unexpected shape. */

export function readObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function toolUseIdOf(raw: unknown): string | null {
  const obj = readObject(raw);
  return obj ? readString(obj.tool_use_id) : null;
}

export function durationMsOf(raw: unknown): number | null {
  const obj = readObject(raw);
  return obj ? readNumber(obj.duration_ms) : null;
}

export function isErrorOf(raw: unknown): boolean {
  const obj = readObject(raw);
  if (!obj) return false;
  if (readBool(obj.is_error)) return true;
  const response = readObject(obj.tool_response);
  return response ? Boolean(readBool(response.is_error)) : false;
}

export function toolInputOf(raw: unknown): Record<string, unknown> | null {
  const obj = readObject(raw);
  return obj ? readObject(obj.tool_input) : null;
}

export function toolParamPreview(toolName: string | null, raw: unknown): string {
  const input = toolInputOf(raw);
  if (!input) return "";
  if (toolName === "Read" || toolName === "Write" || toolName === "Edit") {
    return readString(input.file_path) ?? "";
  }
  if (toolName === "Bash") {
    return readString(input.command) ?? "";
  }
  if (toolName === "Task") {
    return readString(input.description) ?? readString(input.subagent_type) ?? "";
  }
  const firstKey = Object.keys(input)[0];
  if (!firstKey) return "";
  const v = input[firstKey];
  return typeof v === "string" ? v : JSON.stringify(v).slice(0, 80);
}

export function lastAssistantMessageOf(raw: unknown): string | null {
  const obj = readObject(raw);
  return obj ? readString(obj.last_assistant_message) : null;
}

export function thinkingBlocksOf(raw: unknown): Array<{ thinking: string; signature: string | null }> {
  const obj = readObject(raw);
  const message = obj ? readObject(obj.message) : null;
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  const blocks: Array<{ thinking: string; signature: string | null }> = [];
  for (const block of content) {
    const b = readObject(block);
    if (b && b.type === "thinking") {
      blocks.push({ thinking: readString(b.thinking) ?? "", signature: readString(b.signature) });
    }
  }
  return blocks;
}

export function textBlocksOf(raw: unknown): string[] {
  const obj = readObject(raw);
  const message = obj ? readObject(obj.message) : null;
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const block of content) {
    const b = readObject(block);
    if (b && b.type === "text") {
      const t = readString(b.text);
      if (t) texts.push(t);
    }
  }
  return texts;
}

export function attachmentTypeOf(raw: unknown): string | null {
  const obj = readObject(raw);
  const attachment = obj ? readObject(obj.attachment) : null;
  return attachment ? readString(attachment.type) : null;
}
