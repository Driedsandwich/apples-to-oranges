#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { auditTableJoin, readTable, safeJoin } from './index.js';
import { choicesInput } from './input.js';
import { NAME, SLUG } from './config.js';

const sources = {
  leftCsv: z.string().min(1).describe('Local path to the left CSV'),
  rightCsv: z.string().min(1).describe('Local path to the right CSV'),
  leftMetadata: z.string().min(1).optional().describe('Local path to the left JSON sidecar'),
  rightMetadata: z.string().min(1).optional().describe('Local path to the right JSON sidecar'),
};

async function load(args: z.infer<z.ZodObject<typeof sources>>) {
  return Promise.all([readTable(args.leftCsv, args.leftMetadata), readTable(args.rightCsv, args.rightMetadata)]);
}

async function respond(work: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const data = await work();
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: (error as Error).message }] };
  }
}

const server = new McpServer({ name: SLUG, version: '0.1.0' });
server.registerTool('audit_table_join', {
  description: `Use ${NAME} to audit two local CSVs for place matches, row-level conflicts, and decisions that need review.`,
  inputSchema: sources,
  annotations: { readOnlyHint: true, openWorldHint: false },
}, (args) => respond(async () => auditTableJoin(...await load(args))));

server.registerTool('safe_join', {
  description: `Use ${NAME} to check recorded choices and return joined CSV, DuckDB SQL, and Python once all blockers are resolved.`,
  inputSchema: { ...sources, choices: choicesInput.optional() },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, (args) => respond(async () => safeJoin(...await load(args), args.choices)));

await server.connect(new StdioServerTransport());
