/**
 * Writes the tool list for the hosted MCP server (repo menopixels-mcp), which answers with it before an editor is open.
 *   npx tsx scripts/mcp-tools.ts ../menopixels-mcp/src/tools.json
 */
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { REMOTE_GUIDE } from "../mcp/guide";
import { remoteTools } from "../src/components/remoteAgent";

const tools = remoteTools().map(({ name, description, shape, readOnly }) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(shape).strict(), { io: "input" });
  return { name, description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false } };
});
const target = process.argv[2];
if (!target) throw new Error("Say where to write the file");
writeFileSync(target, JSON.stringify({ instructions: REMOTE_GUIDE, tools }, null, 1) + "\n");
console.log(`${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
