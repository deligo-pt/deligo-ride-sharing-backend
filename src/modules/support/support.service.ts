import type { EmergencyContact } from '@prisma/client';
import { contactNumber, CustomerContactService } from '../customer/customer.contact.service';
import { relationshipOf } from '../customer/customer.relationship';
import { Prisma } from '@prisma/client';
import { isAdminRole } from '../../utils/roles';
import prisma from '../../config/db';
import type {
  AddTicketMessageDto,
  CreateEmergencyContactDto,
  CreateTicketDto,
  ListTicketsQuery,
  UpdateTicketInput,
} from './support.validation';
import { buildPaginationMeta } from '../../types/api.types';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';

/** The response keeps the shape this route has always had. */
const presentEmergencyContact = (row: EmergencyContact) => ({
  id: row.id,
  userId: row.userId,
  name: row.name,
  phoneNumber: contactNumber(row),
  relation: row.relation,
  createdAt: row.createdAt,
});

/**
 * Stored by the Customer module's rules: the number is validated and encrypted, never written in
 * plain text. Other roles may keep contacts too; theirs belong to the User only.
 */
const addEmergencyContact = async (userId: string, dto: CreateEmergencyContactDto) => {
  const customer = await prisma.customerProfile.findFirst({
    where: { userId, user: { role: 'CUSTOMER' } },
    select: { id: true },
  });
  const created = await CustomerContactService.create(
    customer?.id ?? null,
    userId,
    {
      fullName: dto.name.trim(),
      phoneNumber: dto.phoneNumber,
      relationship: relationshipOf(dto.relation),
    },
    { relationText: dto.relation, unattested: true },
  );
  return presentEmergencyContact(
    await prisma.emergencyContact.findUniqueOrThrow({ where: { id: created.contactId } }),
  );
};

const getEmergencyContacts = async (userId: string) => {
  const rows = await prisma.emergencyContact.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(presentEmergencyContact);
};

const createTicket = async (userId: string, dto: CreateTicketDto) => {
  const priority = dto.type === 'SAFETY' ? 'CRITICAL' : (dto.priority ?? 'MEDIUM');

  return prisma.supportTicket.create({
    data: {
      userId,
      subject: dto.subject,
      description: dto.description,
      type: dto.type,
      priority,
      status: 'OPEN',
      rideId: dto.rideId ?? null,
    },
    include: {
      messages: false,
    },
  });
};

const listTickets = async (viewer: { id: string; role: string }, query: ListTicketsQuery) => {
  const { status, priority, page, limit } = query;
  const isAdmin = isAdminRole(viewer.role);

  const where: Prisma.SupportTicketWhereInput = {
    ...(!isAdmin && { userId: viewer.id }),
    ...(status && { status }),
    ...(priority && { priority }),
  };

  const include: Prisma.SupportTicketInclude = isAdmin
    ? {
        user: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
        admin: { select: { id: true, firstName: true, lastName: true, email: true } },
      }
    : { messages: { orderBy: { createdAt: 'asc' } } };

  const [tickets, total] = await prisma.$transaction([
    prisma.supportTicket.findMany({
      where,
      include,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.supportTicket.count({ where }),
  ]);

  return { tickets, meta: buildPaginationMeta(total, page, limit) };
};

const addTicketMessage = async (
  actor: { id: string; role: string },
  ticketId: string,
  dto: AddTicketMessageDto,
) => {
  const isAdmin = isAdminRole(actor.role);

  const ticket = await prisma.supportTicket.findUnique({
    where: { id: ticketId },
    select: { id: true, userId: true, status: true, adminId: true },
  });

  if (!ticket) throw new NotFoundError('Ticket');

  if (!isAdmin && ticket.userId !== actor.id) {
    throw new ForbiddenError('You do not have access to this ticket');
  }

  if (ticket.status === 'RESOLVED' && !isAdmin) {
    throw new BadRequestError('This ticket has been resolved. You cannot add more messages.');
  }

  const savedMessage = await prisma.ticketMessage.create({
    data: {
      ticketId,
      senderId: actor.id,
      message: dto.message,
    },
  });

  const claim = isAdmin && !ticket.adminId;
  if (claim || ticket.status === 'OPEN') {
    await prisma.supportTicket.update({
      where: { id: ticketId },
      data: {
        ...(claim && { adminId: actor.id }),
        ...(ticket.status === 'OPEN' || claim ? { status: 'IN_PROGRESS' as const } : {}),
      },
    });
  }

  if (isAdmin) {
    void NotificationService.dispatch({
      userId: ticket.userId,
      type: 'SYSTEM',
      title: `New reply on Support Ticket #${ticketId.slice(0, 8)}`,
      message: dto.message,
      data: { ticketId, messageId: savedMessage.id },
    }).catch(logNotificationFailure('ticket-reply'));
  }

  return savedMessage;
};

const updateTicket = async (ticketId: string, adminId: string, payload: UpdateTicketInput) => {
  const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId } });

  if (!ticket) {
    throw new NotFoundError('Ticket');
  }

  const dataToUpdate: Prisma.SupportTicketUncheckedUpdateInput = {
    ...payload,
    ...(!ticket.adminId && { adminId }),
  };

  const updated = await prisma.supportTicket.update({
    where: { id: ticketId },
    data: dataToUpdate,
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
      admin: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });

  if (payload.status === 'RESOLVED' && ticket.status !== 'RESOLVED') {
    void NotificationService.dispatch({
      userId: ticket.userId,
      type: 'SYSTEM',
      title: `Support ticket #${ticketId.slice(0, 8)} resolved`,
      message:
        'Your support ticket has been marked as resolved. Reply on the ticket if you still need help.',
      data: { ticketId, status: 'RESOLVED' },
    }).catch(logNotificationFailure('ticket-resolved'));
  }

  return updated;
};

export const SupportService = {
  addEmergencyContact,
  getEmergencyContacts,
  createTicket,
  listTickets,
  addTicketMessage,
  updateTicket,
};
