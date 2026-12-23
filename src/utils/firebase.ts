import {
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import * as path from 'path';
import * as fs from 'fs';
import { config } from '../config';

function initFirebase(): App {
  if (getApps().length > 0) {
    return getApp();
  }

  const absolutePath = path.resolve(config.firebase.serviceAccountPath);

  if (!fs.existsSync(absolutePath)) {
    if (config.isDevelopment) {
      console.info(
        `ℹ️ [Firebase] FCM not configured: no service account file at ${config.firebase.serviceAccountPath}`,
      );
    } else {
      console.error(`❌ Firebase service account file not found at: ${absolutePath}`);
      console.error('   Set FIREBASE_SERVICE_ACCOUNT_PATH in your .env to the correct path.');
    }
    return initializeApp();
  }

  const serviceAccount = JSON.parse(fs.readFileSync(absolutePath, 'utf-8')) as ServiceAccount;

  const app = initializeApp({
    credential: cert(serviceAccount),
  });

  console.info('✅ Firebase Admin SDK initialized');
  return app;
}

export const firebaseApp = initFirebase();
