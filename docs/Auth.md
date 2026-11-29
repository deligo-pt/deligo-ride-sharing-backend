# Deligo Authentication API

> **Web ও Mobile developer-দের জন্য customer flow-এর পূর্ণ guide (English):** [Customer Authentication, Profile & Contact Verification](./customer-auth.md)

এই নথি বর্তমান Express route, controller, validation schema এবং auth service অনুযায়ী লেখা। API prefix `/api/v1`; তাই নিচের প্রতিটি path-এর আগে `/api/v1` বসবে। Local server-এর port `PORT` setting থেকে আসে (code ও `.env.example`-এ default `3000`)। JSON body-যুক্ত request-এ `Content-Type: application/json` পাঠান।

## Endpoint তালিকা

| Method ও path | ব্যবহারকারী | Authentication | কাজ |
|---|---|---|---|
| `POST /auth/customer/request-otp` | Customer | Public | Email বা Portuguese phone-এ OTP পাঠায়; পরিচিত account হলে login, নতুন হলে signup |
| `POST /auth/customer/verify-otp` | Customer | Public | OTP যাচাই করে login করায় বা account তৈরি করে |
| `POST /auth/customer/resend-otp` | Customer | Public | একই session-এ নতুন OTP পাঠায় |
| `POST /auth/google` | Customer | Public | Google login/signup |
| `POST /auth/facebook` | Customer | Public | Facebook login/signup |
| `POST /auth/apple` | Customer | Public | Apple login/signup |
| `POST /auth/driver/signup` | Driver | Public | Email ও password দিয়ে signup শুরু |
| `POST /auth/driver/resend-otp` | Driver | Public | Driver signup OTP পুনরায় পাঠায় |
| `POST /auth/driver/verify-otp` | Driver | Public | OTP যাচাই করে driver account তৈরি করে |
| `POST /auth/driver/login` | Driver | Public | Password login |
| `POST /auth/fleet-manager/signup` | Fleet Manager | Public | Email ও password দিয়ে signup শুরু |
| `POST /auth/fleet-manager/resend-otp` | Fleet Manager | Public | Signup OTP পুনরায় পাঠায় |
| `POST /auth/fleet-manager/verify-otp` | Fleet Manager | Public | OTP যাচাই করে fleet manager account তৈরি করে |
| `POST /auth/fleet-manager/login` | Fleet Manager | Public | Password login |
| `POST /auth/admin/login` | Admin | Public | Password login; SUPER_ADMIN access label-সহ Admin-ও |
| `POST /auth/admin/create` | `ADMIN`, `SUPER_ADMIN` | Bearer access token | নতুন Admin-কে invitation পাঠায় |
| `POST /auth/admin/resend-invite` | আমন্ত্রিত Admin | Public | Invitation email আবার পাঠায় |
| `POST /auth/admin/set-password` | আমন্ত্রিত Admin | Public; invitation token body-তে | Password সেট ও account activate করে |
| `POST /auth/admin/forget-password` | নিচের section দেখুন | Public | Password reset OTP পাঠায় |
| `POST /auth/admin/reset-password` | নিচের section দেখুন | Public; reset session ও OTP body-তে | নতুন password সেট করে |
| `POST /auth/refresh-token` | যেকোনো session | Refresh cookie অথবা body token | Refresh token rotate করে নতুন access token দেয় |
| `POST /auth/logout` | যেকোনো session | Refresh token এবং/অথবা Bearer | Session revoke করে এবং refresh cookie মুছে দেয় |
| `POST /profile/me/contact/request-otp` | Customer | Bearer | বাদ পড়া (unverified) email/phone-এ OTP পাঠায় |
| `POST /profile/me/contact/verify-otp` | Customer | Bearer | OTP যাচাই করে email/phone যোগ করে |

**গুরুত্বপূর্ণ:** `POST /auth/login` নামে কোনো route নেই, এবং customer-এর কোনো password login নেই। Customer, driver ও fleet manager-এর OTP route আলাদা; এক flow-এর `authSessionId` অন্য flow-এর route-এ চলে না। Driver ও fleet manager-এর forgot/reset password route code-এ comment করা আছে।

## Request ও response-এর সাধারণ নিয়ম

সফল response controller অনুযায়ী `success`, `statusCode`, `message` এবং প্রয়োজনমতো `data` দেয়:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Logged in successfully",
  "data": {}
}
```

Error response-এ `success: false`, `statusCode`, `message`, `code` ও `errorSources` থাকে; development environment-এ `stack`-ও থাকতে পারে। Validation error সাধারণত `422 VALIDATION_ERROR`।

ভুল OTP-এর error-এ কত বার চেষ্টা বাকি তা `meta.attemptsRemaining`-এ থাকে (customer, driver, fleet manager, contact ও password reset)। শেষ চেষ্টাও ভুল হলে `429` এবং `attemptsRemaining: 0`:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Invalid verification code",
  "code": "BAD_REQUEST",
  "errorSources": [{ "path": "", "message": "Invalid verification code" }],
  "meta": { "attemptsRemaining": 4 }
}
```

### Contact ও password validation

- Customer OTP-এর `request-otp` ও `verify-otp`-এ `email` এবং `contactNumber`-এর মধ্যে **ঠিক একটি** দিতে হবে; দুইটি বা কোনোটিই না দিলে `422`।
- Driver/fleet manager signup এবং সব password login শুধু `email` দিয়ে হয়।
- `contactNumber` অবশ্যই Portuguese `+351` নম্বর হতে হবে। National/spaced format গ্রহণ করে এবং E.164-এ normalize হয়। অন্য দেশের নম্বর প্রত্যাখ্যাত হয়।
- Email trim ও lowercase হয়।
- Signup এবং admin password: কমপক্ষে ৮ অক্ষর, uppercase, lowercase, digit এবং special character থাকতে হবে।
- Login password কেবল non-empty হতে হবে।
- `identifier`, `phone`, `firstName` ইত্যাদি schema-তে না থাকা field-এর ওপর নির্ভর করবেন না। Zod object-এর অজানা property বাদ যায়; প্রয়োজনীয় field না থাকলে validation ব্যর্থ হবে।

## Customer OTP login/signup

### OTP পাঠানো

`POST /api/v1/auth/customer/request-otp`

```json
{
  "email": "customer@example.com",
  "referralCode": "DLABC234"
}
```

অথবা:

```json
{ "contactNumber": "912 345 678" }
```

`email` বা `contactNumber` থেকে একটি আবশ্যক; `referralCode` optional, শুধু নতুন account-এ প্রযোজ্য। Response `200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Verification code sent successfully",
  "data": {
    "authSessionId": "00000000-0000-4000-8000-000000000000",
    "channel": "EMAIL",
    "maskedTarget": "c***r@example.com",
    "expiresIn": 300
  }
}
```

Response-এ account নতুন কিনা বলা হয় না। প্রতি contact-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি code। ভুল `referralCode`-এ `400`; এতে cooldown শুরু হয় না এবং ঘণ্টার limit-এও গোনা হয় না। Cooldown চলাকালে করা request-ও ঘণ্টার limit-এ গোনা হয় না।

### OTP যাচাই

`POST /api/v1/auth/customer/verify-otp`

```json
{
  "authSessionId": "00000000-0000-4000-8000-000000000000",
  "email": "customer@example.com",
  "otp": "123456"
}
```

Session-এর একই `email` অথবা `contactNumber` দিতে হবে; `otp` ছয়টি digit। নতুন customer হলে `201`, `data.isNewUser: true`; পুরোনো customer হলে `200`, `data.isNewUser: false`। উভয় ক্ষেত্রেই `data.user` ও `data.tokens` ফেরত আসে।

Token delivery অন্য login endpoint-গুলোর মতোই: refresh token সব সময় `HttpOnly` cookie-তে সেট হয়। Web response-এর `data.tokens`-এ শুধু `accessToken` ও `expiresIn` থাকে; `refreshToken` JSON-এ আসে শুধু mobile client-এর জন্য (`x-client-platform: mobile`)। Customer OTP session 1 দিনের।

### OTP পুনরায় পাঠানো

`POST /api/v1/auth/customer/resend-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000" }
```

Response `200`-এ একই `authSessionId`; আগের code আর চলে না।

## Driver ও Fleet Manager signup

### Signup শুরু

- `POST /api/v1/auth/driver/signup`
- `POST /api/v1/auth/fleet-manager/signup`

```json
{
  "email": "driver@example.com",
  "password": "Password123!",
  "referralCode": "DLABC234"
}
```

`email` ও `password` আবশ্যক; `referralCode` optional। Response `200`-এর `data`-তে `authSessionId`, `channel` (`EMAIL`), `maskedTarget`, `expiresIn`। Email আগে থেকে থাকলে `409`; ভুল referral code-এ `400`।

### Signup OTP resend

- `POST /api/v1/auth/driver/resend-otp`
- `POST /api/v1/auth/fleet-manager/resend-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000" }
```

`email`/`contactNumber` optional; দিলে session-এর contact-এর সঙ্গে মিলতে হবে।

### Signup OTP verify

- `POST /api/v1/auth/driver/verify-otp`
- `POST /api/v1/auth/fleet-manager/verify-otp`

```json
{
  "authSessionId": "00000000-0000-4000-8000-000000000000",
  "email": "driver@example.com",
  "otp": "482913",
  "includeRefreshToken": true
}
```

`authSessionId`, `email` ও ছয়-সংখ্যার `otp` আবশ্যক; `includeRefreshToken` optional। সফল হলে `201`, `data.user` ও `data.tokens`; refresh cookie-ও সেট হয় (1 দিন)। Account `PENDING_VERIFICATION` অবস্থায় তৈরি হয়, সঙ্গে wallet এবং Driver-এর `DriverProfile` বা Fleet Manager-এর `FleetManagerProfile`।

Driver ও fleet manager-এর code সব environment-এই random; `123456` শুধু customer flow-এর test contact-এর জন্য।

## Password login

| Role | Path | গ্রহণযোগ্য account role |
|---|---|---|
| Driver | `/api/v1/auth/driver/login` | `DRIVER` |
| Fleet Manager | `/api/v1/auth/fleet-manager/login` | `FLEET_MANAGER` |
| Admin | `/api/v1/auth/admin/login` | `ADMIN` (SUPER_ADMIN access label-সহ Admin-ও) |

```json
{
  "email": "driver@example.com",
  "password": "Password123!",
  "rememberMe": true,
  "includeRefreshToken": true
}
```

শুধু email দিয়ে login হয়; phone দিয়ে নয়। `rememberMe` default `false`; `true` হলে refresh session 30 দিনের। `includeRefreshToken` optional mobile signal।

সফল response `200`; `data.user` এবং `data.tokens` থাকে। ভুল credentials-এ `401 Invalid credentials`; সঠিক credentials হলেও অন্য role হলে `403`। Suspended বা deactivated account `403` পায়। `PENDING_VERIFICATION` driver ও fleet manager login করতে পারেন (onboarding-এর জন্য), কিন্তু **এই অবস্থায় refresh `403` দেয়**; তাই access token-এর মেয়াদ (15 মিনিট) শেষ হলে আবার login করতে হয়।

## Social login (Customer)

সব endpoint public `POST`; successful response `200` এবং `data.user`, `data.tokens` দেয়। Body-তে `rememberMe` default `true`, `preferredLanguage` (`EN`/`PT`, default `EN`), `referralCode` ও `includeRefreshToken` optional।

| Path | আবশ্যক body field | Provider token |
|---|---|---|
| `/api/v1/auth/google` | `idToken` | Google ID token; configured audience ও verified email পরীক্ষা হয় |
| `/api/v1/auth/facebook` | `accessToken` | Facebook user access token; server Facebook API দিয়ে যাচাই করে |
| `/api/v1/auth/apple` | `idToken` | Apple identity token; optional `user: { "firstName": "...", "lastName": "..." }` |

Linked provider account থাকলে সেটি দিয়ে login হয়। Verified provider email দিয়ে বিদ্যমান account link করা কেবল customer account-এর ক্ষেত্রে অনুমোদিত; অন্য role বা অযোগ্য account-এ `403`। Unverified provider email অন্য account-এ থাকলে `409`। Invalid provider token সাধারণত `401`; invalid referral code `400`। Facebook profile email-কে service verified বলে ধরে না।

## Access/refresh token, cookie ও platform

Access token-এর default lifetime 15 মিনিট। Refresh session default 1 দিন; `rememberMe: true` হলে 30 দিন। Login, social login, signup verify এবং refresh endpoint refresh token-কে `refreshToken` নামের `httpOnly` cookie-তেও সেট করে; cookie path `/api/v1/auth`। `Secure` production-এ, অথবা `SAMESITE_COOKIE=none` হলে চালু। Cookie-তে JavaScript access পায় না।

সব token-returning endpoint (customer OTP verify সহ):

- Default web response `data.tokens`: `accessToken`, `expiresIn`; refresh token cookie-তে থাকে।
- Mobile response-এ JSON-এ `refreshToken`-ও থাকে এবং cookie-ও সেট হয়।
- Mobile signal: `x-client-platform` বা `x-platform`-এর মান `mobile`, `android`, `ios`; অথবা body-তে `includeRefreshToken: true`; অথবা native app User-Agent (`okhttp`, `Dart`, `CFNetwork`, `Expo`, `ReactNative`)। Platform header দিলে সেটিই অগ্রাধিকার পায়; অন্য মান web হিসেবে গণ্য হয়।
- Browser request-এ mobile header দেবেন না। Mobile app JSON-এ পাওয়া refresh token Keychain/SecureStore-এ রাখবে।
- Web client সব auth request `credentials: 'include'` দিয়ে পাঠাবে, আর তার origin `CORS_ORIGIN`-এ থাকতে হবে। CORS-এ `X-Client-Platform` ও `X-Platform` header অনুমোদিত।

`POST /api/v1/auth/refresh-token`-এ body optional। Server প্রথমে body `refreshToken`, না থাকলে `refreshToken` cookie নেয়। Body token থাকলে cookie-র চেয়ে সেটি অগ্রাধিকার পায়।

```json
{ "refreshToken": "{{refreshToken}}" }
```

Refresh token প্রতিবার rotate হয়। Response `200`।

- Token **cookie** থেকে এলে (body-তে `refreshToken` নেই) নতুন refresh token শুধু cookie-তে যায়। `includeRefreshToken: true`, platform header বা User-Agent দিয়েও তা JSON-এ পাওয়া যায় না। তাই cookie jar-নির্ভর mobile app-কেও body-তে token পাঠাতে হবে।
- Token **body** থেকে এলে উপরের platform নিয়ম অনুযায়ী mobile client JSON-এ নতুন token পায়।
- আগে rotate হওয়া token আবার পাঠালে user-এর সব session বাতিল হয় (একই সময়ে দুটি request হলেও), তাই client একবারে একটিই refresh request পাঠাবে।
- Logout করা বা বাতিল করা session-এর token পাঠালে শুধু `401`; অন্য device login অবস্থায় থাকে।

প্রতিটি protected request-এ database থেকে account status যাচাই হয়। Suspended, deactivated বা soft-deleted account সঙ্গে সঙ্গে `401` পায়। `PENDING_VERIFICATION` অবস্থায় শুধু Driver ও Fleet Manager (onboarding-এর জন্য) access পায়।

কারও email প্রথমবার প্রমাণিত হলে (email OTP, অথবা verified Google/Apple), আর account-টি আগে unverified social login দিয়ে তৈরি হয়ে থাকলে, আগের সব sign-in link, session, push token ও phone number মুছে যায়। যে email অন্য account-এ আছে, unverified social login দিয়ে সেটি ব্যবহার করলে `409`।

### Logout

`POST /api/v1/auth/logout`

```json
{
  "refreshToken": "{{refreshToken}}",
  "fcmToken": "{{fcmToken}}",
  "clearFcmToken": true
}
```

সব field optional। Web client `refreshToken` cookie পাঠায়, mobile client body-তে। `Authorization: Bearer <accessToken>` header-ও optional।

- **সব সময় সর্বশেষ refresh token পাঠান।** যে session-এর token, server সেটি বাতিল করে।
- সঙ্গে **অন্য** session-এর valid access token থাকলে (যেমন refresh-এর আগের token) **দুটি session-ই** বাতিল হয়, এবং দুটির access token সঙ্গে সঙ্গে অচল হয়।
- ভুল বা মেয়াদোত্তীর্ণ Bearer header উপেক্ষা করা হয়; এজন্য `401` হয় না। মেয়াদোত্তীর্ণ refresh token দিয়েও logout করা যায়। এই server-এর sign না করা refresh token-এ কিছু বাতিল হয় না।
- শুধু refresh-এর আগের access token পাঠালে (refresh token ছাড়া), অথবা আগেই rotate হওয়া refresh token পাঠালে, **বর্তমান session চালু থেকে যায়**।
- চলমান refresh request শেষ হওয়ার পর logout করুন।
- `fcmToken` দিলে সংশ্লিষ্ট user-এর push token শুধু সেটির সঙ্গে মিললে মোছে; না দিলে default-এ মোছে। `clearFcmToken: false` দিলে রাখা হয়।

Response `200` (বাতিল করার মতো session না থাকলেও); refresh cookie clear করা হয়।

## Customer-এর বাদ পড়া email/phone যোগ করা

Login করা **customer** শুধু **যে contact এখনো verified নয়** সেটি যোগ করতে পারেন: email যখন `isEmailVerified` `false`, phone যখন `isPhoneVerified` `false`। **Verified email বা phone এখান থেকে বদলানো যায় না** (`409`, message: `Verified contact cannot be replaced directly`), নতুন value আগেরটির মতো হলেও। না হলে চুরি হওয়া একটি session দিয়েই account অন্যের contact-এ সরিয়ে নেওয়া যেত। বর্তমানে verified contact বদলানোর কোনো self-service flow নেই। নতুন contact-এ পাঠানো OTP যাচাই না হওয়া পর্যন্ত কিছুই সংরক্ষিত হয় না। দুটি endpoint-এই Bearer access token লাগে; driver, fleet manager ও admin `403` পায়।

### 1. OTP পাঠানো

`POST /api/v1/profile/me/contact/request-otp`

```json
{ "type": "EMAIL", "email": "new@example.com" }
```

```json
{ "type": "PHONE", "phone": "912 345 678" }
```

`type` অনুযায়ী শুধু সেই field দিতে হবে। Phone অবশ্যই Portuguese `+351` নম্বর (SMS login-এর মতোই); E.164-এ normalize হয়। Response `200`: `authSessionId`, `channel`, `maskedTarget`, `expiresIn`।

- অন্য account-এ যাচাই করা email/phone হলে `409` (soft-deleted account-এর contact, এবং staff/driver-এর unverified email-ও)।
- নিজের account-এ ওই ধরনের contact আগে থেকেই verified থাকলে `409` `Verified contact cannot be replaced directly`। এ ক্ষেত্রে কোনো code পাঠানো হয় না এবং কোনো send limit খরচ হয় না।
- প্রতি contact-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি code (login OTP-এর সঙ্গে একই limit); প্রতি account-এ ঘণ্টায় ৫টি। Cooldown-এ আটকে যাওয়া request এই ঘণ্টার limit-গুলোতে গোনা হয় না। তবে প্রতি account ও endpoint-এ ১৫ মিনিটে ১০টি request-এর সাধারণ limit সব request গোনে।
- পাঠানো না গেলে `502`।
- শুধু `NODE_ENV=development`-এ `*@deligo.test` ও `+35191000000X`-এর code `123456`।
- আলাদা resend endpoint নেই; cooldown-এর পর আবার request করুন।

### 2. OTP যাচাই

`POST /api/v1/profile/me/contact/verify-otp`

```json
{ "authSessionId": "00000000-0000-4000-8000-000000000000", "otp": "123456" }
```

Response `200`-এ হালনাগাদ profile ফেরত আসে; contact verified হিসেবে সংরক্ষিত হয় এবং পরে সেটি দিয়ে OTP login করলে একই account খোলে।

- যে account request করেছিল শুধু সেটিই session ব্যবহার করতে পারে। অন্য কেউ `404` পায়, এবং এতে মালিকের attempt কমে না।
- Code একবারই ব্যবহার করা যায়। ৫ম ভুল code-এ `429` দিয়ে session শেষ হয়; এরপর `404`।
- Contact session login/signup route-এ, বা login session এখানে ব্যবহার করলে `400 OTP_FLOW_MISMATCH`।
- এর মধ্যে অন্য account contact-টি যাচাই করে ফেললে `409`।
- Code পাঠানোর পরে ওই ধরনের contact অন্য কোনোভাবে verified হয়ে গেলে (যেমন আগে চাওয়া আরেকটি code দিয়ে) `409` `Verified contact cannot be replaced directly`; কিছুই বদলায় না।
- অন্য কোনো account-এ contact-টি **unverified** অবস্থায় থাকলে সেখান থেকে সরিয়ে দেওয়া হয়।

### Message-এর ভাষা

Email ও SMS user-এর `preferredLanguage` (`en`/`pt`) অনুযায়ী যায় এবং স্পষ্টভাবে বলে যে code-টি **contact যাচাই** করার জন্য (`verify your contact` / `verificar o seu contacto`)। Email template: `contact-verification.ejs`; SMS text: `profile.constant.ts`। Portuguese SMS-এ ইচ্ছা করে accent-ওয়ালা অক্ষর নেই (GSM-7)। Login/signup OTP-এর message বদলায়নি।

## Profile preference

`PATCH /api/v1/profile/me` দিয়ে customer `firstName`, `lastName`, `avatar`, `countryCode`, `preferredLanguage`, `homeAddress`, `workAddress`, `emergencyContactNumber` বদলাতে পারেন (সব optional)।

| Field | নিয়ম |
|---|---|
| `preferredLanguage` | `en` বা `pt` (যেকোনো case); default `en`। `GET /profile/me` lowercase দেয়। Login response-এর `user.preferredLanguage` এবং social login-এর request আগের মতো `EN`/`PT` |
| `countryCode` | ISO 3166-1 alpha-2, যেমন `PT` |
| `avatar` | আগে `POST /upload` (`folder=avatars`) দিয়ে upload করে পাওয়া URL |

`phone` পাঠালে `422`; `email` উপেক্ষা করা হয়। বাদ পড়া email/phone উপরের contact endpoint দিয়ে যোগ করা যায়; verified হলে বদলানো যায় না। `GET /profile/me` এখন `isEmailVerified`, `isPhoneVerified`, `avatar`, `countryCode`, `preferredLanguage`-ও দেয়।

## Admin invitation

### Admin তৈরি

`POST /api/v1/auth/admin/create`-এ `ADMIN` বা `SUPER_ADMIN` Bearer token আবশ্যক:

```json
{
  "firstName": "Sam",
  "lastName": "Admin",
  "email": "sam.admin@example.com",
  "role": "ADMIN"
}
```

`role` `ADMIN` বা `SUPER_ADMIN`; default `ADMIN`। `SUPER_ADMIN` কেবল SUPER_ADMIN তৈরি করতে পারে। সফল response `201`; invite token response body-তে নয়, invitation email link-এ থাকে। Token ২৪ ঘণ্টা কার্যকর এবং URL `ADMIN_FRONTEND_URL`-এর `/set-password?token=...` path ব্যবহার করে।

### Password সেট

`POST /api/v1/auth/admin/set-password` public; email invite থেকে পাওয়া token body-তে দিতে হবে:

```json
{
  "token": "<invitation token>",
  "password": "NewAdmin123!"
}
```

সফল হলে `200`; account activate হয়, password সেট হয়, invitation token একবার ব্যবহার করে invalid হয়, এবং আগের সব session বাতিল হয়। ভুল/মেয়াদোত্তীর্ণ token-এ `400`।

### Invitation আবার পাঠানো

`POST /api/v1/auth/admin/resend-invite`, body `{ "email": "sam.admin@example.com" }`। সফল হলে `201`। ওই email-এ admin account না থাকলে `404`; password আগে থেকে সেট থাকলে বা account আর pending না হলে `400`।

### Password reset

`POST /api/v1/auth/admin/forget-password`

```json
{ "email": "sam.admin@example.com" }
```

Path-এ `admin` থাকলেও যেকোনো `ACTIVE`, non-customer account (admin, driver, fleet manager) এটি ব্যবহার করতে পারে। Response `200`; `data.result`-এ `resetSessionId`, `channel`, `maskedTarget`, `expiresIn`, `message` থাকে (code পাঠানো হলে `maxAttempts`-ও)। Account না থাকলে বা অযোগ্য হলেও `200` আসে, কিন্তু কোনো code পাঠানো হয় না। প্রতি email-এ ৬০ সেকেন্ড cooldown ও ঘণ্টায় ৫টি request।

`POST /api/v1/auth/admin/reset-password`

```json
{
  "resetSessionId": "00000000-0000-4000-8000-000000000000",
  "otp": "482913",
  "password": "NewAdmin123!"
}
```

সফল হলে `200` এবং ওই user-এর সব session বাতিল হয়। ভুল code-এ `400` ও `meta.attemptsRemaining`; ৫ম ভুলে `429`। অজানা, মেয়াদোত্তীর্ণ বা ব্যবহৃত reset session-এ `400` (একই ID-তে ৫ বারের বেশি চেষ্টা হলে `429`)। `resetSessionId` UUID না হলে `422`।

- প্রতি reset session-এ সর্বোচ্চ ৫টি code যাচাই হয়, একসাথে অনেক request এলেও। Code একবারই ব্যবহার করা যায়।
- ১৫ মিনিটের request limit: প্রতি IP-তে ২০টি, প্রতি reset session-এ ১০টি, এবং প্রতি account-এ (তার সব reset session মিলিয়ে) ১০টি। Validation-এ বাতিল হওয়া request-ও (যেমন দুর্বল password) এতে গোনা হয়। Limit পার হলে `429` ও `Retry-After`।

## প্রধান status ও error

| Status | Auth-এ দেখা যায় এমন কারণ |
|---|---|
| `200` | OTP পাঠানো, login, social login, refresh, logout, admin password সেট/reset |
| `201` | Customer OTP দিয়ে নতুন account, driver/fleet signup verify, admin invite তৈরি বা পুনরায় পাঠানো |
| `400` | ভুল/মেয়াদোত্তীর্ণ OTP, session contact mismatch, `OTP_FLOW_MISMATCH`, invalid referral/invite token |
| `401` | ভুল credentials, invalid/expired/reused refresh token, invalid Bearer (protected route) বা provider token |
| `403` | ভুল role, suspended/deactivated account, `ACTIVE` নয় এমন account-এর refresh, অনুমোদনহীন SUPER_ADMIN invite |
| `404` | OTP/signup/contact session পাওয়া যায়নি বা মেয়াদ শেষ |
| `409` | Email/phone আগেই ব্যবহৃত; অথবা verified contact বদলানোর চেষ্টা |
| `422` | Body/schema validation ব্যর্থ |
| `429` | Auth rate limit, OTP cooldown/send/resend limit বা ভুল OTP attempt limit |
| `500` | Admin invitation email পাঠাতে না পারা (`EMAIL_DELIVERY_FAILED`) সহ অপ্রত্যাশিত server error |
| `502` | OTP email বা SMS পাঠানো যায়নি (`OTP_EMAIL_DELIVERY_FAILED`, `SMS_DELIVERY_FAILED`) |

OTP ৬ digit এবং default ৫ মিনিট কার্যকর; signup ও customer OTP session default ১৫ মিনিট। Resend-এ ৬০ সেকেন্ড cooldown ও প্রতি session-এ সর্বোচ্চ ৩টি resend। ৫টি ভুল code-এর পর session শেষ হয় (customer, driver, fleet manager route-এ পরের চেষ্টাও `429`; contact route-এ `404`)। Auth route-এ সাধারণ limiter-ও আছে (refresh, logout ও password reset যাচাই বাদে; reset-এর limit উপরের Password reset অংশে): ১৫ মিনিটে প্রতি IP ও route-এ ২০টি; প্রতি `email`, `contactNumber`, `authSessionId` বা `token`-এ ১০টি।

প্রতিটি OTP session শুধু নিজের flow-তে (customer, driver, fleet manager, contact) ব্যবহার করা যায়; অন্য flow-এর verify বা resend route-এ পাঠালে `400 OTP_FLOW_MISMATCH`। Resend করলে ভুল attempt-এর হিসাব reset হয় না। SMS OTP শুধু verified phone number-এর account-এ login করায়।

## প্রাসঙ্গিক environment config

| Variable | কাজ |
|---|---|
| `JWT_SECRET`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | JWT signing secret; production-এ `JWT_ACCESS_SECRET` আবশ্যক এবং secret placeholder হতে পারবে না |
| `JWT_ACCESS_EXPIRES_IN` | Access-token expiry; default `15m` |
| `JWT_REFRESH_EXPIRES_IN_DEFAULT`, `JWT_REFRESH_EXPIRES_IN_REMEMBER` | Refresh expiry; default `1d` / `30d` |
| `OTP_EXPIRES_IN_SECONDS`, `SIGNUP_SESSION_TTL_SECONDS` | OTP/session lifetime; default `300` / `900` |
| `SAMESITE_COOKIE` | `lax` (default), `strict` অথবা `none` |
| `SMTP_*`, `EMAIL_FROM_NAME`, `EMAIL_FROM_ADDRESS` | OTP, welcome ও admin invitation email; production-এ `SMTP_USER` ও `SMTP_PASS` আবশ্যক |
| `BULKGATE_APPLICATION_ID`, `BULKGATE_APPLICATION_TOKEN` | SMS OTP; production-এ আবশ্যক |
| `NODE_ENV` | না দিলে `production`। `development` শুধু নিজের machine-এর জন্য: error stack, না-পাঠানো message console-এ, এবং test account-এ `123456` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID` | Google token audience |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Facebook token যাচাই |
| `APPLE_CLIENT_ID`, `APPLE_BUNDLE_ID` | Apple token audience। সব environment-এ আসল Apple token-ই যাচাই হয়; কোনো demo mode নেই |
| `ADMIN_FRONTEND_URL` | Admin invitation link-এর base URL |

পূর্ণ config ও environment setup-এর জন্য `.env.example` দেখুন।
