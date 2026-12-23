# Shared: Push Device Registration (FID)

Push notifications are sent to a **Firebase Installation ID (FID)**. FCM registration tokens are no
longer accepted: `PATCH /api/v1/users/fcm-token` has been removed.

## 1. Register the device

`PATCH /api/v1/users/fid`

```json
{ "fid": "cXjT3h9kQm2yVbN1pLrS4a" }
```

Requires a Bearer token. `fid` is 1 to 64 characters of `A-Z a-z 0-9 _ -`. Any other field,
including `fcmToken`, is rejected with `422`.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "FID saved successfully.",
  "data": {
    "message": "FID saved successfully."
  }
}
```

An account has one FID: the last device to register gets the pushes. The same FID is removed from
any other user before it is saved to this one.

## 2. Client setup

| SDK | Minimum version |
|---|---|
| Android `firebase-messaging` | 25.1.0 |
| Apple `FirebaseMessaging` | 12.16.0 |
| Web `firebase/messaging` | 12.14.0 |
| Flutter `firebase_messaging` | 17.0.0 |

Turn on FID registration and use `register()` and `onRegistered` instead of `getToken()` and
`onTokenRefresh`. See the
[Firebase migration guide](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids).

## 3. When to register

Send the FID, even if it has not changed:

- After every sign-in.
- On every app launch or reconnect while signed in.
- Whenever `onRegistered` fires.
- After the user enables notifications.

The server clears the stored FID more often than the device changes it (section 5), so do not skip
the call because the value is the same.

## 4. Logout

`POST /api/v1/auth/logout`

```json
{
  "refreshToken": "<latest>",
  "fid": "<this device>"
}
```

- `fid` clears the saved FID only if it matches this device.
- Omit it and the account's FID is cleared regardless of device.
- `clearFid: false` keeps it.

## 5. When the server clears the FID

- Logout and logout-all.
- Revoking one session, or all other sessions. This can clear the FID of the device you are on, so
  register again afterwards.
- Password change or reset.
- Refresh-token reuse.
- An unverified email account being claimed by its owner.
- Admin suspension, deactivation or block, and a KYC decision that leaves the account not active.
  The notice about that decision is still pushed.
- Firebase reporting the FID as not registered.

## 6. UI rules

- Never send a FID without a signed-in session.
- Do not use the FID as the user id.
- A push is best-effort; the in-app inbox is durable.
