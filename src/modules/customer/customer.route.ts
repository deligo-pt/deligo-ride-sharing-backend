import { Router, type RequestHandler } from 'express';
import type { CustomerAccountStatus } from '@prisma/client';
import { protect } from '../../middlewares/protect';
import { requireStepUp } from '../../middlewares/stepUp';
import { CustomerController } from './customer.controller';
import { requireCustomer } from './customer.middleware';
import { CustomerSchemas, validateBody } from './customer.validation';

/**
 * Customer self-service, mounted at /customers. Ownership of an address or a contact is enforced by
 * the service, which answers 404 for another Customer's id.
 */
const router: Router = Router();

const customer = (...statuses: CustomerAccountStatus[]): RequestHandler[] => [
  ...protect({ roles: ['CUSTOMER'], ownership: 'NONE' }),
  requireCustomer(statuses, { required: true }),
];
const read = customer('ACTIVE', 'SUSPENDED', 'DEACTIVATED');
const write = customer('ACTIVE');
const stepUp = requireStepUp('ACCOUNT_SECURITY_CHANGE');

const profileBody = validateBody(CustomerSchemas.profileUpdate, 'CUSTOMER_PROFILE_INVALID');
const addressBody = (schema: 'addressCreate' | 'addressUpdate') =>
  validateBody(CustomerSchemas[schema], 'CUSTOMER_PROFILE_INVALID');
const contactBody = (schema: 'contactCreate' | 'contactUpdate') =>
  validateBody(CustomerSchemas[schema], 'CUSTOMER_PROFILE_INVALID');

router.get('/me', read, CustomerController.getMe);
router.patch('/me', write, profileBody, CustomerController.updateMe);
router.get('/me/readiness', read, CustomerController.readiness);

router.get('/me/addresses', read, CustomerController.listAddresses);
router.post('/me/addresses', write, addressBody('addressCreate'), CustomerController.createAddress);
router.get('/me/addresses/:addressId', read, CustomerController.getAddress);
router.patch(
  '/me/addresses/:addressId',
  write,
  addressBody('addressUpdate'),
  CustomerController.updateAddress,
);
router.delete('/me/addresses/:addressId', write, CustomerController.deleteAddress);
router.post('/me/addresses/:addressId/default', write, CustomerController.setDefaultAddress);

router.get('/me/emergency-contacts', read, CustomerController.listContacts);
router.post(
  '/me/emergency-contacts',
  write,
  contactBody('contactCreate'),
  CustomerController.createContact,
);
router.patch(
  '/me/emergency-contacts/:contactId',
  write,
  contactBody('contactUpdate'),
  CustomerController.updateContact,
);
router.delete('/me/emergency-contacts/:contactId', write, CustomerController.deleteContact);
router.post(
  '/me/emergency-contacts/:contactId/primary',
  write,
  CustomerController.setPrimaryContact,
);

router.get('/me/preferences', read, CustomerController.getPreferences);
router.patch(
  '/me/preferences',
  write,
  validateBody(CustomerSchemas.preferencesUpdate, 'CUSTOMER_PREFERENCE_INVALID'),
  CustomerController.updatePreferences,
);

router.get('/me/deactivation-check', write, CustomerController.deactivationCheck);
router.post(
  '/me/deactivate',
  write,
  stepUp,
  validateBody(CustomerSchemas.deactivate, 'CUSTOMER_PROFILE_INVALID'),
  CustomerController.deactivate,
);
router.post(
  '/me/reactivate',
  customer('DEACTIVATED'),
  stepUp,
  validateBody(CustomerSchemas.reactivate, 'CUSTOMER_PROFILE_INVALID'),
  CustomerController.reactivate,
);

export const customerRouter = router;
