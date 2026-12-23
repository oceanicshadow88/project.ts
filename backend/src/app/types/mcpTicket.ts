export type McpTicket = {
  key: string;
  title: string;
  type: string | null; // type name, e.g. "Story"
  status: string | null; // status name, e.g. "to do"
  priority: string | null;
  assignee: string | null; // user name
  reporter: string | null;
  storyPoint: number | null;
  dueAt: Date | null;
  description: string;
};
