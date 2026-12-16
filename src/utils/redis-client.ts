import Redis from 'ioredis';
import { config } from '../config';

/** The shared connection. It lives on its own so modules that `utils/redis` depends on can use it. */
const redis = new Redis(config.redis.url, {
  lazyConnect: false,
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => {
  console.info('✅ Redis connected');
});

redis.on('error', (err: Error) => {
  console.error('❌ Redis connection error:', err.message);
});

export default redis;
