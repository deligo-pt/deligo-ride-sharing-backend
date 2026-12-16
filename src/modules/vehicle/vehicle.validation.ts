import { z } from 'zod';
import {
  DocumentVerificationStatus,
  VehicleApprovalStatus,
  VehicleClass,
  VehicleDocumentCategory,
  VehicleInspectionType,
  VehicleType,
} from '@prisma/client';
import { storedFileUrlSchema } from '../upload/upload.validation';
import { privateStorageKeySchema } from '../../utils/private-file.util';
import { MAX_VEHICLE_PHOTOS } from './vehicle.constant';

const uuid = (field: string): z.ZodString => z.string().uuid(`${field} must be a valid UUID`);

const isoDate = (field: string): z.ZodString =>
  z
    .string()
    .datetime({ message: `${field} must be a valid ISO 8601 date (e.g. 2030-12-31T00:00:00Z)` });

const optionalIsoDate = (field: string) => isoDate(field).optional();

const plate = z
  .string({ error: 'License plate number is required' })
  .trim()
  .min(1, 'License plate number is required')
  .max(20, 'License plate number cannot exceed 20 characters')
  .transform((value) => value.toUpperCase());

const vin = z
  .string()
  .trim()
  .regex(/^[A-HJ-NPR-Z0-9]{17}$/i, 'VIN must be 17 characters (letters I, O and Q are not allowed)')
  .transform((value) => value.toUpperCase())
  .optional();

const reason = z
  .string({ error: 'A reason is required' })
  .trim()
  .min(3, 'The reason must be at least 3 characters')
  .max(1000, 'The reason cannot exceed 1000 characters');

const optionalReason = z
  .string()
  .trim()
  .min(3, 'The reason must be at least 3 characters')
  .max(1000, 'The reason cannot exceed 1000 characters')
  .optional();

/** A removed URL field: an error, not silently dropped, so nothing looks saved when it was not. */
const replacedByKey = (keyField: string): z.ZodOptional<z.ZodNever> =>
  z
    .never({
      error: `Public URLs are no longer accepted. Upload with POST /operator/vehicles/documents/uploads and send ${keyField}.`,
    })
    .optional();

const vehicleBodySchema = z.object({
  vehicleClass: z.nativeEnum(VehicleClass, {
    error: `vehicleClass must be one of: ${Object.values(VehicleClass).join(', ')}`,
  }),
  vehicleType: z.nativeEnum(VehicleType, {
    error: `vehicleType must be one of: ${Object.values(VehicleType).join(', ')}`,
  }),
  brand: z.string().trim().min(1, 'Vehicle make is required').max(80),
  model: z.string().trim().min(1, 'Vehicle model is required').max(80),
  year: z
    .number({ error: 'Year must be a number' })
    .int()
    .min(1990, 'Manufacturing year must be 1990 or later')
    .max(new Date().getFullYear() + 1, 'Manufacturing year cannot be in the future'),
  color: z.string().trim().min(1, 'Vehicle color is required').max(40),
  licensePlate: plate,
  capacity: z.number().int().positive().max(60).optional(),
  vin,

  registrationNumber: z.string().trim().max(80).optional(),
  registrationAuthority: z.string().trim().max(120).optional(),
  registrationDate: optionalIsoDate('registrationDate'),
  registrationDocumentKey: privateStorageKeySchema().optional(),
  registrationDocumentUrl: replacedByKey('registrationDocumentKey'),
  registrationExpiryDate: optionalIsoDate('registrationExpiryDate'),

  insuranceProvider: z.string().trim().max(120).optional(),
  insurancePolicyNumber: z.string().trim().max(120).optional(),
  insuranceStartDate: optionalIsoDate('insuranceStartDate'),
  insuranceDocumentKey: privateStorageKeySchema().optional(),
  insuranceDocumentUrl: replacedByKey('insuranceDocumentKey'),
  insuranceExpiryDate: optionalIsoDate('insuranceExpiryDate'),

  inspectionType: z
    .nativeEnum(VehicleInspectionType, {
      error: `inspectionType must be one of: ${Object.values(VehicleInspectionType).join(', ')}`,
    })
    .optional(),
  inspectionDate: optionalIsoDate('inspectionDate'),
  inspectionExpiryDate: optionalIsoDate('inspectionExpiryDate'),
  inspectionDocumentKey: privateStorageKeySchema().optional(),
  inspectionDocumentUrl: replacedByKey('inspectionDocumentKey'),

  imtRegistrationNumber: z.string().trim().max(80).optional(),
  imtRegistrationDate: optionalIsoDate('imtRegistrationDate'),
  tvdeRegistrationNumber: z.string().trim().max(80).optional(),
  tvdeRegistrationDate: optionalIsoDate('tvdeRegistrationDate'),
  tvdeRegistrationExpiryDate: optionalIsoDate('tvdeRegistrationExpiryDate'),
  tvdeRegistrationEvidenceKey: privateStorageKeySchema().optional(),
  tvdeRegistrationEvidenceUrl: replacedByKey('tvdeRegistrationEvidenceKey'),
});

const assertDateOrder = (
  data: {
    registrationDate?: string;
    registrationExpiryDate?: string;
    insuranceStartDate?: string;
    insuranceExpiryDate?: string;
    inspectionDate?: string;
    inspectionExpiryDate?: string;
    tvdeRegistrationDate?: string;
    tvdeRegistrationExpiryDate?: string;
  },
  ctx: z.RefinementCtx,
): void => {
  const pairs: [string | undefined, string | undefined, string][] = [
    [data.registrationDate, data.registrationExpiryDate, 'registrationExpiryDate'],
    [data.insuranceStartDate, data.insuranceExpiryDate, 'insuranceExpiryDate'],
    [data.inspectionDate, data.inspectionExpiryDate, 'inspectionExpiryDate'],
    [data.tvdeRegistrationDate, data.tvdeRegistrationExpiryDate, 'tvdeRegistrationExpiryDate'],
  ];

  for (const [start, end, path] of pairs) {
    if (start && end && new Date(end).getTime() <= new Date(start).getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [path],
        message: `${path} must be after the corresponding start/issue date`,
      });
    }
  }
};

const createVehicleSchema = vehicleBodySchema.superRefine(assertDateOrder);

export type CreateVehicleInput = z.infer<typeof createVehicleSchema>;

const updateVehicleSchema = vehicleBodySchema.partial().superRefine((data, ctx) => {
  assertDateOrder(data, ctx);
  if (Object.values(data).every((value) => value === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide at least one field to update',
    });
  }
});

export type UpdateVehicleInput = z.infer<typeof updateVehicleSchema>;

const addVehiclePhotosSchema = z.object({
  photos: z
    .array(storedFileUrlSchema('vehicle-photos'), { error: 'photos must be an array of URLs' })
    .min(1, 'Provide at least one photo URL')
    .max(MAX_VEHICLE_PHOTOS, `You can send a maximum of ${MAX_VEHICLE_PHOTOS} photos`)
    .refine((urls) => new Set(urls).size === urls.length, 'Duplicate photo URLs'),
});

export type AddVehiclePhotosInput = z.infer<typeof addVehiclePhotosSchema>;

const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const listVehiclesQuerySchema = z.object({
  status: z
    .nativeEnum(VehicleApprovalStatus, {
      error: `status must be one of: ${Object.values(VehicleApprovalStatus).join(', ')}`,
    })
    .optional(),
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type OperatorListVehiclesQuery = z.infer<typeof listVehiclesQuerySchema>;

const adminListVehiclesQuerySchema = listVehiclesQuerySchema.extend({
  operatorId: uuid('operatorId').optional(),
});

export type AdminListVehiclesQuery = z.infer<typeof adminListVehiclesQuerySchema>;

const reviewVehicleSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']).optional(),
    /** Legacy alias retained for existing clients. */
    approvalStatus: z.enum(['APPROVED', 'REJECTED']).optional(),
    reason: optionalReason,
    /** Legacy alias for `reason`. */
    adminNote: optionalReason,
  })
  .superRefine((data, ctx) => {
    const decision = data.decision ?? data.approvalStatus;
    if (!decision) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['decision'],
        message: 'decision is required and must be APPROVED or REJECTED',
      });
      return;
    }

    if (decision === 'REJECTED' && !(data.reason ?? data.adminNote)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'A reason is required when rejecting a vehicle',
      });
    }
  });

export type ReviewVehicleInput = z.infer<typeof reviewVehicleSchema>;

const vehicleDocumentBodySchema = z
  .object({
    category: z.nativeEnum(VehicleDocumentCategory, {
      error: `category must be one of: ${Object.values(VehicleDocumentCategory).join(', ')}`,
    }),
    label: z.string().trim().max(120).optional(),
    documentNumber: z.string().trim().max(120).optional(),
    storageKey: privateStorageKeySchema(),
    fileUrl: replacedByKey('storageKey'),
    issuedAt: optionalIsoDate('issuedAt'),
    expiresAt: optionalIsoDate('expiresAt'),
  })
  .superRefine((data, ctx) => {
    if (data.category === 'OTHER' && !data.label) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['label'],
        message: 'label is required when category is OTHER',
      });
    }

    if (
      data.issuedAt &&
      data.expiresAt &&
      new Date(data.expiresAt).getTime() <= new Date(data.issuedAt).getTime()
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt must be after issuedAt',
      });
    }
  });

export type AddVehicleDocumentInput = z.infer<typeof vehicleDocumentBodySchema>;

const documentReviewSchema = z
  .object({
    status: z.enum([
      DocumentVerificationStatus.UNDER_REVIEW,
      DocumentVerificationStatus.VERIFIED,
      DocumentVerificationStatus.REJECTED,
      DocumentVerificationStatus.RESUBMISSION_REQUIRED,
    ]),
    reason: optionalReason,
  })
  .superRefine((data, ctx) => {
    if ((data.status === 'REJECTED' || data.status === 'RESUBMISSION_REQUIRED') && !data.reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: 'A reason is required when rejecting or requesting resubmission',
      });
    }
  });

export type ReviewVehicleDocumentInput = z.infer<typeof documentReviewSchema>;

const requiredReasonSchema = z.object({ reason });

const optionalNoteSchema = z.object({ note: optionalReason });

const memberParamsSchema = z.object({ id: uuid('id') });
const documentParamsSchema = z.object({
  id: uuid('id'),
  documentId: uuid('documentId'),
});

const documentDownloadQuerySchema = z.object({
  reason: z
    .string({ error: 'A reason is required' })
    .trim()
    .min(3, 'The reason must be at least 3 characters')
    .max(500, 'The reason cannot exceed 500 characters'),
});

export const VehicleValidation = {
  adminDocumentDownload: { params: documentParamsSchema, query: documentDownloadQuerySchema },
  create: { body: createVehicleSchema },
  update: { params: memberParamsSchema, body: updateVehicleSchema },
  addPhotos: { params: memberParamsSchema, body: addVehiclePhotosSchema },
  list: { query: adminListVehiclesQuerySchema },
  operatorList: { query: listVehiclesQuerySchema },
  id: { params: memberParamsSchema },
  review: { params: memberParamsSchema, body: reviewVehicleSchema },
  document: { params: memberParamsSchema, body: vehicleDocumentBodySchema },
  documentId: { params: documentParamsSchema },
  documentReview: { params: documentParamsSchema, body: documentReviewSchema },
  suspend: { params: memberParamsSchema, body: requiredReasonSchema },
  deactivate: { params: memberParamsSchema, body: requiredReasonSchema },
  reinstate: { params: memberParamsSchema, body: optionalNoteSchema },
  reactivate: { params: memberParamsSchema, body: optionalNoteSchema },
};

export { reason as vehicleReasonSchema };
