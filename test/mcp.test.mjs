import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const paths = {
  leftCsv: 'examples/year-mismatch-left.csv',
  rightCsv: 'examples/year-mismatch-right.csv',
};

async function connect(t) {
  const client = new Client({ name: 'apples-to-oranges-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['dist-core/mcp.js'], stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}

test('MCP stdio advertises both tools and audits real CSV files', async (t) => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ['audit_table_join', 'safe_join']);
  const result = await client.callTool({ name: 'audit_table_join', arguments: paths });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.version, 1);
  const flag = result.structuredContent.flags.find(({ code }) => code === 'year_mismatch');
  assert.deepEqual(flag.rows, { left: [1], right: [2] });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});

test('MCP safe_join refuses without choices and returns three artifacts with a shared year', async (t) => {
  const client = await connect(t);
  const call = (args) => client.callTool({ name: 'safe_join', arguments: args });
  const blocked = await call(paths);
  assert.equal(blocked.structuredContent.status, 'blocked');
  assert.equal(blocked.structuredContent.artifacts, undefined);
  const response = await call({ ...paths, choices: { restrictYear: 2021 } });
  const joined = response.structuredContent;
  assert.equal(joined.status, 'joined');
  assert.equal(joined.joinedRowCount, 1);
  assert.match(joined.artifacts.csv, /Exampleia,2021/);
  assert.match(joined.artifacts.sql, /WITH "verified"/);
  assert.match(joined.artifacts.python, /def main\(\)/);
});

test('MCP accepts local sidecars and reports a missing source as a tool error', async (t) => {
  const client = await connect(t);
  const csv = 'examples/explicit-metadata.csv';
  const sidecar = 'examples/explicit-metadata.json';
  const result = await client.callTool({
    name: 'audit_table_join', arguments: { leftCsv: csv, rightCsv: csv, leftMetadata: sidecar, rightMetadata: sidecar },
  });
  assert.deepEqual(result.structuredContent.flags, []);
  const error = await client.callTool({
    name: 'audit_table_join', arguments: { leftCsv: 'examples/does-not-exist.csv', rightCsv: csv },
  });
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /ENOENT/);
});
