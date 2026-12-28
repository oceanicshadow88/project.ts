import request from 'supertest';
import httpStatus from 'http-status';
import app from '../setup/app';
import SprintBuilder from './builders/sprintBuilder';
import SprintTicketBuilder from './builders/sprintTicketBuilder';

const ticketId = (t) => (t.id ?? t._id).toString();
const idsOf = (tickets) => tickets.map(ticketId).sort();

const getBoardTickets = (sprintId, query = '') =>
  request(app.application).get(`/api/v2/sprints/${sprintId}/tickets${query}`);

// Seeds one sprint with tickets of each priority, plus one ticket with no priority set
// (model default is "Medium") and one High ticket in a different sprint.
const seedBoard = async () => {
  const sprint = await new SprintBuilder().save();
  const otherSprint = await new SprintBuilder().save();

  const make = (title, priority, s = sprint) => {
    const builder = new SprintTicketBuilder().withTitle(title).inSprint(s);
    if (priority) builder.withPriority(priority);
    return builder.save();
  };

  const highest = await make('Highest ticket', 'Highest');
  const high1 = await make('High ticket one', 'High');
  const high2 = await make('High ticket two', 'High');
  const medium = await make('Medium ticket', 'Medium');
  const defaultPriority = await make('Default priority ticket', null);
  const low = await make('Low ticket', 'Low');
  const lowest = await make('Lowest ticket', 'Lowest');
  const otherSprintHigh = await make('High ticket other sprint', 'High', otherSprint);

  return {
    sprint,
    tickets: { highest, high1, high2, medium, defaultPriority, low, lowest, otherSprintHigh },
    allInSprint: [highest, high1, high2, medium, defaultPriority, low, lowest],
  };
};

describe('Board tickets priority filter (PRO-21)', () => {
  describe('AC1: selecting a priority shows only matching tickets', () => {
    it('priority=High returns only the High tickets of the sprint', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=High').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf([tickets.high1, tickets.high2]));
      res.body.forEach((t) => expect(t.priority).toBe('High'));
    });

    it('priority=Medium returns Medium tickets, including tickets with the default priority', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=Medium').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf([tickets.medium, tickets.defaultPriority]));
      res.body.forEach((t) => expect(t.priority).toBe('Medium'));
    });

    it('priority=Low returns only the Low tickets (not Lowest)', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=Low').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf([tickets.low]));
    });

    it('returns an empty list when no ticket in the sprint has the selected priority', async () => {
      const sprint = await new SprintBuilder().save();
      await new SprintTicketBuilder().withTitle('only medium').withPriority('Medium').inSprint(sprint).save();

      const res = await getBoardTickets(sprint._id, '?priority=High').expect(httpStatus.OK);

      expect(res.body).toEqual([]);
    });

    it('does not leak matching tickets from other sprints', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=High').expect(httpStatus.OK);

      expect(idsOf(res.body)).not.toContain(ticketId(tickets.otherSprintHigh));
    });

    it('combines with the existing title filter (both must match)', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=High&title=two').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf([tickets.high2]));
    });
  });

  describe('AC2: selecting "All" shows all tickets', () => {
    it('priority=All returns every ticket in the sprint', async () => {
      const { sprint, allInSprint } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=All').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf(allInSprint));
    });

    it('priority=All still respects other filters (title)', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=All&title=High ticket').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf([tickets.high1, tickets.high2]));
    });
  });

  describe('AC3: default behavior remains unchanged', () => {
    it('no priority parameter returns every ticket in the sprint', async () => {
      const { sprint, allInSprint } = await seedBoard();

      const res = await getBoardTickets(sprint._id).expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf(allInSprint));
    });

    it('no priority parameter gives the same result as priority=All', async () => {
      const { sprint } = await seedBoard();

      const resDefault = await getBoardTickets(sprint._id).expect(httpStatus.OK);
      const resAll = await getBoardTickets(sprint._id, '?priority=All').expect(httpStatus.OK);

      expect(idsOf(resDefault.body)).toEqual(idsOf(resAll.body));
    });

    it('existing title filter without priority still works as before', async () => {
      const { sprint, tickets } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?title=low').expect(httpStatus.OK);

      // case-insensitive substring: "Low ticket" and "Lowest ticket"
      expect(idsOf(res.body)).toEqual(idsOf([tickets.low, tickets.lowest]));
    });

    it('an empty priority parameter does not filter', async () => {
      const { sprint, allInSprint } = await seedBoard();

      const res = await getBoardTickets(sprint._id, '?priority=').expect(httpStatus.OK);

      expect(idsOf(res.body)).toEqual(idsOf(allInSprint));
    });
  });
});
