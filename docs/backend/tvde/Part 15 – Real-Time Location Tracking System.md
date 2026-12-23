# Part 15 – Real-Time Location Tracking System

# **Part 15 – Real-Time Location Tracking System**

**Priority:** P0  
**Module:** Real-Time Location Tracking  
**Platform:** Portugal TVDE Ride-Sharing Platform  
**Document Type:** Backend Functional & Technical Specification  
**Dependencies:** Part 1–14

## **1\. Introduction**

The Real-Time Location Tracking module is responsible for collecting, validating, processing, caching, storing, and distributing live GPS location information from Drivers.

It enables the platform to:

- Receive real-time GPS updates from Drivers.
- Maintain the latest validated Driver location.
- Provide location freshness information to the Dispatch System.
- Support Redis GEO-based Driver discovery through Part 14.
- Provide live Driver tracking to Customers.
- Monitor Driver movement during active rides.
- Verify location-based operational events.
- Support pickup arrival verification through geofencing.
- Maintain historical location records according to approved retention policies.
- Detect stale, inaccurate, suspicious, or unavailable location data.

The module must use efficient real-time communication and geospatial technologies while ensuring location privacy, security, reliability, and data consistency.

### **1.1 Primary Objectives**

- Receive GPS location updates from authenticated Drivers.
- Validate coordinates, timestamps, accuracy, and movement data.
- Maintain the latest validated location.
- Update Redis location cache and integrate with Part 14's GEO index.
- Broadcast authorized location updates using [Socket.IO](http://Socket.IO).
- Support Customer live ride tracking.
- Provide location information to authorized operational users.
- Support location-based verification for Ride Management.
- Handle stale locations and disconnected Drivers.
- Maintain location history according to approved policies.
- Support reliable operation across multiple backend instances.

## **2\. Scope & Responsibility Boundaries**

Part 15 must integrate with the existing architecture instead of duplicating responsibilities already implemented in previous modules.

### **2.1 Part 13 – Ride Management**

Part 13 owns:

- Ride creation and lifecycle.
- Ride status transitions.
- Ride assignment records.
- Ride cancellation and completion.
- Ride status history.
- Final authorization of Ride state changes.
- Ride-level business rules.

Part 15 provides validated location information and geofence verification results to Part 13.

Part 15 must not directly change Ride status.

For example, when a Driver approaches a pickup location, Part 15 may generate a verified arrival signal. However, the actual `DRIVER_ARRIVED` status transition must go through Part 13's existing Ride transition mechanism.

### **2.2 Part 14 – Ride Matching & Dispatch**

Part 14 owns:

- Driver availability.
- Driver online/offline operational state.
- Redis GEO-based candidate discovery.
- Nearby Driver search.
- Driver eligibility filtering.
- Matching and ranking.
- Driver reservation.
- Ride offers.
- Dispatch and reassignment workflows.

Part 15 provides:

- Latest validated Driver coordinates.
- Location freshness.
- Location accuracy.
- Location update timestamps.
- Location availability and reliability signals.

Part 14 consumes these signals for Driver discovery and matching.

Part 15 must not implement a separate Driver availability or dispatch system.

### **2.3 Part 15 – Location Tracking**

Part 15 owns:

- GPS location ingestion.
- Location validation.
- Latest location management.
- Location freshness management.
- Location history.
- Live location broadcasting.
- Customer tracking sessions.
- Location-based verification.
- Geofence calculations.
- Location privacy and access enforcement.
- Location-related monitoring.

### **2.4 Future Modules**

Part 15 may provide location data to future modules, but must not duplicate their business logic.

Examples:

- Part 16 – Fare Calculation & Pricing.
- Part 17 – Payment Management.
- Part 18 – Wallet & Transaction Management.
- Cancellation & Refund Management.

Part 15 may provide verified trip distance or location history as input where required. Fare calculation and financial decisions remain outside Part 15.

## **3\. User Roles & Responsibilities**

### **3.1 CUSTOMER**

Customers can:

- View the assigned Driver's live location.
- Track the Driver approaching the pickup location.
- View Driver movement during an active ride.
- View the last known Driver location when live tracking is temporarily unavailable.
- View tracking connection status.
- Stop receiving live tracking updates after the Ride ends.

Customers must only access location information related to their own authorized Rides.

### **3.2 DRIVER**

Drivers can:

- Send GPS location updates.
- Share location while operationally online.
- Continue location sharing while handling an active Ride.
- View their current location tracking status.
- View location permission and GPS availability errors.
- Resume location updates after network interruption.

Drivers must grant the necessary device-level location permissions.

An active Ride must continue to receive required location updates even if the Driver is no longer eligible for new Ride assignments.

### **3.3 TVDE_OPERATOR**

TVDE Operators can:

- View permitted current locations of associated Drivers.
- Monitor active Driver locations.
- View operational Driver distribution.
- View relevant location information for Rides belonging to their authorized operational scope.

Access must respect Operator ownership and authorization rules.

### **3.4 FLEET_MANAGER**

Fleet Managers can:

- Monitor Drivers belonging to their assigned Operator.
- View permitted current Driver locations.
- Monitor active Driver locations.
- Access operational location information according to their active OperatorMember membership and permissions.

### **3.5 ADMIN**

Admins can:

- Monitor authorized platform-wide Driver locations.
- Investigate location-related issues.
- Monitor GPS update failures.
- Review location tracking activity.
- Access authorized historical tracking information.

### **3.6 SUPER_ADMIN**

Super Admins can:

- Access authorized platform-wide location monitoring.
- Manage global location tracking configurations.
- Review location system performance.
- Manage location retention configurations.

All privileged access to sensitive location information must be auditable.

## **4\. Location Tracking Lifecycle**

Location tracking depends on Driver operational state and Ride activity.

### **4.1 Driver Goes Online**

When a Driver goes online:

1. Part 14 validates Driver availability and operational eligibility.
2. The Driver application obtains the required location permission.
3. The application starts sending GPS updates.
4. Part 15 authenticates and validates incoming location updates.
5. Part 15 stores the latest validated location.
6. Part 15 updates the location cache.
7. Part 15 provides the location update to the Part 14 integration.
8. Part 14 manages Driver discoverability in its Redis GEO index.

A Driver must not become dispatch-eligible simply by connecting to [Socket.IO](http://Socket.IO) or sending a location update.

Driver availability and dispatch eligibility remain controlled by Part 14.

### **4.2 Driver Is Online**

While online:

- The Driver application periodically sends GPS updates.
- Part 15 validates each update.
- The latest valid location is maintained.
- Location freshness is updated.
- Part 14 receives the required location information.
- Authorized systems can retrieve the latest location.
- Operational monitoring can identify stale or unavailable locations.

### **4.3 Driver Receives a Ride Offer**

When a Driver receives a Ride offer:

- Part 14 manages the reservation and availability state.
- Part 15 continues receiving location updates.
- Location tracking remains independent of the offer lifecycle.
- The Driver's current location remains available to authorized operational systems.

### **4.4 Driver Is Assigned to a Ride**

When a Driver is assigned:

- Part 13 remains the authority for Ride assignment.
- Part 15 identifies the relevant active Ride tracking context.
- Location updates continue.
- Customer tracking becomes available according to Ride status and authorization policy.

Part 15 must not independently determine or modify Ride assignment.

### **4.5 Driver Starts a Ride**

When a Ride starts:

- Location tracking continues.
- Customer receives authorized live location updates.
- Relevant location records may be associated with the Ride.
- Trip movement information can be collected for future operational and pricing use.
- Location history is stored according to the configured policy.

### **4.6 Driver Completes a Ride**

When a Ride completes:

- Part 13 confirms the Ride's terminal state.
- Customer live tracking access is revoked.
- The tracking session is closed.
- Obsolete Ride-specific Redis data is removed.
- Required location history is retained according to policy.
- The Driver may become available for new Rides through Part 14.

### **4.7 Driver Goes Offline**

When a Driver goes offline:

- Part 14 manages the Driver's availability state.
- Part 15 stops normal online tracking according to the operational policy.
- The Driver is removed from the relevant online location index through the Part 14 integration.
- Online location cache is invalidated or marked unavailable.
- Active Ride tracking must continue if the Driver still has an active Ride.

An ordinary offline action must never interrupt required location tracking for an active Ride.

## **5\. GPS Location Data Structure**

The Driver application must send location updates containing the following information.

### **5.1 Location Payload**

Suggested payload:

```
{
  "latitude": 38.7223,
  "longitude": -9.1393,
  "accuracy": 10,
  "altitude": 25,
  "heading": 180,
  "speed": 35,
  "timestamp": "2026-12-01T12:00:00.000Z",
  "sequence": 125
}
```

### **5.2 Field Description**

| Field | Description | Required |
| --- | --- | --- |
| latitude | Driver latitude | Yes |
| longitude | Driver longitude | Yes |
| accuracy | GPS accuracy in meters | Yes |
| altitude | Optional altitude | No  |
| heading | Direction of movement | No  |
| speed | Current speed | No  |
| timestamp | Device location timestamp | Yes |
| sequence | Monotonically increasing update sequence | Recommended |

The backend should additionally record:

- Driver ID.
- Server received timestamp.
- Active Ride ID, if applicable.
- Location source.
- Validation result.
- Device or session identifier, where appropriate.

Device timestamps must not be blindly trusted.

### **5.3 Coordinate Validation**

The backend must validate:

- Latitude range: -90 to 90.
- Longitude range: -180 to 180.
- Valid numeric values.
- Valid timestamp.
- Reasonable accuracy.
- Reasonable speed and heading values.
- Location freshness.
- Driver authentication.
- Sequence ordering, where supported.

Invalid location updates must be rejected or flagged according to the validation policy.

## **6\. GPS Update Frequency**

The platform must support configurable GPS update intervals.

### **6.1 Suggested Update Strategy**

| Driver State | Suggested Update Interval |
| --- | --- |
| OFFLINE | No updates |
| ONLINE | 5–10 seconds |
| RESERVED | 3–5 seconds, if needed |
| DRIVER_ASSIGNED | 3–5 seconds |
| DRIVER_ARRIVING | 2–5 seconds |
| DRIVER_ARRIVED | 2–5 seconds, if required |
| IN_PROGRESS | 2–5 seconds |
| Completed/Cancelled Ride | Stop Ride-specific tracking |

These are initial technical recommendations, not confirmed business requirements.

### **6.2 Adaptive Location Updates**

The Driver application may adjust GPS update frequency based on:

- Driver movement.
- Current Ride status.
- Distance to pickup.
- Network quality.
- Battery level.
- Device capabilities.

The backend should not require unnecessarily frequent updates when the Driver is stationary.

### **6.3 Configuration**

Update intervals should be configurable from backend settings or application configuration.

Avoid hardcoding the same GPS update frequency for every operational state.

The backend should distinguish between:

- Online location tracking.
- Pre-pickup tracking.
- Active Ride tracking.
- Background or inactive tracking.

## **7\. Location Processing & Validation**

Every incoming location update must pass through a validation and processing workflow.

### **7.1 Processing Flow**

1. Receive GPS update.
2. Authenticate Driver.
3. Validate account and tracking authorization.
4. Validate coordinates.
5. Validate timestamp.
6. Validate sequence or update ordering.
7. Check location freshness.
8. Check accuracy threshold.
9. Validate tracking session.
10. Check whether the update is older than the latest accepted location.
11. Store or update the latest location.
12. Update Redis location cache.
13. Notify the Part 14 location integration.
14. Broadcast authorized location events.
15. Persist historical location if required.

### **7.2 Out-of-Order Updates**

The system must handle location updates arriving out of order.

Example:

- Update A has timestamp 12:00:05.
- Update B has timestamp 12:00:03.
- Update B arrives after Update A.

The system must not overwrite the latest location with older data.

Use validated timestamps, sequence numbers, and server-side ordering rules.

### **7.3 Duplicate Updates**

Duplicate location updates should not create unnecessary processing or historical records.

The system may use:

- Sequence number.
- Timestamp.
- Coordinate comparison.
- Tracking session identifier.

### **7.4 Suspicious Location Updates**

The backend should identify suspicious patterns, including:

- Extremely large location jumps.
- Physically implausible movement speed.
- Repeated identical coordinates despite claimed movement.
- Inconsistent device timestamps.
- Repeated inaccurate GPS readings.

Suspicious updates should generate risk signals where appropriate.

A single suspicious update must not automatically be treated as proof of fraud.

### **7.5 Latest Location Integrity**

The latest location must always represent the most recent accepted and validated update.

A rejected, stale, duplicate, or out-of-order update must never replace a newer valid location.

## **8\. Redis Location Management**

Redis should be used for fast retrieval of the latest location and integration with the Dispatch System.

### **8.1 Latest Location Cache**

Suggested Redis key:

`driver:location:{driverId}`

Suggested data:

```
{
  "driverId": "driver-id",
  "latitude": 38.7223,
  "longitude": -9.1393,
  "accuracy": 10,
  "heading": 180,
  "speed": 35,
  "deviceTimestamp": "2026-12-01T12:00:00.000Z",
  "receivedAt": "2026-12-01T12:00:01.000Z",
  "sequence": 125
}
```

### **8.2 Suggested Redis Keys**

| Redis Key | Purpose |
| --- | --- |
| driver:location: | Latest validated Driver location |
| driver:location:meta: | Location freshness and metadata |
| ride:tracking: | Active Ride tracking information |
| ride:tracking:participants: | Authorized tracking participants |
| ride:tracking:location: | Ride-specific latest tracking information |

The exact key structure must be reconciled with existing Redis naming conventions and Part 14 keys before implementation.

### **8.3 Part 14 Redis GEO Integration**

Part 14 already owns the online Driver GEO index.

Suggested key from Part 14:

`drivers:online:geo`

Part 15 must provide validated location updates to Part 14 so that Part 14 can maintain its GEO index.

Responsibilities must remain separate:

**Part 15:**

- Validate GPS updates.
- Maintain latest location.
- Track location freshness.
- Provide validated coordinates.

**Part 14:**

- Maintain online Driver GEO membership.
- Discover nearby Drivers.
- Filter candidates.
- Rank candidates.
- Manage availability and dispatch eligibility.

Part 15 must not create a competing GEO index or duplicate nearby Driver search logic.

### **8.4 Location TTL**

Latest location cache must have a configurable TTL.

When a Driver stops sending location updates:

- Location freshness expires.
- The location is marked stale.
- Part 14 must not use the stale location for new matching.
- Relevant operational alerts may be generated.
- The system must reconcile the Driver's GEO membership through Part 14.

Redis GEO members do not automatically expire individually like normal Redis keys. Stale member removal must be handled explicitly by the responsible integration.

### **8.5 Redis Is Not the Source of Truth**

Redis is used for:

- Latest location caching.
- Fast location retrieval.
- Temporary tracking state.
- Geospatial integration.
- Real-time operational performance.

Persistent database records and authoritative backend services remain responsible for business-critical state.

Redis data must be recoverable or reconcilable where required.

## **9\.** [**Socket.IO**](http://Socket.IO) **Real-Time Communication**

[Socket.IO](http://Socket.IO) should be used for real-time location communication between the backend and connected clients.

### **9.1 Connection Authentication**

Every [Socket.IO](http://Socket.IO) connection must:

- Authenticate the User.
- Validate the access token.
- Identify the User role.
- Validate account status.
- Establish an authorized connection context.
- Prevent unauthorized room access.

[Socket.IO](http://Socket.IO) room membership must not be controlled by untrusted client-provided IDs alone.

### **9.2 Suggested Socket Events**

#### **Driver Events**

| Event | Direction | Purpose |
| --- | --- | --- |
| driver:location:update | Client → Server | Send GPS location |
| driver:location:updated | Server → Client | Acknowledge accepted update |
| driver:tracking:started | Server → Client | Tracking started |
| driver:tracking:stopped | Server → Client | Tracking stopped |
| driver:location:error | Server → Client | Location validation error |
| driver:location:status | Server → Client | Current tracking status |

#### **Customer Events**

| Event | Direction | Purpose |
| --- | --- | --- |
| ride:tracking:join | Client → Server | Request Ride tracking access |
| ride:tracking:location | Server → Client | Receive Driver location |
| ride:tracking:status | Server → Client | Receive tracking status |
| ride:tracking:leave | Client → Server | Leave tracking session |

#### **Internal System Events**

- location.updated
- driver.location.stale
- driver.location.invalid
- driver.location.suspicious
- driver.tracking.started
- driver.tracking.stopped
- ride.tracking.started
- ride.tracking.completed
- ride.tracking.revoked
- location.geofence.entered
- location.geofence.exited

These events must integrate with the existing event infrastructure. Do not create a duplicate event delivery or outbox system.

### **9.3** [**Socket.IO**](http://Socket.IO) **Rooms**

Suggested room naming:

- `driver:{driverId}`
- `ride:{rideId}`
- `customer:{customerId}`
- `operator:{operatorId}`

Room membership must be validated by the backend.

A Customer may join a Ride tracking room only if:

- The Customer is authenticated.
- The Ride belongs to that Customer.
- The Ride is in a tracking-enabled state.
- The Ride has an assigned Driver.
- The tracking session is active.

A Driver may join only rooms associated with their identity and authorized Rides.

Operator and Fleet Manager subscriptions must respect Operator ownership and membership permissions.

### **9.4 Multi-Instance Deployment**

If the backend runs across multiple instances:

- Use a compatible [Socket.IO](http://Socket.IO) adapter.
- Redis Pub/Sub or an appropriate adapter may be used.
- Ensure room broadcasts work across instances.
- Handle reconnects and stale connections.
- Avoid assuming that a [Socket.IO](http://Socket.IO) room exists on only one server.

The adapter must follow the existing production deployment architecture.

## **10\. Customer Live Ride Tracking**

Customers should be able to view the assigned Driver's location in real time.

### **10.1 Tracking Access**

Before providing live tracking, validate:

- Customer is authenticated.
- Ride exists.
- Ride belongs to the Customer.
- Ride has an assigned Driver.
- Ride is in a tracking-enabled status.
- Tracking session is active.
- Customer has permission to access the tracking session.

Part 13 remains the authority for Ride status and assignment information.

### **10.2 Location Broadcasting**

When a Driver sends a valid location update:

1. Part 15 validates the update.
2. Latest location is updated.
3. The active Ride tracking context is identified.
4. The Ride assignment and tracking authorization are checked.
5. Location is broadcast to the authorized Ride room.
6. Customer application updates the map.

The backend must not broadcast a Driver's location to a previous Customer after reassignment.

### **10.3 Tracking Information**

Customer tracking response may include:

- Driver's current latitude and longitude.
- Heading.
- Speed, if appropriate.
- Last updated timestamp.
- Location accuracy, if appropriate.
- Driver arrival estimate, if available from an authorized service.
- Tracking connection status.
- Relevant Driver and Vehicle details.

Do not expose unnecessary sensitive Driver information.

### **10.4 Initial Tracking Snapshot**

When a Customer joins a tracking session, the backend should provide:

- Latest validated Driver location.
- Last update timestamp.
- Tracking status.
- Relevant Ride status.
- Whether the location is fresh or stale.

The Customer should not need to wait for the next GPS update to see the Driver's current known position.

### **10.5 Tracking Expiration**

Customer tracking access must end when:

- Ride is completed.
- Ride is cancelled.
- Ride is otherwise no longer eligible for tracking.
- The Driver is reassigned.
- Customer loses authorization.
- Tracking session is revoked.

The backend must revoke access and remove obsolete room subscriptions where appropriate.

## **11\. Operator & Fleet Manager Location Monitoring**

Operators and Fleet Managers may require operational location visibility.

### **11.1 Operator Access**

An Operator may view permitted current locations of Drivers associated with its business.

Access must verify:

- Operator identity.
- Operator approval and active status where required.
- Driver-Operator association.
- Relevant operational permissions.

### **11.2 Fleet Manager Access**

A Fleet Manager may view location information only when:

- Their OperatorMember membership is active.
- The relevant permission is granted.
- The Driver belongs to the associated Operator.
- The information is necessary for an authorized operational purpose.

### **11.3 Historical Location Access**

Current location and historical location must have separate authorization rules.

A Fleet Manager must not gain unrestricted historical location access merely because they have general Driver management permission.

### **11.4 Access Scope**

The platform should distinguish between:

- Current online Driver location.
- Active Ride location.
- Historical Driver location.
- Historical Ride tracking.
- Operational monitoring data.

## **12\. Location History Management**

The platform may need to store historical location data for operational, technical, and legal purposes.

### **12.1 Location History Model**

Suggested Prisma model:

**DriverLocationHistory**

| Field | Description |
| --- | --- |
| id  | Unique record ID |
| driverId | Driver ID. This is `Driver.id`, not `User.id` (ADR-002) |
| rideId | Related Ride ID, nullable |
| latitude | Latitude |
| longitude | Longitude |
| accuracy | GPS accuracy |
| altitude | Optional altitude |
| heading | Direction |
| speed | Speed |
| recordedAt | Device location timestamp |
| receivedAt | Server received timestamp |
| sequence | Location sequence, nullable |
| source | Location source |
| createdAt | Record creation timestamp |

The final schema must follow the existing Prisma naming conventions, relations, indexes, and database types.

Do not introduce a MongoDB-style `_id` field into the existing PostgreSQL/Prisma architecture.

### **12.2 Location History Storage Strategy**

The platform should evaluate whether to:

- Store all valid GPS updates.
- Store sampled location updates.
- Store only active Ride location history.
- Store online operational location history separately.

The implementation must use a configurable storage strategy.

Avoid writing every high-frequency GPS update directly to the database if it creates unnecessary database load.

### **12.3 Historical Data Integrity**

Historical location records must:

- Be associated with the correct Driver.
- Be associated with the correct Ride when applicable.
- Preserve device and server timestamps.
- Avoid duplicate records.
- Avoid silently changing previously recorded locations.
- Follow approved access and retention policies.

### **12.4 Data Retention**

Location history is sensitive personal data.

The platform must define:

- Retention duration.
- Deletion process.
- Archival process.
- Access restrictions.
- Legal retention requirements.
- Data subject rights handling.

Do not retain detailed location history indefinitely without a documented lawful purpose.

## **13\. Geofencing & Location-Based Verification**

The system may support geofencing around important operational locations.

### **13.1 Geofence Use Cases**

- Driver approaches pickup location.
- Driver arrives near pickup location.
- Driver enters a service area.
- Driver exits an operational area.
- Driver reaches a destination.
- Driver enters or leaves a restricted zone.

### **13.2 Pickup Arrival Verification**

Part 13 already owns Ride status transitions, including Driver arrival.

Part 15 must provide reliable location-based verification to support those transitions.

When a Driver attempts to confirm arrival:

1. Receive the arrival verification request.
2. Retrieve the relevant Ride pickup coordinates.
3. Retrieve the Driver's latest validated location.
4. Verify location freshness.
5. Verify GPS accuracy.
6. Calculate the distance between Driver and pickup location.
7. Compare the distance against the configured geofence radius.
8. Return a verification result to the Ride Management module.

Part 13 must decide whether to accept the arrival status transition.

Part 15 must not directly update the Ride status.

### **13.3 Geofence Verification Result**

Suggested response:

```
{
  "verified": true,
  "distanceMeters": 85,
  "radiusMeters": 150,
  "locationFresh": true,
  "accuracyAccepted": true,
  "verifiedAt": "2026-12-01T12:00:00.000Z"
}
```

The actual thresholds must be configurable.

### **13.4 Geofence Security**

Arrival verification must not rely solely on a Driver-provided distance or client-side calculation.

The backend must calculate the distance using validated location data.

If the latest location is stale, inaccurate, or unavailable, the verification must fail or return an appropriate unverifiable result.

### **13.5 Geofence Configuration**

Each geofence may contain:

- Geofence ID.
- Name.
- Center latitude.
- Center longitude.
- Radius.
- Geofence type.
- Status.
- Applicable service area.

Geofence rules must be configurable.

Automatic arrival detection must not replace the authorized Part 13 Ride status transition unless explicitly approved.

## **14\. Location Accuracy & Reliability**

The system must account for GPS inaccuracies and unreliable mobile networks.

### **14.1 Accuracy Validation**

The backend may reject or flag location updates when:

- Accuracy is outside the configured threshold.
- Coordinates are invalid.
- Timestamp is too old.
- Speed is physically implausible.
- Location changes are inconsistent with previous updates.

Thresholds must be configurable.

### **14.2 Network Interruption**

When the Driver loses connectivity:

- The application may temporarily buffer location updates.
- Old updates must not overwrite newer locations.
- The backend should mark the location as stale when freshness expires.
- The application should reconnect and resume updates.
- The backend should not treat stale location as current.
- Part 14 must receive the relevant location freshness signal.

Buffered updates may be stored as historical records if they meet the validation policy, but they must not replace the latest live location when they are older.

### **14.3 GPS Spoofing Considerations**

The platform should consider detecting:

- Suspiciously large location jumps.
- Impossible travel speeds.
- Repeated identical coordinates despite claimed movement.
- Inconsistent device timestamps.
- Unusual location patterns.
- Repeated location updates with suspicious accuracy.

These checks should generate risk signals rather than automatically treating every anomaly as proof of fraud.

## **15\. Suggested API Endpoints**

These endpoints are proposed and must be reconciled with existing backend API conventions and routes before implementation.

Avoid creating duplicate endpoints where equivalent functionality already exists.

### **15.1 Driver APIs**

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | /driver/location | Submit GPS location |
| GET | /driver/location/current | Get current stored location |
| GET | /driver/location/status | Get location tracking status |
| PATCH | /driver/location/tracking | Update tracking preference, if supported |

Location updates may use [Socket.IO](http://Socket.IO) instead of HTTP if that better fits the existing implementation.

The backend must apply the same validation and authorization rules regardless of transport.

### **15.2 Customer APIs**

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /rides/:rideId/tracking | Get current Driver location |
| GET | /rides/:rideId/tracking/status | Get tracking status |

Live updates should primarily use [Socket.IO](http://Socket.IO) rather than frequent polling.

### **15.3 Operator APIs**

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /operator/drivers/locations | Get permitted Driver locations |
| GET | /operator/drivers/:driverId/location | Get permitted Driver current location |

### **15.4 Fleet Manager APIs**

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /fleet-manager/drivers/locations | Get permitted Operator Driver locations |
| GET | /fleet-manager/drivers/:driverId/location | Get permitted Driver current location |

### **15.5 Admin APIs**

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /admin/drivers/locations | View authorized platform Driver locations |
| GET | /admin/drivers/:driverId/location/history | View authorized location history |
| GET | /admin/location/monitoring | View location system monitoring |

All historical location endpoints must enforce stricter permissions than ordinary profile access.

## **16\. Background Jobs & Recovery**

The module requires reliable background processing.

### **16.1 Stale Location Detection**

The system must:

- Identify Drivers with expired location freshness.
- Mark location state as stale.
- Notify Part 14 about location freshness changes.
- Ensure stale Drivers are excluded from new dispatch matching.
- Generate operational alerts where appropriate.

Part 14 remains responsible for changing Driver availability and GEO membership.

### **16.2 Location History Processing**

The system may:

- Batch historical location writes.
- Apply retention policies.
- Archive or delete expired records.
- Retry failed writes safely.
- Prevent duplicate history records.

### **16.3 Tracking Session Cleanup**

The system must:

- Identify completed or cancelled Rides.
- Close tracking sessions.
- Remove obsolete Redis keys.
- Revoke tracking subscriptions.
- Prevent access to old Ride tracking sessions.

Part 13 Ride status and assignment information must remain authoritative.

### **16.4 Redis Reconciliation**

Periodically reconcile:

- Latest location cache.
- Location freshness metadata.
- Active tracking sessions.
- Part 14 GEO integration state.

Reconciliation must repair stale or missing cache entries without overriding authoritative Ride assignment, Driver availability, or eligibility information.

### **16.5 Recovery After Redis Failure**

If Redis becomes unavailable:

- GPS ingestion should follow a defined failure policy.
- The backend must not claim a cache update succeeded when it failed.
- Historical data persistence should follow the configured reliability strategy.
- Location freshness must not be falsely extended.
- Part 14 must not use invalid or stale location information.
- Cache and tracking state should be rebuilt or reconciled after recovery.

### **16.6 Recovery After Backend Restart**

After a backend restart:

- Active tracking sessions must be recoverable where possible.
- Redis state must be reconciled.
- [Socket.IO](http://Socket.IO) clients must reconnect.
- Active Ride tracking authorization must be revalidated.
- Historical location records must remain intact.

## **17\. Security & GDPR Compliance**

Location data is sensitive personal data and must be handled carefully.

The system must implement:

- Authenticated location updates.
- Role-based access control.
- Resource-level authorization.
- Secure [Socket.IO](http://Socket.IO) connections.
- Authorized room membership.
- Data minimization.
- Purpose limitation.
- Configurable retention.
- Audit logging for sensitive access.
- Secure transport using HTTPS/WSS.
- Protection against unauthorized historical location access.
- Rate limiting and abuse prevention.

### **17.1 Location Access Rules**

- Customer can access only their own active Ride tracking.
- Driver can access their own location data.
- Operator can access permitted Driver information within their business.
- Fleet Manager access depends on active membership and permissions.
- Admin access must follow assigned permissions and legitimate operational purposes.
- Super Admin access must be auditable.

### **17.2 Privacy Requirements**

The platform must define:

- When Driver location tracking is active.
- What location data is collected.
- Why it is collected.
- Who can access it.
- How long it is retained.
- How Drivers are informed.
- How data access and deletion requests are handled.

### **17.3 Portugal & EU GDPR Considerations**

The implementation must be reviewed against applicable Portugal and EU GDPR requirements.

Specific attention is required for:

- Lawful basis for location processing.
- Transparency and Driver notification.
- Purpose limitation.
- Data minimization.
- Retention limitation.
- Access control.
- Data subject rights.
- Auditability.
- Data protection impact assessment, where applicable.

Technical implementation decisions must not be treated as legal approval.

## **18\. Performance & Scalability**

The system should support high-frequency GPS updates and many simultaneous connections.

Recommended practices:

- Redis for latest location caching.
- Redis GEO integration through Part 14.
- Efficient [Socket.IO](http://Socket.IO) event broadcasting.
- Controlled GPS update frequency.
- Batch location history writes where appropriate.
- Avoid unnecessary database writes for every GPS update.
- Use TTL for temporary location data.
- Use a [Socket.IO](http://Socket.IO) adapter for multi-instance deployment.
- Apply rate limits to location updates.
- Monitor event processing delays.
- Avoid broadcasting location updates to unauthorized or unrelated users.
- Use efficient geospatial distance calculations.
- Avoid unnecessary serialization and repeated database queries.

The platform must distinguish between:

- Latest location cache.
- Part 14 dispatch geospatial index.
- Active Ride tracking.
- Persistent location history.
- Geofence verification data.

These data stores and services serve different purposes and must not be treated as interchangeable.

## **19\. Monitoring & Analytics**

The system should monitor:

- Active online Drivers sending location updates.
- Drivers with stale locations.
- GPS update frequency.
- Average location processing latency.
- [Socket.IO](http://Socket.IO) connected Drivers.
- [Socket.IO](http://Socket.IO) connected Customers.
- Location validation failures.
- Redis location update failures.
- Part 14 GEO integration failures.
- Tracking session failures.
- Location history write failures.
- Reconnection frequency.
- Unauthorized tracking access attempts.
- Geofence verification failures.
- Suspicious location update signals.
- Background job failures.
- Redis reconciliation failures.

These metrics should support operational monitoring and incident investigation.

Sensitive location coordinates must not be unnecessarily included in application logs or monitoring dashboards.

## **20\. Testing Requirements**

Testing must cover unit, integration, security, and failure-recovery scenarios.

All tests must use isolated local test infrastructure.

Do not run tests against production or hosted Supabase databases.

Use a dedicated throwaway PostgreSQL database, local Redis, and mocked external services where applicable.

### **20.1 GPS Location Processing**

- Valid GPS update.
- Invalid coordinates.
- Invalid timestamp.
- Stale location.
- Duplicate update.
- Out-of-order update.
- Poor GPS accuracy.
- Suspicious location jump.
- Invalid speed.
- Invalid heading.
- Sequence number conflict.
- Unauthorized location update.
- Location update after tracking authorization is revoked.

### **20.2 Redis Location Management**

- Store latest Driver location.
- Update latest Driver location.
- Retrieve current location.
- Location TTL expiration.
- Redis connection failure.
- Redis recovery.
- Cache reconciliation.
- Ensure older location cannot overwrite newer location.

### **20.3 Part 14 Integration**

- Valid location update reaches Part 14 integration.
- GEO index receives valid coordinates.
- Stale location is communicated.
- Offline Driver is removed through Part 14.
- Invalid location is not used for matching.
- Redis GEO integration failure is handled safely.
- Part 15 does not duplicate Part 14 availability logic.
- Part 15 does not independently assign or dispatch Rides.

### **20.4** [**Socket.IO**](http://Socket.IO)

- Authenticated Driver connection.
- Unauthorized connection.
- Location update acknowledgement.
- Invalid location error.
- Customer tracking subscription.
- Unauthorized Ride room access.
- Cross-Customer access prevention.
- Operator authorization.
- Fleet Manager permission enforcement.
- Multi-instance event broadcasting.
- Reconnection after network interruption.
- Tracking revocation after Ride completion.
- Tracking revocation after Ride cancellation.

### **20.5 Ride Tracking**

- Customer tracks assigned Driver.
- Customer cannot track another Customer's Ride.
- Customer receives initial location snapshot.
- Driver location updates during pickup approach.
- Driver location updates during active Ride.
- Tracking stops after completion.
- Tracking stops after cancellation.
- Tracking access is revoked after Driver reassignment.
- Stale location is correctly reported.
- Previous Customer cannot receive location after reassignment.

### **20.6 Geofence Verification**

- Driver inside pickup geofence.
- Driver outside pickup geofence.
- Driver with stale location.
- Driver with poor GPS accuracy.
- Invalid pickup coordinates.
- Invalid Driver coordinates.
- Distance calculation accuracy.
- Driver cannot bypass server-side verification.
- Part 15 returns verification result without directly changing Ride status.
- Part 13 controls the final Ride transition.

### **20.7 Location History**

- Valid history record creation.
- Correct Driver association.
- Correct Ride association.
- Duplicate history prevention.
- Historical record authorization.
- Retention policy execution.
- Failed history write recovery.
- Historical data integrity.

### **20.8 Privacy & Security**

- Operator cross-access prevention.
- Fleet Manager permission enforcement.
- Historical location authorization.
- Unauthorized Admin access prevention.
- Unauthorized [Socket.IO](http://Socket.IO) room access.
- Sensitive location data minimization.
- Audit log creation.
- Tracking access revocation.

### **20.9 Performance & Reliability**

- High-frequency GPS updates.
- Multiple simultaneous Drivers.
- Multiple simultaneous Customer tracking sessions.
- Redis failure.
- [Socket.IO](http://Socket.IO) disconnection.
- Backend restart.
- Stale location cleanup.
- Background job retry.
- Multi-instance broadcasting.

## **21\. Pending Business Decisions**

The following decisions must be confirmed before final production configuration.

### **21.1 GPS Configuration**

1. What is the GPS update interval while a Driver is online?
2. What is the GPS update interval during pickup approach?
3. What is the GPS update interval during an active Ride?
4. What is the maximum acceptable location age?
5. What GPS accuracy threshold should be accepted?
6. How long should the latest Driver location remain in Redis?

### **21.2 Location History**

7. Should location history be stored for all online activity or only active Rides?
8. Should every valid GPS update be stored or should updates be sampled?
9. What is the approved location history retention period?
10. Should online operational location history and Ride history be stored separately?

### **21.3 Access & Privacy**

11. Can Operators monitor all their online Drivers?
12. Which location permissions should Fleet Managers receive?
13. Can Customers view Driver location after arrival at pickup?
14. Should Customer tracking continue throughout the Ride?
15. What historical location data should Admin be allowed to access?

### **21.4 Reliability & Geofencing**

16. What happens when a Driver loses GPS permission during an active Ride?
17. Should the application buffer location updates during network interruption?
18. What is the geofence radius for pickup arrival verification?
19. Will automatic arrival detection be enabled?
20. Should the system detect and flag GPS spoofing?
21. What is the fallback when Redis is unavailable?
22. Which [Socket.IO](http://Socket.IO) adapter will be used in production?
23. Which location events must be stored permanently?

These decisions should be documented and approved before final production configuration.

## **22\. Architecture Principles**

The Real-Time Location Tracking module must follow these principles:

1. GPS location updates must be authenticated and validated.
2. The latest location must always represent the latest accepted valid update.
3. Redis must not become the source of truth for Driver eligibility.
4. Part 14 remains the owner of Driver availability and dispatch GEO membership.
5. Part 15 must provide validated location information to Part 14.
6. Part 15 must not implement duplicate Driver availability or matching logic.
7. Part 13 remains the authority for Ride lifecycle and status transitions.
8. Part 15 must not directly change Ride status.
9. Geofence verification must use backend-validated location data.
10. [Socket.IO](http://Socket.IO) must enforce authenticated and authorized room membership.
11. Customers must access only their own authorized Ride tracking.
12. Operator and Fleet Manager access must respect ownership and permissions.
13. Stale location data must not be used for new Driver assignments.
14. Location updates must handle duplicates and out-of-order delivery.
15. Location history must follow approved retention policies.
16. Active Ride tracking must remain independent of ordinary online availability.
17. Sensitive location access must be auditable.
18. The system must support reliable operation across multiple backend instances.
19. Redis and [Socket.IO](http://Socket.IO) failures must not create false location freshness or unauthorized access.
20. Future pricing and financial modules may consume verified location data without duplicating tracking logic.

## **23\. Implementation Dependencies & Existing Architecture Reconciliation**

Before implementation, the developer must inspect the existing codebase and identify reusable components.

### **23.1 Existing Modules to Reuse**

- Part 23 (Authentication and RBAC).
- Driver Management.
- Driver-Operator Association.
- Driver-Vehicle Assignment.
- Driver Eligibility Service.
- Ride Management.
- Ride Assignment.
- Ride Status History.
- Ride Matching & Dispatch.
- Redis infrastructure.
- [Socket.IO](http://Socket.IO) infrastructure.
- Existing background job infrastructure.
- Existing event/outbox infrastructure.
- Audit logging.
- Part 25 (Global Settings) and configuration.

### **23.2 Mandatory Integration Rules**

- Reuse the existing Driver and Ride models.
- Reuse existing Ride assignment relationships.
- Reuse the existing Ride status transition mechanism.
- Reuse the existing Driver availability service from Part 14.
- Reuse the existing Redis connection and infrastructure.
- Reuse the existing [Socket.IO](http://Socket.IO) server and authentication middleware.
- Reuse existing event delivery infrastructure.
- Follow existing Prisma schema and migration conventions.
- Do not introduce duplicate Redis GEO indexes.
- Do not introduce duplicate Driver availability state.
- Do not introduce a second Ride tracking or assignment authority.
- Do not create a separate event delivery system.

### **23.3 Implementation Audit**

Before creating or modifying files, inspect:

1. Current Driver model and relations.
2. Current Ride model and status lifecycle.
3. Existing Driver availability implementation.
4. Existing Part 14 Redis GEO implementation.
5. Existing Redis key naming conventions.
6. Existing [Socket.IO](http://Socket.IO) server initialization.
7. Existing [Socket.IO](http://Socket.IO) authentication and room authorization.
8. Existing background jobs and schedulers.
9. Existing event/outbox infrastructure.
10. Existing Global Settings implementation.
11. Existing audit logging implementation.
12. Existing database indexes and migration history.

The implementation must adapt to the actual codebase rather than assuming every proposed component is missing.

## **24\. Suggested Implementation Phases**

The implementation should be divided into manageable phases.

### **Phase 15A — Architecture Audit & Backend Foundation**

- Audit existing location-related code.
- Identify reusable Redis and [Socket.IO](http://Socket.IO) infrastructure.
- Define location payload and validation schema.
- Define location configuration.
- Define ownership boundaries with Part 13 and Part 14.
- Finalize data model and indexes.

### **Phase 15B — GPS Location Ingestion**

- Implement authenticated location ingestion.
- Implement coordinate validation.
- Implement timestamp and sequence validation.
- Implement duplicate and out-of-order protection.
- Implement latest location management.
- Implement location freshness calculation.

### **Phase 15C — Redis & Part 14 Integration**

- Implement latest location Redis cache.
- Integrate validated location updates with Part 14.
- Integrate stale location notifications.
- Ensure stale locations cannot be used for dispatch.
- Implement cache cleanup and reconciliation.

### **Phase 15D —** [**Socket.IO**](http://Socket.IO) **Live Tracking**

- Implement authenticated real-time location updates.
- Implement Driver tracking acknowledgements.
- Implement authorized Customer tracking subscriptions.
- Implement initial tracking snapshots.
- Implement location broadcasting.
- Implement tracking revocation.
- Implement multi-instance broadcasting support.

### **Phase 15E — Geofencing & Ride Integration**

- Implement geofence distance calculations.
- Implement pickup arrival verification.
- Integrate verification with Part 13.
- Ensure Part 13 controls final Ride status transitions.
- Implement tracking lifecycle synchronization with Ride assignment and status changes.

### **Phase 15F — Location History & Privacy**

- Implement the approved location history model.
- Implement configurable history persistence.
- Implement retention and cleanup.
- Implement historical access authorization.
- Implement audit logging for sensitive access.

### **Phase 15G — Reliability, Monitoring & Testing**

- Implement stale location cleanup.
- Implement Redis reconciliation.
- Implement tracking session recovery.
- Implement monitoring metrics.
- Implement failure handling.
- Complete integration, security, and performance tests.

## **25\. Definition of Done**

Part 15 will be considered complete only when:

- GPS updates can be received from authenticated Drivers.
- Location payloads are validated.
- Duplicate and out-of-order updates are handled correctly.
- Latest validated Driver location is maintained.
- Location freshness is calculated and enforced.
- Redis latest location cache works correctly.
- Part 14 receives validated location updates.
- Part 14 remains the sole authority for dispatch GEO membership and Driver availability.
- Stale Drivers are excluded from new dispatch matching.
- [Socket.IO](http://Socket.IO) authentication and authorization work correctly.
- Customers can track only their own assigned Driver.
- Initial location snapshots are available.
- Live location updates are broadcast correctly.
- Tracking access is revoked after Ride completion or cancellation.
- Tracking access is synchronized with Driver reassignment.
- Operator and Fleet Manager permissions are enforced.
- Pickup geofence verification works correctly.
- Part 13 controls the final Ride arrival status transition.
- Location history follows the approved storage and retention strategy.
- Sensitive location access is auditable.
- Redis and [Socket.IO](http://Socket.IO) failure scenarios are handled safely.
- Background cleanup and reconciliation work correctly.
- Tests cover critical security and integration scenarios.
- Type-check, lint, formatting, and relevant test suites pass.
- No duplicate Ride lifecycle, availability, dispatch, or event delivery logic has been introduced.
- No production or hosted database has been used for testing.
- All approved business decisions are documented.

## **26\. Related Implementation Documents**

This module depends on:

1. Basic Backend Setup
2. TVDE Operator Management
3. Fleet Manager Management
4. Driver Registration
5. Driver Document Management & Verification
6. Driver-Operator Association
7. Vehicle Management
8. Driver-Vehicle Assignment
9. Driver Eligibility Management
10. Driver Eligibility & Dispatch Integration
11. Notifications & Expiry Monitoring
12. IMT Integration & Verification
13. Ride Management
14. Ride Matching & Dispatch System

### **Next Recommended Specifications**

- **Part 16 – Fare Calculation & Pricing System**
- **Part 17 – Payment Management System**
- **Part 18 – Wallet & Transaction Management System**
- **Cancellation & Refund Management System**

---

## ADR Alignment (Phase 4)

- **Ride link (ADR-010).** Location Tracking depends on Driver and Redis. It is linked to a Ride through events (`ride.driver.assigned`, `ride.started`, `ride.completed`, `ride.cancelled`), not through a build-time dependency on the Ride module.
- **Identifiers (ADR-002).** `driverId` is `Driver.id` in all keys, payloads and rooms.
- **Events (ADR-004).** Socket.IO colon events such as `ride:request` and `driver:location:update` are transport events and stay in their own namespace (Platform Event Catalogue §6).
