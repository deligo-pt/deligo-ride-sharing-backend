import { Router } from 'express';
import { authenticate } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { SupportController } from './support.controller';
import { SupportValidation } from './support.validation';
import { adminRoute } from '../../middlewares/protect';
import { requirePermissionForAdmins } from '../../middlewares/adminPermission';
import { requireCustomerFor } from '../customer/customer.middleware';

const router: Router = Router();

router.post(
  '/emergency-contacts',
  authenticate,
  validateRequest(SupportValidation.addEmergencyContact),
  SupportController.addEmergencyContact,
);
router.get('/emergency-contacts', authenticate, SupportController.getEmergencyContacts);

router.post(
  '/tickets',
  authenticate,
  requireCustomerFor('OPEN_SUPPORT_REQUEST'),
  validateRequest(SupportValidation.createTicket),
  SupportController.createTicket,
);
router.get(
  '/tickets',
  authenticate,
  requirePermissionForAdmins('admin:support-ticket:view'),
  validateRequest(SupportValidation.listTickets),
  SupportController.listTickets,
);

router.post(
  '/tickets/:id/messages',
  authenticate,
  requirePermissionForAdmins('admin:support-ticket:update'),
  validateRequest(SupportValidation.addTicketMessage),
  SupportController.addTicketMessage,
);

router.patch(
  '/admin/tickets/:id',
  ...adminRoute('admin:support-ticket:update'),
  validateRequest(SupportValidation.updateTicket),
  SupportController.updateTicket,
);

export const supportRouter = router;
