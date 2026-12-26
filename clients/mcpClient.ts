// Connects to the TechScrum MCP server (POST /mcp on the backend) and calls its tools.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import dotenv from 'dotenv';
import { resolve } from 'node:path';

// MCP_SERVER_URL and MCP_TOKEN come from the root .env.
dotenv.config({ path: resolve(__dirname, '../.env') });

export interface Ticket {
  key: string;
  title: string;
  type: string | null;
  status: string | null;
  priority: string | null;
  assignee: string | null;
  reporter: string | null;
  storyPoint: number | null;
  dueAt: string | null;
  description: string;
}

export async function connectMcpClient() {
  const url = process.env.MCP_SERVER_URL;
  const token = process.env.MCP_TOKEN;
  if (!url || !token) {
    throw new Error('Set MCP_SERVER_URL and MCP_TOKEN in the root .env');
  }

  const client = new Client({ name: 'adlc-workflow', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));

  const callTool = async <T>(name: string, args: Record<string, string>): Promise<T> => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent) {
      const message = result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
      throw new Error(`MCP tool ${name} failed: ${message}`);
    }
    return result.structuredContent as T;
  };

  return {
    getTicket: (ticketKey: string) => callTool<Ticket>('get_ticket', { ticketKey }),
    updateTicketStatus: (ticketKey: string, status: string) =>
      callTool<{ key: string; status: string }>('update_ticket_status', { ticketKey, status }),
    close: () => client.close(),
  };
}
