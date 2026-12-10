# Shared: Push Device Tokens

## 1. Save a token

`PATCH /api/v1/users/fcm-token`

```json
{ "fcmToken": "fcm-device-token" }
```

Requires a Bearer token. `fcmToken` must be a non-empty string.

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "FCM token saved successfully",
  "data": {
    "message": "FCM token saved successfully."
  }
}
```

The same token is removed from any other user before it is saved to this one.

## 2. When to save

- After sign-in.
- After Firebase refreshes the token.
- After the user enables notifications.
- After app launch/reconnect if the token changed.

## 3. Logout

`POST /api/v1/auth/logout`

```json
{
  "refreshToken": "<latest>",
  "fcmToken": "<this device>"
}
```

- `fcmToken` clears the saved token only if it matches this device.
- Omit it and the account's token is cleared regardless of device.
- `clearFcmToken: false` keeps it.

`POST /api/v1/auth/logout-all` clears the token.

## 4. Invalid tokens

If Firebase reports an invalid/unregistered token, the server clears it automatically. The client
should request a fresh token and save it again.

## 5. UI rules

- Never send a token without a signed-in session.
- Do not store the token as the user id.
- Re-save after a token refresh.
- A push is best-effort; the in-app inbox is durable.
