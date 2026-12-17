import { z } from 'zod';

/** zod -> JSON Schema (draft 2020-12 subset) for tool specs sent to the model. Describes what the caller must SEND. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}
