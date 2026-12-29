import request from 'supertest';
import app from '../setup/app';
import SprintBuilder from './builders/sprintBuilder';
import TicketBuilder from './builders/ticketBuilder';

// PRO-21: filter board tickets by priority via GET /api/v2/sprints/:sprintId/tickets?priority=...

const ticketsUrl = (sprintId) => `/api/v2/sprints/${sprintId}/tickets`;

const saveTicketInSprint = async (sprint, title, priority) => {
  const builder = new TicketBuilder().withTitle(title);
  if (priority) {
    builder.withPriority(priority);
  }
  // the ticket model stores the sprint reference in `sprint`
  builder.properties.sprint = sprint._id;
  return builder.save();
};

const titlesOf = (res) => res.body.map((t) => t.title).sort();

describe('Board tickets priority filter (PRO-21)', () => {
  let sprint;
  let otherSprint;

  beforeEach(async () => {
    sprint = await new SprintBuilder().withName('Board sprint').save();
    otherSprint = await new SprintBuilder().withName('Other sprint').save();

    await saveTicketInSprint(sprint, 'High A', 'High');
    await saveTicketInSprint(sprint, 'High B', 'High');
    await saveTicketInSprint(sprint, 'Medium A', 'Medium');
    await saveTicketInSprint(sprint, 'Default priority', undefined); // defaults to Medium
    await saveTicketInSprint(sprint, 'Low A', 'Low');
    await saveTicketInSprint(sprint, 'Highest A', 'Highest');
    await saveTicketInSprint(sprint, 'Lowest A', 'Lowest');

    // same priority but different sprint: must never leak into this board
    await saveTicketInSprint(otherSprint, 'Other sprint High', 'High');
  });

  const ALL_TITLES = [
    'Default priority',
    'High A',
    'High B',
    'Highest A',
    'Low A',
    'Lowest A',
    'Medium A',
  ].sort();

  it('returns only High tickets when priority=High', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'High' });

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(['High A', 'High B']);
    res.body.forEach((t) => expect(t.priority).toBe('High'));
  });

  it('returns only Medium tickets (including default-priority tickets) when priority=Medium', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'Medium' });

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(['Default priority', 'Medium A']);
    res.body.forEach((t) => expect(t.priority).toBe('Medium'));
  });

  it('returns only Low tickets when priority=Low', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'Low' });

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(['Low A']);
    res.body.forEach((t) => expect(t.priority).toBe('Low'));
  });

  it('does not treat High as a substring match (Highest is excluded from High)', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'High' });

    expect(titlesOf(res)).not.toContain('Highest A');
  });

  it('does not treat Low as a substring match (Lowest is excluded from Low)', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'Low' });

    expect(titlesOf(res)).not.toContain('Lowest A');
  });

  it('keeps tickets scoped to the requested sprint when filtering by priority', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'High' });

    expect(titlesOf(res)).not.toContain('Other sprint High');

    const otherRes = await request(app.application)
      .get(ticketsUrl(otherSprint._id))
      .query({ priority: 'High' });
    expect(otherRes.statusCode).toBe(200);
    expect(titlesOf(otherRes)).toEqual(['Other sprint High']);
  });

  it('returns an empty list when no ticket in the sprint matches the priority', async () => {
    const res = await request(app.application)
      .get(ticketsUrl(otherSprint._id))
      .query({ priority: 'Low' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('"All" (no priority param, as the frontend sends) returns every ticket in the sprint', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id));

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(ALL_TITLES);
  });

  it('"All" sent literally as priority=all returns every ticket in the sprint', async () => {
    const res = await request(app.application).get(ticketsUrl(sprint._id)).query({ priority: 'all' });

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(ALL_TITLES);
  });

  it('switching from a priority back to All restores the full list', async () => {
    const filtered = await request(app.application)
      .get(ticketsUrl(sprint._id))
      .query({ priority: 'Low' });
    expect(titlesOf(filtered)).toEqual(['Low A']);

    const all = await request(app.application).get(ticketsUrl(sprint._id));
    expect(titlesOf(all)).toEqual(ALL_TITLES);
  });

  it('combines the priority filter with the existing title filter', async () => {
    const res = await request(app.application)
      .get(ticketsUrl(sprint._id))
      .query({ priority: 'High', title: 'B' });

    expect(res.statusCode).toBe(200);
    expect(titlesOf(res)).toEqual(['High B']);
  });
});
