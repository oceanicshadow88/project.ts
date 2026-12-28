import TicketBuilder from './ticketBuilder';

// TicketBuilder.withSprint sets `sprintId`, which is not a field on the ticket model.
// This builder sets the real `sprint` field so the ticket shows up on the sprint board.
export default class SprintTicketBuilder extends TicketBuilder {
  inSprint(sprint) {
    this.properties.sprint = sprint._id || sprint;
    return this;
  }
}
