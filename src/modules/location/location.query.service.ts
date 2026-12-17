import type { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { NotificationService } from '../notification/notification.service';
import { loadLocationConfig, type LocationRuntimeConfig } from './location.config';
import { LocationErrors } from './location.errors';
import { LocationHistoryService } from './location.history.service';
import { LocationMetrics } from './location.observability';
import type { ListHistoryQuery, ListLocationsQuery } from './location.validation';

type DriverLocationStateSelect = Prisma.DriverProfileGetPayload<{
  select: {
    id: true;
    isAvailable: true;
    user: { select: { firstName: true; lastName: true } };
    locationState: true;
    vehicleAssignments: {
      where: { status: 'ACTIVE' };
      take: 1;
      select: {
        vehicle: {
          select: {
            vehicleType: true;
            brand: true;
            model: true;
            color: true;
            licensePlate: true;
          };
        };
      };
    };
  };
}>;

const driverProfileSelect = {
  id: true,
  isAvailable: true,
  user: { select: { firstName: true, lastName: true } },
  locationState: true,
  vehicleAssignments: {
    where: { status: 'ACTIVE' as const },
    take: 1,
    select: {
      vehicle: {
        select: {
          vehicleType: true,
          brand: true,
          model: true,
          color: true,
          licensePlate: true,
        },
      },
    },
  },
} satisfies Prisma.DriverProfileSelect;

export const presentDriverLocation = (
  profile: DriverLocationStateSelect,
  config: LocationRuntimeConfig,
) => {
  const state = profile.locationState;
  const fresh =
    state !== null &&
    state.freshness === 'FRESH' &&
    Date.now() - state.receivedAt.getTime() <= config.updateMaxAgeSeconds * 1_000;
  const vehicle = profile.vehicleAssignments[0]?.vehicle ?? null;
  return {
    driverId: profile.id,
    firstName: profile.user?.firstName ?? null,
    lastName: profile.user?.lastName ?? null,
    online: profile.isAvailable,
    vehicle: vehicle
      ? {
          vehicleType: vehicle.vehicleType,
          brand: vehicle.brand,
          model: vehicle.model,
          color: vehicle.color,
          licensePlate: vehicle.licensePlate,
        }
      : null,
    freshness: fresh ? ('FRESH' as const) : state ? ('STALE' as const) : ('UNAVAILABLE' as const),
    stale: !fresh,
    lastUpdatedAt: state?.receivedAt.toISOString() ?? null,
    location: state
      ? {
          latitude: state.latitude,
          longitude: state.longitude,
          lat: state.latitude,
          lng: state.longitude,
          accuracy: state.accuracy,
          altitude: state.altitude,
          heading: state.heading,
          speed: state.speed,
          recordedAt: state.recordedAt.toISOString(),
          receivedAt: state.receivedAt.toISOString(),
          sequence: state.sequence,
          source: state.source,
          rideId: state.rideId,
          stale: !fresh,
          freshness: fresh ? ('FRESH' as const) : ('STALE' as const),
        }
      : null,
  };
};

export const LocationQueryService = {
  async listOperatorDriverLocations(
    operatorId: string,
    query: ListLocationsQuery,
  ): Promise<{ rows: ReturnType<typeof presentDriverLocation>[]; meta: ReturnType<typeof buildPaginationMeta> }> {
    const config = await loadLocationConfig();
    const associations = await prisma.driverOperatorAssociation.findMany({
      where: {
        tvdeOperatorId: operatorId,
        status: 'ACTIVE',
        ...(query.driverId ? { driverProfileId: query.driverId } : {}),
      },
      select: { driverProfileId: true },
    });
    const driverIds = associations.map((association) => association.driverProfileId);
    if (query.driverId && driverIds.length === 0) {
      throw LocationErrors.driverNotAssociated();
    }

    const where: Prisma.DriverProfileWhereInput = {
      id: { in: driverIds },
      isDeleted: false,
      ...(query.stale !== undefined ||
      query.online !== undefined
        ? {}
        : {}),
    };
    const rows = await prisma.driverProfile.findMany({
      where,
      select: driverProfileSelect,
      orderBy: { id: 'asc' },
    });
    let presented = rows.map((row) => presentDriverLocation(row, config));
    if (query.online !== undefined) {
      presented = presented.filter((row) => row.online === query.online);
    }
    if (query.stale !== undefined) {
      presented = presented.filter((row) => row.stale === query.stale);
    }
    const total = presented.length;
    const start = (query.page - 1) * query.limit;
    return {
      rows: presented.slice(start, start + query.limit),
      meta: buildPaginationMeta(total, query.page, query.limit),
    };
  },

  async getOperatorDriverLocation(operatorId: string, driverId: string) {
    const config = await loadLocationConfig();
    const association = await prisma.driverOperatorAssociation.findFirst({
      where: { tvdeOperatorId: operatorId, driverProfileId: driverId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!association) throw LocationErrors.driverNotAssociated();
    const profile = await prisma.driverProfile.findFirst({
      where: { id: driverId, isDeleted: false },
      select: driverProfileSelect,
    });
    if (!profile) throw LocationErrors.driverNotAssociated();
    return presentDriverLocation(profile, config);
  },

  async listAdminDriverLocations(query: ListLocationsQuery) {
    const config = await loadLocationConfig();
    const freshCutoff = new Date(Date.now() - config.updateMaxAgeSeconds * 1_000);
    const conditions: Prisma.DriverProfileWhereInput[] = [];
    if (query.driverId) conditions.push({ id: query.driverId });
    if (query.operatorId) {
      conditions.push({
        operatorAssociations: { some: { tvdeOperatorId: query.operatorId } },
      });
    }
    if (query.online !== undefined) conditions.push({ isAvailable: query.online });

    const where: Prisma.DriverProfileWhereInput = {
      isDeleted: false,
      ...(conditions.length > 0 ? { AND: conditions } : {}),
      ...(query.stale !== undefined
        ? query.stale
          ? {
              OR: [
                { locationState: { is: { freshness: 'STALE' } } },
                { locationState: { is: null } },
                {
                  locationState: {
                    is: { freshness: 'FRESH', receivedAt: { lt: freshCutoff } },
                  },
                },
              ],
            }
          : {
              locationState: {
                is: { freshness: 'FRESH', receivedAt: { gte: freshCutoff } },
              },
            }
        : {}),
    };

    const [profiles, total] = await prisma.$transaction([
      prisma.driverProfile.findMany({
        where,
        select: driverProfileSelect,
        orderBy: { id: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.driverProfile.count({ where }),
    ]);

    return {
      rows: profiles.map((profile) => presentDriverLocation(profile, config)),
      meta: buildPaginationMeta(total, query.page, query.limit),
    };
  },

  async getDriverLocationHistory(driverId: string, query: ListHistoryQuery) {
    const driver = await prisma.driverProfile.findFirst({
      where: { id: driverId, isDeleted: false },
      select: { id: true, userId: true },
    });
    if (!driver) throw LocationErrors.driverNotAssociated();
    const { rows, total } = await LocationHistoryService.historyForDriver(driverId, query);
    return {
      driverId,
      rows: rows.map((row) => ({
        id: row.id,
        driverId: row.driverProfileId,
        rideId: row.rideId,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy: row.accuracy,
        altitude: row.altitude,
        heading: row.heading,
        speed: row.speed,
        recordedAt: row.recordedAt.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
        sequence: row.sequence,
        source: row.source,
      })),
      meta: buildPaginationMeta(total, query.page, query.limit),
      targetUserId: driver.userId,
    };
  },

  async getMonitoringSnapshot() {
    const config = await loadLocationConfig();
    const cutoff = new Date(Date.now() - config.updateMaxAgeSeconds * 1_000);
    const [
      activeOnlineDrivers,
      staleStateDrivers,
      expiredFreshStates,
      activeTrackingSessions,
      historyRecords,
      activeGeofences,
      riskSignals,
    ] = await Promise.all([
      prisma.driverLocationState.count({
        where: {
          freshness: 'FRESH',
          receivedAt: { gte: cutoff },
          driverProfile: { isAvailable: true },
        },
      }),
      prisma.driverLocationState.count({ where: { freshness: 'STALE' } }),
      prisma.driverLocationState.count({
        where: { freshness: 'FRESH', receivedAt: { lt: cutoff } },
      }),
      prisma.rideTrackingSession.count({ where: { status: 'ACTIVE' } }),
      prisma.driverLocationHistory.count(),
      prisma.geofence.count({ where: { status: 'ACTIVE' } }),
      prisma.locationRiskSignal.count(),
    ]);

    let connectedDrivers = 0;
    let connectedCustomers = 0;
    const io = NotificationService.getIo();
    if (io) {
      for (const socket of io.sockets.sockets.values()) {
        const role = socket.data.user?.role;
        if (role === 'DRIVER') connectedDrivers += 1;
        if (role === 'CUSTOMER') connectedCustomers += 1;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      metrics: LocationMetrics.snapshot(),
      counts: {
        activeOnlineDriversSendingUpdates: activeOnlineDrivers,
        staleDrivers: staleStateDrivers + expiredFreshStates,
        staleDriversMarkedStale: staleStateDrivers,
        expiredFreshLocations: expiredFreshStates,
        activeTrackingSessions,
        historyRecords,
        activeGeofences,
        riskSignals,
        connectedDrivers,
        connectedCustomers,
        socketConnectedDrivers: connectedDrivers,
        socketConnectedCustomers: connectedCustomers,
        redisReachable: true,
      },
    };
  },
};
