import { localApi } from './localApi';

/**
 * The till works fully offline: `api` is the in-app SQLite backend with the
 * same method names and DTOs as the former HTTP API client.
 */
export const api = localApi;

/** Product photos are stored in the database as data URLs. */
export const assetUrl = (path: string | null | undefined) => path || null;
